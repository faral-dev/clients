import {
	createMessage,
	decrypt,
	encrypt,
	readMessage,
	readPrivateKey,
	type PrivateKey,
	type PublicKey
} from 'openpgp';
import { vault } from './vault.svelte.js';
import { decryptDraft, encryptMessage } from './openpgp.js';
import { fetchCurrentResourceKey } from '$lib/kms/resource-crypto.js';
import { withSharedMailboxKeys } from './shared-mailbox-crypto.js';
import { postQuantumEncryptionKeyIDs } from '@faral/keys/post-quantum';

/** Draft recipients follow the mailbox, not the selected From identity. Never fall back to plaintext. */
export async function encryptMailboxDraft(
	text: string,
	resourceId: string | null
): Promise<string> {
	await vault.ensureMailKey();
	const signingKey = vault.mailPrivateKey;
	if (!signingKey) throw new Error('Unlock your vault before saving a draft');
	let encryptionKey = signingKey.toPublic();
	if (resourceId) {
		encryptionKey = await currentMailboxPublicKey(resourceId);
	}
	return encryptMessage({ text, signingKey, encryptionKeys: [encryptionKey] });
}

/** Resource versions open shared drafts; personal keys retain access to the author's legacy drafts. */
export async function decryptMailboxDraft(
	armoredMessage: string,
	resourceId: string | null
): Promise<string> {
	await vault.ensureMailKey();
	const personalKeys = vault.mailPrivateKeys;
	if (!personalKeys.length) throw new Error('Unlock your vault to open this draft');
	if (!resourceId) return decryptDraft({ armoredMessage, privateKey: personalKeys });
	return withSharedMailboxKeys(resourceId, (keys) =>
		decryptDraft({ armoredMessage, privateKey: [...keys, ...personalKeys] })
	);
}

/**
 * Recipients for the copies a sender keeps of their own mail: the Sent copy, the copy for the
 * sender inside PGP mail, and the portal copies. Like drafts, they follow the mailbox: in a
 * shared mailbox every member must be able to read them, so they go to the mailbox's current
 * key. The author's personal key stays a recipient, so the author never loses access.
 */
export async function mailboxCopyKeys(
	personalKey: PublicKey,
	resourceId: string | null
): Promise<PublicKey[]> {
	if (!resourceId) return [personalKey];
	return [await currentMailboxPublicKey(resourceId), personalKey];
}

/**
 * The keys the sender's own copies go to, with the personal key taken from the unlocked vault.
 *
 * It must not be the key the server serves for the account: every outgoing message, the Sent
 * copy and a saved portal passphrase are encrypted to this key, so a served key that was
 * swapped would let whoever swapped it read all of them. The private key is already here, and
 * its public half is the only one that is certainly the sender's.
 */
export async function ownCopyKeys(resourceId: string | null): Promise<PublicKey[]> {
	await vault.ensureMailKey();
	const own = vault.mailPrivateKey;
	if (!own) throw new Error('Unlock your vault before sending');
	return mailboxCopyKeys(own.toPublic(), resourceId);
}

async function currentMailboxPublicKey(resourceId: string) {
	// Fetch on save/upload so a key rotation is not hidden by the parsed-key cache.
	const current = await fetchCurrentResourceKey(resourceId, 'mailbox');
	if (!current) throw new Error('You do not have a key for this mailbox');
	return (await readPrivateKey({ armoredKey: current.privateKeyArmor })).toPublic();
}

/**
 * The key that signs mail sent as a mailbox of its own (a shared mailbox, or an extra
 * personal one): the current key of that mailbox.
 *
 * A reader checks a signature against the key of the address in From. For such a mailbox
 * that is the mailbox key, which its organization or its owner vouches for. A message signed
 * with the personal Mail key of the member who wrote it can therefore not be confirmed by
 * anyone, and it would show which member wrote it.
 */
export async function mailboxSigningKey(resourceId: string): Promise<PrivateKey> {
	const current = await fetchCurrentResourceKey(resourceId, 'mailbox');
	if (!current) throw new Error('You do not have a key for this mailbox');
	return readPrivateKey({ armoredKey: current.privateKeyArmor });
}

/** Shared draft files use the mailbox key. Personal files retain their existing AES format. */
export async function encryptMailboxDraftAttachment(
	data: Uint8Array,
	resourceId: string | null
): Promise<Blob> {
	if (!resourceId) {
		const { encryptData } = await import('./drive-crypto.js');
		return encryptData(data);
	}
	const key = await currentMailboxPublicKey(resourceId);
	const armor = await encrypt({
		message: await createMessage({ binary: data }),
		encryptionKeys: key,
		encryptionKeyIDs: postQuantumEncryptionKeyIDs([key]),
		format: 'armored'
	});
	return new Blob([armor]);
}

/** Armor distinguishes shared draft files from legacy personal AES blobs; never downgrade failed PGP. */
export async function decryptMailboxDraftAttachment(
	data: ArrayBuffer,
	resourceId: string | null
): Promise<Uint8Array> {
	const bytes = new Uint8Array(data);
	if (new TextDecoder().decode(bytes.subarray(0, 32)).startsWith('-----BEGIN PGP MESSAGE-----')) {
		if (!resourceId) throw new Error('Select the mailbox that owns this draft attachment');
		return withSharedMailboxKeys(resourceId, async (keys) => {
			const message = await readMessage({ armoredMessage: new TextDecoder().decode(bytes) });
			const result = await decrypt({ message, decryptionKeys: keys, format: 'binary' });
			return result.data as Uint8Array;
		});
	}
	const { decryptData } = await import('./drive-crypto.js');
	return decryptData(data);
}

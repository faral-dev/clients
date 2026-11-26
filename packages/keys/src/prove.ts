/**
 * Proof before commit: a client shows that a new wrapped key opens before it sends it.
 *
 * A wrapped key that does not open is lost data: the server cannot open it, and after the
 * write the client holds nothing else. So each check here does what the NEXT reader will do,
 * from the values that are about to be uploaded and nothing else, and compares the result
 * with the key that is in hand. A check that fails throws KeyWriteError; the caller sends
 * nothing.
 */

import type * as openpgp from 'openpgp';
import { deriveRecoveryKeys, openAccountKeys, type AccountKeys } from './account.js';
import { CERT_PURPOSE, fingerprintOf, verifyCertification } from './certify.js';
import { openOrgAdminKey, ownershipKeyRecipient } from './org-admin-key.js';
import { ownershipWrapContext, type OwnershipKitUpload } from './ownership.js';
import { deriveKey, type KeyParams } from './passphrase.js';
import { isEncryptedTo, isFaralOnlyKey } from './post-quantum.js';
import { fromBase64, toBase64 } from './utils.js';
import { unwrap, WRAP_PURPOSE } from './wrap.js';

/** A new wrapped key did not open. Nothing was sent. */
export class KeyWriteError extends Error {
	constructor(what: string) {
		super(
			`${what} could not be checked, so nothing was changed. Try again; if this keeps happening, contact support.`
		);
		this.name = 'KeyWriteError';
	}
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
	return diff === 0;
}

/**
 * Show that the account opens at the next sign-in with `password`.
 *
 * The password key is derived again, from the salt and the parameters that will be uploaded,
 * and the blob that will be uploaded is opened with it. A blob sealed under a key from other
 * values (another salt, other parameters, another password field) fails here and not at the
 * next sign-in, when nothing could be done about it.
 */
export async function provePasswordSeal(o: {
	password: string;
	encryptionSalt: Uint8Array;
	keyParams: KeyParams;
	encryptedMasterKey: Uint8Array;
	keyIV: Uint8Array;
	email: string;
	/** The keys that are open now. */
	keys: AccountKeys;
}): Promise<void> {
	const fail = new KeyWriteError('Your new password');
	let opened: AccountKeys;
	try {
		const key = await deriveKey(o.password, o.encryptionSalt, o.keyParams);
		opened = await openAccountKeys(key, o.encryptedMasterKey, o.keyIV, o.email);
	} catch {
		throw fail;
	}
	if (opened.masterArmor !== o.keys.masterArmor || !sameBytes(opened.root, o.keys.root)) throw fail;
	opened.root.fill(0);
}

/**
 * Show that a format 2 recovery blob opens with the phrase that the user is about to be
 * shown, from the salt and the parameters that will be uploaded, and gives this account's
 * root.
 */
export async function proveRecoveryBlob(o: {
	phrase: string;
	salt: Uint8Array;
	params: KeyParams;
	recoveryBlob: Uint8Array;
	email: string;
	root: Uint8Array;
}): Promise<void> {
	const fail = new KeyWriteError('Your new recovery phrase');
	let root: Uint8Array;
	try {
		const { wrapKey } = await deriveRecoveryKeys(o.phrase, o.salt, o.params);
		root = await unwrap(wrapKey, o.recoveryBlob, {
			purpose: WRAP_PURPOSE.rootRecovery,
			owner: o.email.trim().toLowerCase()
		});
	} catch {
		throw fail;
	}
	const same = sameBytes(root, o.root);
	root.fill(0);
	if (!same) throw fail;
}

/**
 * Show that an organization recovery phrase gives the organization key, from exactly the
 * values that will be uploaded and the phrase that the owner is about to be shown.
 *
 * It does what a person with only the paper will do later: derive the phrase key again from
 * the uploaded salt and parameters, open the wrapped ownership private key, open the recovery
 * copy with it, and compare the result with the organization key that is in hand. It also
 * checks what the server and other browsers will check: that the hash of the proof is the
 * uploaded one, that the opened key is the uploaded public key, and that the owner's Master
 * key signed for that key.
 */
export async function proveOwnershipKit(o: {
	phrase: string;
	upload: OwnershipKitUpload;
	orgId: string;
	/** The owner's sign-in address. */
	ownerEmail: string;
	ownerMasterPublicKey: openpgp.Key;
	/** The organization private key that is in use now, armored. */
	orgPrivateKeyArmor: string;
}): Promise<void> {
	const fail = new KeyWriteError('The organization recovery phrase');
	const owner = o.ownerEmail.trim().toLowerCase();
	let same = false;
	try {
		const { time, mem, parallelism, auth_hash } = o.upload.params;
		const { wrapKey, auth } = await deriveRecoveryKeys(o.phrase, fromBase64(o.upload.salt), {
			time,
			mem,
			parallelism
		});
		const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(auth)));
		if (toBase64(hash) !== auth_hash) throw fail;

		const armor = new TextDecoder().decode(
			await unwrap(
				wrapKey,
				fromBase64(o.upload.wrapped_private_key),
				ownershipWrapContext(owner, o.orgId)
			)
		);
		const { readPrivateKey } = await import('openpgp');
		const ownershipKey = await readPrivateKey({ armoredKey: armor });
		const fingerprint = await fingerprintOf(o.upload.public_key);
		if (ownershipKey.getFingerprint().toLowerCase() !== fingerprint) throw fail;
		if (!(await isFaralOnlyKey(o.upload.public_key))) throw fail;

		await verifyCertification(fromBase64(o.upload.statement), o.ownerMasterPublicKey, {
			owner,
			purpose: CERT_PURPOSE.orgOwnershipKey,
			ref: o.orgId,
			publicKeyArmor: o.upload.public_key
		});

		const opened = await openOrgAdminKey({
			blob: fromBase64(o.upload.recovery_copy),
			decryptionKey: ownershipKey,
			orgId: o.orgId,
			me: ownershipKeyRecipient(fingerprint),
			ownMasterPublicKey: o.ownerMasterPublicKey,
			makerIdentity: async (email) => (email === owner ? o.ownerMasterPublicKey : null)
		});
		same =
			opened.maker === owner &&
			(await fingerprintOf(opened.privateKeyArmor)) === (await fingerprintOf(o.orgPrivateKeyArmor));
	} catch {
		throw fail;
	}
	if (!same) throw fail;
}

/**
 * Show that a new recovery copy names the ownership key as its only recipient.
 *
 * The person who replaces the organization key makes the copy and does not hold the
 * ownership private key, so the copy cannot be opened here. What can be shown is whom it is
 * for: every recipient packet is for a key or subkey of the ownership key, and there is at
 * least one. This is the check that a replacement runs on the copy of every administrator
 * whose key is not in hand.
 */
export async function proveRecoveryCopyRecipient(
	recoveryCopy: Uint8Array,
	ownershipPublicKeyArmor: string
): Promise<void> {
	const fail = new KeyWriteError('The recovery copy of the new organization key');
	let onlyRecipient = false;
	try {
		onlyRecipient =
			(await isFaralOnlyKey(ownershipPublicKeyArmor)) &&
			(await isEncryptedTo(recoveryCopy, ownershipPublicKeyArmor));
	} catch {
		throw fail;
	}
	if (!onlyRecipient) throw fail;
}

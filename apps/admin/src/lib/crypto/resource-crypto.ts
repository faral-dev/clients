/**
 * Shared-resource key operations for the admin portal.
 *
 * A shared mailbox, calendar or drive has its own versioned PGP keypair. The private key is
 * escrowed to the org public key and re-wrapped to each member's own key — their Mail key for
 * a mailbox, their Content key for a calendar or drive. Content is encrypted to the resource
 * key, so membership changes cost a few key wraps instead of re-encrypting history.
 *
 * All of it happens in the browser: the server relays wrapped blobs and never sees a resource
 * private key in the clear.
 *
 * Creating a resource and rotating on removal generate a fresh keypair and wrap it to public
 * keys the server supplies. Giving a member the keys of a resource opens the copies escrowed
 * to the organization key, which needs the administrator's own keys (access.ts).
 */

import { api } from '$lib/api.js';
import { loadOrgPrivateKey } from './org-rotation.js';
import { checkOrgKey, checkPeerWrappingKey, checkWrappingTargets } from './key-trust.js';

export type ResourceType = 'mailbox' | 'calendar' | 'drive';
export type WrappingKeyType = 'mail' | 'content';

/** One member of a rotation: who they are and what to wrap their copy to. */
export interface ResourceMemberTarget {
	user_id: string;
	email: string;
	wrapping_public_key: string;
}

/** A member's wrapped copy of the resource private key, ready to send to the server. */
export interface WrappedMemberKey {
	user_id: string;
	encrypted_private_key: string;
	permissions?: string[];
}

/** A freshly generated resource keypair plus every wrapped copy of its private key. */
export interface ResourceKeyMaterial {
	public_key: string;
	org_encrypted_private_key: string;
	members: WrappedMemberKey[];
	/** Kept in memory so the caller can use it after the server accepts the version. */
	privateKeyArmor: string;
}

/** Which of the member's keypairs a resource of this type is wrapped to. */
export function wrappingKeyTypeFor(type: ResourceType): WrappingKeyType {
	return type === 'mailbox' ? 'mail' : 'content';
}

function uint8ToBase64(data: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < data.length; i++) binary += String.fromCharCode(data[i]);
	return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
	const binary = atob(b64);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
	return out;
}

/** PGP-encrypt an armored private key to a public key, returning base64. */
async function wrapPrivateKey(privateKeyArmor: string, publicKeyArmor: string): Promise<string> {
	const { createMessage, encrypt, readKey } = await import('openpgp');
	const key = await readKey({ armoredKey: publicKeyArmor });
	const wrapped = (await encrypt({
		message: await createMessage({ text: privateKeyArmor }),
		encryptionKeys: key,
		format: 'binary'
	})) as Uint8Array;
	return uint8ToBase64(wrapped);
}

/**
 * Generate a new resource keypair and wrap its private key to the org key and to each member.
 * Used both when creating a resource (version 1) and when rotating after a removal.
 *
 * `members` comes from the server's rotation plan, so the set is exactly the one the server
 * will check the result against. Needs no existing key, so it works with the vault locked.
 */
export async function createResourceKeyMaterial(
	name: string,
	orgPublicKey: string,
	members: ResourceMemberTarget[],
	permissionsByUser: Record<string, string[]> = {},
	address?: string,
	/** The organization the key belongs to. When given, the key is checked before it is used. */
	orgId?: string
): Promise<ResourceKeyMaterial> {
	if (!orgPublicKey) {
		throw new Error('The organization has no key to escrow this resource to');
	}
	// The resource key is escrowed to the organization key, so whoever holds that key reads
	// the resource. It must be the key the administrators vouch for.
	if (orgId) await checkOrgKey(orgId, orgPublicKey);
	// Before any key exists: every member key must be one that member certified, if they have
	// published an identity. A refused member stops the whole operation.
	await checkWrappingTargets(members);

	const { generateKey } = await import('openpgp');
	const generated = await generateKey({
		// A resource without an address (a calendar) is never published and is read only by
		// Faral's own apps: it is a version 6 key that signs with ML-DSA-65 with Ed25519 and
		// whose only encryption subkey is ML-KEM-768 with X25519, so what is stored under it
		// stays closed to someone with a quantum computer later. A mailbox's key is published
		// for outside senders and for the mail server, which need a version 4 key with the
		// classical subkey; it changes with the mail keys.
		...(address
			? { type: 'ecc' as const, curve: 'curve25519Legacy' as const }
			: { type: 'pqc' as const, config: { v6Keys: true } }),
		// A mailbox's key must carry its own address as the User ID. WKD binds a key to an
		// address THROUGH the User ID, so a client that fetches a key whose UIDs do not include
		// the address it asked for has to reject it: GnuPG answers "no valid user IDs", and
		// Proton quietly sends in the clear. This was always a synthetic
		// resource+<uuid>@faral.local, which made every shared mailbox undiscoverable — the
		// server served a perfectly valid key that no sender could use for the address.
		//
		// Resources with no address of their own — calendars, drives — keep the synthetic id;
		// nothing looks them up by address, and a User ID still has to be unique.
		userIDs: [{ name, email: address || `resource+${crypto.randomUUID()}@faral.local` }],
		format: 'armored'
	});
	// A mailbox's key is a Mail key: it keeps the classical subkey for outside senders and
	// gets an ML-KEM subkey, which Faral's apps and mail server use
	// (docs/designs/post-quantum-mail.md). A calendar's key was made with ML-KEM only, above.
	const { privateKey, publicKey } = address
		? await mailKeyWithBothSubkeys(generated.privateKey)
		: generated;

	const wrappedForMembers = await Promise.all(
		members.map(async (m) => ({
			user_id: m.user_id,
			encrypted_private_key: await wrapPrivateKey(privateKey, m.wrapping_public_key),
			permissions: permissionsByUser[m.user_id]
		}))
	);

	return {
		public_key: publicKey,
		org_encrypted_private_key: await wrapPrivateKey(privateKey, orgPublicKey),
		members: wrappedForMembers,
		privateKeyArmor: privateKey
	};
}

/**
 * Wrap an already-held resource private key for one joining member. The member's key is
 * checked against the identity they published before anything is wrapped to it.
 */
export async function wrapForMember(
	resourcePrivateKeyArmor: string,
	member: { email: string; wrapping_public_key: string }
): Promise<string> {
	await checkPeerWrappingKey(member.email, member.wrapping_public_key);
	return wrapPrivateKey(resourcePrivateKeyArmor, member.wrapping_public_key);
}

/** Explicitly grant an existing mailbox member all escrowed versions older than current. */
export async function allowOlderMessages(
	resourceId: string,
	userId: string,
	tenantId: string
): Promise<number> {
	if (!tenantId) throw new Error('An organization is required to recover older messages');
	// Resolve Mail keys explicitly, independently of the creation form or any cached candidates.
	const { getShareCandidates } = await import('$lib/api/shared-resources.js');
	const targets = await getShareCandidates('mailbox');
	const target = targets.members.find((m) => m.user_id === userId);
	if (!target?.wrapping_public_key || targets.wrapping_key_type !== 'mail') {
		throw new Error('This member has no Mail key available');
	}
	const escrow = await api.get<{
		current_key_version: number;
		versions: { version: number; org_encrypted_private_key: string }[];
	}>(`/admin/shared-resources/${encodeURIComponent(resourceId)}/org-escrow`);
	const older = escrow.versions.filter((v) => v.version < escrow.current_key_version);
	if (!older.length) return 0;
	const orgKey = await loadOrgPrivateKey(tenantId);
	const { readMessage, decrypt, readPrivateKey } = await import('openpgp');
	// Finish crypto for every version before granting any; malformed escrow cannot cause a partial grant.
	const wrapped = await Promise.all(
		older.map(async (v) => {
			const message = await readMessage({
				binaryMessage: base64ToUint8(v.org_encrypted_private_key)
			});
			const { data } = await decrypt({ message, decryptionKeys: orgKey, format: 'utf8' });
			const armor = typeof data === 'string' ? data : new TextDecoder().decode(data);
			await readPrivateKey({ armoredKey: armor });
			return { key_version: v.version, encrypted_private_key: await wrapForMember(armor, target) };
		})
	);
	for (const body of wrapped) {
		await api.post(
			`/admin/shared-resources/${encodeURIComponent(resourceId)}/members/${encodeURIComponent(userId)}/history`,
			body
		);
	}
	return wrapped.length;
}

/** A freshly generated classical key as a Mail key: the same key with an ML-KEM subkey added. */
async function mailKeyWithBothSubkeys(
	privateKeyArmor: string
): Promise<{ privateKey: string; publicKey: string }> {
	const { addPostQuantumSubkeyToMailKey } = await import('@faral/keys/post-quantum');
	const both = await addPostQuantumSubkeyToMailKey(privateKeyArmor);
	return { privateKey: both.privateKeyArmor, publicKey: both.publicKeyArmor };
}

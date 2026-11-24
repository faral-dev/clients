/**
 * Shared-resource key operations (shared-resources Phase 2).
 *
 * A shared mailbox, calendar or drive has its own versioned PGP keypair. The private key is
 * escrowed to the org public key and re-wrapped to every member's own key — their Mail key
 * for a mailbox, their Content key for a calendar or drive. Content is encrypted to the
 * resource key, so membership changes cost a few key wraps instead of re-encrypting history.
 *
 * All of this happens in the browser: the server relays wrapped blobs and never sees a
 * resource private key in the clear.
 */

import type { PrivateKey } from 'openpgp';
import { vault } from '$lib/vault/vault.svelte.js';
import { keyring } from './keyring.js';
import * as kmsClient from './client.js';
import { rewrapResourceMemberRow } from './rewrap.js';
import { checkCurrentResourceKey } from './resource-key-check.js';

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
	/** Kept in memory so the caller can cache it after the server accepts the version. */
	privateKeyArmor: string;
}

/** Which of the member's keypairs a resource of this type is wrapped to. */
export function wrappingKeyTypeFor(type: ResourceType): WrappingKeyType {
	return type === 'mailbox' ? 'mail' : 'content';
}

/** PGP-encrypt an armored private key to one or more public keys, returning base64. */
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

/** Wrap an already-held resource private key for one joining member. */
export async function wrapForMember(
	resourcePrivateKeyArmor: string,
	wrappingPublicKey: string
): Promise<string> {
	return wrapPrivateKey(resourcePrivateKeyArmor, wrappingPublicKey);
}

/** One version of a resource key, unwrapped and ready to use. */
export interface ResourceKeyVersion {
	version: number;
	privateKeyArmor: string;
}

/**
 * Fetch and unwrap every version of a resource key the caller is entitled to, newest first.
 *
 * All versions are returned, not just the current one: a shared mailbox holds content
 * encrypted under each version that was current when it arrived, so the client picks the
 * matching key per item. Unwrapped keys are cached in the keyring (session-key encrypted),
 * so repeated calls skip unwrapping cached versions but always fetch the server’s version list.
 *
 * Throws when the newest version is not the key the organization signed for.
 */
export async function fetchResourceKeys(
	resourceId: string,
	type: ResourceType
): Promise<ResourceKeyVersion[]> {
	const { keys } = await kmsClient.fetchResourceKeys(resourceId);
	if (keys.length === 0) return [];

	// The newest version is the key that content is encrypted to. It must be the key the
	// organization signed for (resource-key-check.ts); when it is not, nothing is returned.
	// Older versions only open what was stored under them.
	const newestVersion = Math.max(...keys.map((k) => k.key_version));

	const out: ResourceKeyVersion[] = [];
	for (const k of keys) {
		const cacheId = `${resourceId}:v${k.key_version}`;
		const cached = await keyring.loadResourceKey(cacheId);
		if (cached) {
			// A cached copy of the current key is checked too: it may be from before the
			// check existed, and the organization's statement is the only proof either way.
			if (k.key_version === newestVersion)
				await checkCurrentResourceKey(resourceId, type, k, cached);
			out.push({ version: k.key_version, privateKeyArmor: cached });
			continue;
		}

		const unwrapKeys = await unwrappingKeysFor(k.wrapping_key_type ?? wrappingKeyTypeFor(type));
		if (unwrapKeys.length === 0) {
			throw new Error('Unlock your vault to open this shared resource');
		}

		const { readMessage, decrypt } = await import('openpgp');
		const message = await readMessage({ binaryMessage: base64ToUint8(k.encrypted_private_key) });
		const { data } = await decrypt({
			message,
			decryptionKeys: unwrapKeys,
			format: 'utf8'
		});
		const armor = typeof data === 'string' ? data : new TextDecoder().decode(data as Uint8Array);
		// The current key is checked before it is kept: a key that fails is never cached.
		if (k.key_version === newestVersion) await checkCurrentResourceKey(resourceId, type, k, armor);
		await keyring.storeResourceKey(cacheId, armor);
		out.push({ version: k.key_version, privateKeyArmor: armor });
	}
	// A mailbox key copy that is still for a Mail key the account replaced is encrypted again
	// to the current Mail key, in the background. Only here, after every copy was accepted:
	// the account signs for the new copy, and it signs nothing for a resource whose current
	// key failed the check.
	for (const k of keys) {
		if ((k.wrapping_key_type ?? wrappingKeyTypeFor(type)) === 'mail') {
			void rewrapResourceMemberRow(resourceId, k.key_version, k.encrypted_private_key);
		}
	}
	return out;
}

/** The current (highest) version of a resource key the caller holds, or null. */
export async function fetchCurrentResourceKey(
	resourceId: string,
	type: ResourceType
): Promise<ResourceKeyVersion | null> {
	const versions = await fetchResourceKeys(resourceId, type);
	if (versions.length === 0) return null;
	return versions.reduce((newest, v) => (v.version > newest.version ? v : newest));
}

/** The member private key that unwraps a resource key of the given wrapping type. */
/**
 * The private keys that can unwrap a resource key of the given type.
 *
 * Every mail key, not just the primary one. An account holds a keypair per address — each alias
 * has its own — and the server wraps a member's copy to whichever key KMS returns for their
 * address. Handing OpenPGP only the primary fails with "No decryption key packets found" if it
 * was any other one, which reads as a mailbox that will not open rather than as the wrong key
 * being offered. OpenPGP selects the key the message names, so passing the whole set is both
 * correct and cheap — the same reasoning the vault's own mailPrivateKeys accessor documents.
 */
async function unwrappingKeysFor(wrappingType: WrappingKeyType): Promise<PrivateKey[]> {
	if (wrappingType === 'mail') {
		await vault.ensureMailKey();
		return vault.mailPrivateKeys;
	}
	await vault.ensureContentKey();
	return vault.contentPrivateKey ? [vault.contentPrivateKey] : [];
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

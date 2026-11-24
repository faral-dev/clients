/**
 * AES content key operations via KMS.
 *
 * Content is encrypted with AES-256-GCM. The AES key is wrapped under the account's root
 * secret and stored in KMS. On decrypt, the wrapped key is fetched from KMS, unwrapped with
 * the root, and used to decrypt the content.
 *
 * AES keys are cached in the keyring as non-extractable CryptoKey objects.
 */

import { vault } from '$lib/vault/vault.svelte.js';
import { keyring } from './keyring.js';
import * as kmsClient from './client.js';
import { APIError } from '$lib/api/client.js';
import { accountOwnerOf } from '@faral/keys/account';
import { unwrapWithRoot, wrapWithRoot, WRAP_PURPOSE, type WrapContext } from '@faral/keys/wrap';

/**
 * A content key is wrapped under the account root secret, bound to the account and to the
 * key's reference. Nobody without the root can make such a wrap, so a key the server stores
 * under a reference is refused; and a wrap moved to another reference does not open.
 */
function rootContext(resourceRef: string): WrapContext {
	return {
		purpose: WRAP_PURPOSE.itemKey,
		owner: accountOwnerOf(vault.privateKey!),
		ref: resourceRef
	};
}

/**
 * Get a content key, creating it on first use. Uses the key cached on this device, else the one
 * stored in KMS. A new key is made only when KMS has none (404); any other failure is thrown.
 *
 * Creating is insert-only. When two devices create the same key at once, or a faked 404 makes a
 * client think there is none, KMS keeps the first key and answers 409 to the rest. Every path
 * ends by reading the key back from KMS, so the key returned is always the stored one and never
 * one that lost the race: encrypting with that would make the content unreadable everywhere else.
 */
export async function getOrCreateContentKey(
	resourceRef: string,
	contentType: string
): Promise<CryptoKey> {
	await vault.ensureContentKey();
	const root = vault.rootSecret;
	if (!root || !vault.contentPrivateKey) {
		throw new Error('Content key not available');
	}

	const cached = await keyring.loadContentKey(resourceRef);
	if (cached) return cached;

	try {
		return await fetchAndUnwrap(resourceRef);
	} catch (err) {
		if (!isStatus(err, 404)) throw err;
	}

	const rawKey = crypto.getRandomValues(new Uint8Array(32));
	const wrapped = await wrapWithRoot(root, rawKey, rootContext(resourceRef));

	try {
		await kmsClient.createContentKey(resourceRef, wrapped, contentType);
	} catch (err) {
		// 409: another device created it first. Its key is the one to use.
		if (!isStatus(err, 409)) throw err;
	}
	return fetchAndUnwrap(resourceRef);
}

function isStatus(err: unknown, status: number): boolean {
	return err instanceof APIError && err.status === status;
}

/**
 * Encrypt content with an AES content key, storing the wrapped key in KMS.
 * Returns the encrypted content as a base64 string with IV prepended.
 */
export async function encryptContent(
	resourceRef: string,
	contentType: string,
	plaintext: string
): Promise<string> {
	const aesKey = await getOrCreateContentKey(resourceRef, contentType);

	// Encrypt content with AES-GCM
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const encrypted = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv },
		aesKey,
		new TextEncoder().encode(plaintext)
	);

	// Combine IV + ciphertext and base64 encode
	const combined = new Uint8Array(iv.length + encrypted.byteLength);
	combined.set(iv, 0);
	combined.set(new Uint8Array(encrypted), iv.length);
	return uint8ToBase64(combined);
}

/**
 * Decrypt content using an AES content key fetched from KMS.
 * Input is a base64 string with IV prepended (from encryptContent).
 */
export async function decryptContent(
	resourceRef: string,
	encryptedBase64: string
): Promise<string> {
	await vault.ensureContentKey();
	if (!vault.contentPrivateKey) {
		throw new Error('Content key not available');
	}

	// Get AES key from cache or KMS
	const aesKey = (await keyring.loadContentKey(resourceRef)) ?? (await fetchAndUnwrap(resourceRef));

	// Decode base64, split IV + ciphertext
	const combined = base64ToUint8(encryptedBase64);
	const iv = combined.slice(0, 12);
	const ciphertext = combined.slice(12);

	// Decrypt with AES-GCM
	const plaintext = await crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv: iv.buffer.slice(0) as ArrayBuffer },
		aesKey,
		ciphertext
	);
	return new TextDecoder().decode(plaintext);
}

/**
 * Fetch the wrapped AES key from KMS, unwrap it with the account root and cache it. Only a
 * wrap under the root, for this account and this reference, is accepted.
 */
async function fetchAndUnwrap(resourceRef: string): Promise<CryptoKey> {
	const root = vault.rootSecret;
	if (!root || !vault.contentPrivateKey) {
		throw new Error('Content key not available');
	}
	const resp = await kmsClient.fetchContentKey(resourceRef);
	const raw = await unwrapWithRoot(
		root,
		base64ToUint8(resp.encrypted_content_key),
		rootContext(resourceRef)
	);
	if (raw.length !== 32) throw new Error('Malformed content key');
	// Cache as non-extractable CryptoKey
	return keyring.storeContentKey(
		resourceRef,
		raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer
	);
}

/**
 * Delete a content key from KMS and cache.
 */
export async function deleteContentKey(resourceRef: string): Promise<void> {
	try {
		await kmsClient.deleteContentKey(resourceRef);
	} catch {
		/* key might not exist */
	}
}

// --- Helpers ---

function uint8ToBase64(data: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < data.length; i++) {
		binary += String.fromCharCode(data[i]);
	}
	return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
	const binary = atob(b64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

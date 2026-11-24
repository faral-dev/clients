// Amal conversation encryption.
//
// Mirrors the search-index pattern (apps/web/src/lib/search/crypto.ts):
//
//   - One AES-256-GCM key per user (`amal:{userEmail}`).
//   - Random key generated client-side, wrapped with the user's content
//     PGP public key, stored in KMS as a content_key row with
//     content_type='amal'.
//   - Unwrapped key cached in `faral_keyring` IndexedDB via the existing
//     keyring helpers — survives reload, dropped on vault lock.
//   - Per-conversation IVs make a single shared key safe at scale.
//   - Wire envelope: [12-byte IV][AES-GCM ciphertext], plaintext is
//     [1-byte version][JSON document]. Bump the version byte to trigger
//     a client-side re-encrypt sweep.

import { auth } from '$lib/stores/auth.svelte.js';
import { getOrCreateContentKey } from '$lib/kms/content-crypto.js';

/** Bump to trigger a re-encrypt sweep of all stored conversations. */
export const AMAL_SCHEMA_VERSION = 0x01;

function amalKeyRef(): string {
	return `amal:${auth.user?.email}`;
}

/**
 * Resolve the per-user AES-256-GCM key for Amal. Cached in IndexedDB; on cold start or after
 * vault lock, fetched from KMS, or created insert-only when KMS has none (404). Any other KMS
 * failure is thrown rather than taken as "no key yet". See `getOrCreateContentKey`.
 */
export function getAmalKey(): Promise<CryptoKey> {
	return getOrCreateContentKey(amalKeyRef(), 'amal');
}

export interface ConversationDocument {
	id: string;
	title: string;
	model: string;
	messages: unknown[]; // ChatMessage[] — kept loose at the crypto layer
	drafts: unknown[]; // ProposedDraft[]
	createdAt: string;
	updatedAt: string;
	/** Optional extras that the agent store cares about — kept here so the
	 *  crypto envelope is forward-compatible without needing per-field
	 *  knowledge. Unknown keys are still preserved by JSON.stringify, but
	 *  declaring the common ones keeps the call-sites type-safe. */
	autoTitled?: boolean;
	replyAssistThread?: unknown;
}

/**
 * Pure encrypt: serialize doc → versioned plaintext → AES-GCM with a
 * fresh IV. Exposed for testability — production callers should use
 * `encryptConversation` which fetches the per-user key.
 */
export async function encryptWithKey(
	key: CryptoKey,
	doc: ConversationDocument
): Promise<ArrayBuffer> {
	const jsonBytes = new TextEncoder().encode(JSON.stringify(doc));
	const plaintext = new Uint8Array(1 + jsonBytes.byteLength);
	plaintext[0] = AMAL_SCHEMA_VERSION;
	plaintext.set(jsonBytes, 1);

	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);

	const result = new Uint8Array(12 + ciphertext.byteLength);
	result.set(iv, 0);
	result.set(new Uint8Array(ciphertext), 12);
	return result.buffer;
}

/**
 * Pure decrypt: split IV/ciphertext, AES-GCM, check the version byte.
 * Returns null on version mismatch — the caller should treat that as
 * "ignore this record" rather than surfacing an error, so a future v2
 * envelope can roll out without crashing v1 clients reading historical
 * blobs. Throws on AES auth failure or under-length input.
 */
export async function decryptWithKey(
	key: CryptoKey,
	encrypted: ArrayBuffer
): Promise<ConversationDocument | null> {
	const data = new Uint8Array(encrypted);
	if (data.byteLength <= 12 + 1) {
		throw new Error('amal: ciphertext too short');
	}
	const iv = data.slice(0, 12);
	const ciphertext = data.slice(12);

	const plaintext = new Uint8Array(
		await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext)
	);

	if (plaintext[0] !== AMAL_SCHEMA_VERSION) {
		return null;
	}

	const jsonBytes = plaintext.slice(1);
	const json = new TextDecoder().decode(jsonBytes);
	return JSON.parse(json) as ConversationDocument;
}

/** Encrypt a conversation document with the active user's Amal key. */
export async function encryptConversation(doc: ConversationDocument): Promise<ArrayBuffer> {
	return encryptWithKey(await getAmalKey(), doc);
}

/** Decrypt a conversation blob using the active user's Amal key. */
export async function decryptConversation(
	encrypted: ArrayBuffer
): Promise<ConversationDocument | null> {
	return decryptWithKey(await getAmalKey(), encrypted);
}

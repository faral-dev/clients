// Search index blob encryption/decryption.
// Follows the same AES-256-GCM + KMS key-wrapping pattern as drive-crypto.ts.

import { auth } from '$lib/stores/auth.svelte.js';
import { getOrCreateContentKey } from '$lib/kms/content-crypto.js';

// Bump this whenever ANY index's `fields` change in schemas.ts. Snapshots
// are MiniSearch indexes serialized under the field map that was current
// when they were written; hydrating one under a changed field map silently
// breaks search (e.g. the snippet→body rename in 928ebc0). On mismatch
// decryptIndexBlob returns null and the orchestrator does a clean rebuild.
// The pinning test in schemas.test.ts fails if fields change without a bump.
// Bumping also forces existing snapshots to be discarded + rebuilt, which is
// how we heal indexes corrupted by a build bug (not just a field change).
// 0x01 → 0x02: mail `fields` snippet → body (928ebc0).
// 0x02 → 0x03: full-build pager truncated every index at the first 50 emails
//   (EmailQueryAll returns total=0 → `position < total` stopped after one
//   page). Rebuild now pages until a short page; bump discards the truncated
//   snapshots so older mail gets indexed.
// 0x03 → 0x04: while a shared mailbox was selected, mail arriving in it was indexed into the
//   user's own `mail` index, so stored personal snapshots can hold another mailbox's subjects
//   and senders. Bump discards them; each mailbox now has its own index.
export const SCHEMA_VERSION = 0x04;

function searchKeyRef(): string {
	return `search:${auth.user?.email}`;
}

/**
 * Get or create the AES-256-GCM key used to encrypt search index blobs: insert-only, and a KMS
 * failure other than 404 is thrown rather than taken as "no key yet". See `getOrCreateContentKey`.
 */
function getSearchKey(): Promise<CryptoKey> {
	return getOrCreateContentKey(searchKeyRef(), 'search');
}

/**
 * Encrypt a serialized index blob for storage in Garage.
 * Blob format: [12-byte IV][AES-GCM ciphertext of: [1-byte version][cursor\0][gzip'd JSON]]
 */
export async function encryptIndexBlob(serialized: string, cursor: string): Promise<ArrayBuffer> {
	const contentKey = await getSearchKey();

	const encoder = new TextEncoder();
	const cursorBytes = encoder.encode(cursor + '\0');
	const jsonBytes = encoder.encode(serialized);

	// Gzip compress the JSON payload
	const compressedStream = new Blob([jsonBytes])
		.stream()
		.pipeThrough(new CompressionStream('gzip'));
	const compressedPayload = await new Response(compressedStream).arrayBuffer();

	// Assemble plaintext: [version][cursor\0][compressed payload]
	const plaintext = new Uint8Array(1 + cursorBytes.length + compressedPayload.byteLength);
	plaintext[0] = SCHEMA_VERSION;
	plaintext.set(cursorBytes, 1);
	plaintext.set(new Uint8Array(compressedPayload), 1 + cursorBytes.length);

	// Encrypt
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, contentKey, plaintext);

	// [IV][ciphertext]
	const result = new Uint8Array(12 + ciphertext.byteLength);
	result.set(iv, 0);
	result.set(new Uint8Array(ciphertext), 12);
	return result.buffer;
}

/**
 * Decrypt and parse an index blob from Garage.
 * Returns null if version mismatch (caller should trigger full rebuild).
 */
export async function decryptIndexBlob(
	encrypted: ArrayBuffer
): Promise<{ cursor: string; serialized: string } | null> {
	const contentKey = await getSearchKey();

	const data = new Uint8Array(encrypted);
	const iv = data.slice(0, 12);
	const ciphertext = data.slice(12);

	const plaintext = new Uint8Array(
		await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, contentKey, ciphertext)
	);

	const version = plaintext[0];
	if (version !== SCHEMA_VERSION) return null;

	// Read null-terminated cursor
	let cursorEnd = 1;
	while (cursorEnd < plaintext.length && plaintext[cursorEnd] !== 0) cursorEnd++;
	const cursor = new TextDecoder().decode(plaintext.slice(1, cursorEnd));

	// Decompress gzip'd JSON
	const compressedPayload = plaintext.slice(cursorEnd + 1);
	const decompressedStream = new Blob([compressedPayload])
		.stream()
		.pipeThrough(new DecompressionStream('gzip'));
	const serialized = await new Response(decompressedStream).text();

	return { cursor, serialized };
}

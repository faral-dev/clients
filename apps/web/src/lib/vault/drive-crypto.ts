/**
 * Drive E2EE: encrypt file content for storage.
 *
 * Every keyed Drive file is encrypted with its own node key (see drive-keys.ts). Its blob names
 * its node and key version in an authenticated header, so the client picks the key from the blob
 * and a blob served for the wrong file doesn't decrypt:
 * - FSK1 (single): [4B "FSK1"][16B node id][4B key version][12B IV][ciphertext]. The AAD is the
 *   first 24 bytes.
 * - FCH3 (chunked): the FCH2 layout below, with the reserved field holding the key version and
 *   the file id field holding the node id. Every chunk's AAD is the header followed by its index.
 *
 * Legacy files (and mail drafts and compose attachments, which never become Drive nodes) use one
 * AES-256-GCM key per user, `drive:<email>`, wrapped with the Content Key and stored in KMS.
 *
 * Only file content (blob) is encrypted. Filenames and MIME types stay
 * plaintext so the server can search, sort, and display them.
 *
 * Legacy blob formats:
 * - Single: [12B IV][AES-GCM ciphertext]. Files up to 4 MB, mail attachments, draft data.
 * - FCH2 (chunked, files over 4 MB): a 32-byte header [4B "FCH2"][4B chunk size][4B chunk count]
 *   [4B reserved, 0][16B random file id], then the chunks in order, each
 *   [2B index][4B length][12B IV][ciphertext]. Every chunk's AAD is the header followed by its
 *   index, so chunks can't be reordered, dropped or moved between files, and the authenticated
 *   chunk count catches truncation.
 * - Read only: FCH1 (16-byte header without the file id, written by the old server-side
 *   assembly; AAD is the index alone) and headerless chunk runs (S3 multipart uploads made
 *   before FCH2).
 */

import { auth } from '$lib/stores/auth.svelte.js';
import { getOrCreateContentKey } from '$lib/kms/content-crypto.js';
import { uuidBytes } from './drive-keys.js';

function driveKeyRef(): string {
	return `drive:${auth.user?.email}`;
}

/**
 * Get or create the AES drive key. Insert-only and always read back from KMS, so two devices
 * creating it at once end up with the same key: see `getOrCreateContentKey`.
 */
function getDriveKey(): Promise<CryptoKey> {
	return getOrCreateContentKey(driveKeyRef(), 'file');
}

async function encryptSingle(key: CryptoKey, data: ArrayBuffer): Promise<Blob> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);
	const combined = new Uint8Array(iv.length + encrypted.byteLength);
	combined.set(iv, 0);
	combined.set(new Uint8Array(encrypted), iv.length);
	return new Blob([combined]);
}

/**
 * Encrypt file content for drive storage.
 * Returns the encrypted blob. Filename and MIME type stay plaintext.
 */
export async function encryptFileContent(file: File): Promise<Blob> {
	const aesKey = await getDriveKey();
	return encryptSingle(aesKey, await file.arrayBuffer());
}

/**
 * Encrypt raw bytes (for email attachments, inline images, etc.).
 * Same AES-256-GCM key as drive files.
 */
export async function encryptData(data: Uint8Array): Promise<Blob> {
	const aesKey = await getDriveKey();
	return encryptSingle(aesKey, data.slice().buffer as ArrayBuffer);
}

/**
 * Decrypt raw bytes from an encrypted blob.
 */
export async function decryptData(encryptedData: ArrayBuffer): Promise<Uint8Array> {
	const blob = await decryptFileContent(encryptedData);
	return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Decrypt a drive file blob in any of the formats above. Throws when the data was altered or
 * was encrypted with another key.
 */
export async function decryptFileContent(encryptedData: ArrayBuffer): Promise<Blob> {
	const magic = blobMagic(encryptedData);
	// A keyed blob only ever decrypts with its node key, never as legacy.
	if (magic === 'FSK1' || magic === 'FCH3')
		throw new Error('This file is encrypted with its own key');
	if (magic === 'FCH2') return decryptChunked(encryptedData, true);
	if (magic === 'FCH1') return decryptChunked(encryptedData, false);

	const aesKey = await getDriveKey();
	const combined = new Uint8Array(encryptedData);
	try {
		const plaintext = await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: combined.slice(0, 12) },
			aesKey,
			combined.slice(12)
		);
		return new Blob([plaintext]);
	} catch (err) {
		// Chunked uploads made before FCH2 were stored without a header.
		const chunks = parseChunks(encryptedData, 0);
		if (chunks && chunks.length > 1) return decryptChunkRun(aesKey, chunks, null);
		throw err;
	}
}

function blobMagic(data: ArrayBuffer): string {
	return data.byteLength >= 4 ? String.fromCharCode(...new Uint8Array(data, 0, 4)) : '';
}

// --- Keyed blobs (FSK1, FCH3) ---

const FSK1_MAGIC = new Uint8Array([0x46, 0x53, 0x4b, 0x31]); // "FSK1"
const FCH3_MAGIC = new Uint8Array([0x46, 0x43, 0x48, 0x33]); // "FCH3"
const FSK1_HEADER_SIZE = 4 + 16 + 4;

/** Encrypt a keyed node's content as FSK1. */
export async function encryptNodeContent(
	nodeId: string,
	version: number,
	key: CryptoKey,
	data: ArrayBuffer
): Promise<Blob> {
	const header = new Uint8Array(FSK1_HEADER_SIZE);
	header.set(FSK1_MAGIC, 0);
	header.set(uuidBytes(nodeId), 4);
	new DataView(header.buffer).setUint32(20, version);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ct = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv, additionalData: header },
		key,
		data
	);
	return new Blob([header, iv, new Uint8Array(ct)]);
}

/** The node id and key version a keyed blob names in its header, or null for a legacy blob. */
export function keyedBlobHeader(data: ArrayBuffer): { nodeId: string; version: number } | null {
	const magic = blobMagic(data);
	if (magic === 'FSK1' && data.byteLength >= FSK1_HEADER_SIZE) {
		return {
			nodeId: bytesToUuid(new Uint8Array(data, 4, 16)),
			version: new DataView(data).getUint32(20)
		};
	}
	if (magic === 'FCH3' && data.byteLength >= HEADER_SIZE) {
		return {
			nodeId: bytesToUuid(new Uint8Array(data, 16, 16)),
			version: new DataView(data).getUint32(12)
		};
	}
	return null;
}

/**
 * Decrypt a keyed node's blob, FSK1 or FCH3. The header must name the node and key version the
 * caller expects; a blob served for another file, or under another version, is refused before
 * any decryption.
 */
export async function decryptNodeContent(
	data: ArrayBuffer,
	nodeId: string,
	version: number,
	key: CryptoKey
): Promise<Blob> {
	const named = keyedBlobHeader(data);
	if (!named) throw new Error('Not a keyed Drive blob');
	if (named.nodeId !== nodeId.toLowerCase()) throw new Error('This blob belongs to another file');
	if (named.version !== version) throw new Error('This blob is under another key version');

	if (blobMagic(data) === 'FSK1') {
		if (data.byteLength < FSK1_HEADER_SIZE + 12 + 16) throw new Error('Corrupt file: cut off');
		const header = new Uint8Array(data, 0, FSK1_HEADER_SIZE);
		const iv = new Uint8Array(data, FSK1_HEADER_SIZE, 12);
		const ct = new Uint8Array(data, FSK1_HEADER_SIZE + 12);
		return new Blob([
			await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: header }, key, ct)
		]);
	}
	const header = new Uint8Array(data.slice(0, HEADER_SIZE));
	const totalChunks = new DataView(header.buffer).getUint32(8);
	const chunks = parseChunks(data, HEADER_SIZE);
	if (!chunks) throw new Error('Corrupt chunked file: chunks are out of order or cut off');
	if (chunks.length !== totalChunks) throw new Error('Corrupt chunked file: chunks are missing');
	return decryptChunkRun(key, chunks, header);
}

/**
 * Encrypt a keyed node's content in chunks, as FCH3. Yields one encrypted chunk at a time; the
 * first carries the header, so the concatenated parts form a complete FCH3 blob.
 */
export async function* encryptNodeChunked(
	nodeId: string,
	version: number,
	key: CryptoKey,
	file: Blob,
	chunkSize = DEFAULT_CHUNK_SIZE
): AsyncGenerator<{ index: number; blob: Blob; totalChunks: number }> {
	const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));
	if (totalChunks > MAX_CHUNKS) throw new Error('File is too large to encrypt');
	const header = new Uint8Array(HEADER_SIZE);
	header.set(FCH3_MAGIC, 0);
	const view = new DataView(header.buffer);
	view.setUint32(4, chunkSize);
	view.setUint32(8, totalChunks);
	view.setUint32(12, version);
	header.set(uuidBytes(nodeId), 16);
	yield* encryptChunks(key, file, chunkSize, totalChunks, header);
}

function bytesToUuid(b: Uint8Array): string {
	const hex = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// --- Chunked encryption (files > 4 MB) ---

export const CHUNK_MAGIC = new Uint8Array([0x46, 0x43, 0x48, 0x32]); // "FCH2"
export const DEFAULT_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB
const HEADER_SIZE = 32; // FCH2
const FCH1_HEADER_SIZE = 16;
const CHUNK_OVERHEAD = 2 + 4 + 12;
const MAX_CHUNKS = 0xffff; // the chunk index is 2 bytes

function chunkedHeader(chunkSize: number, totalChunks: number): Uint8Array<ArrayBuffer> {
	const header = new Uint8Array(HEADER_SIZE);
	header.set(CHUNK_MAGIC, 0);
	const view = new DataView(header.buffer);
	view.setUint32(4, chunkSize);
	view.setUint32(8, totalChunks);
	header.set(crypto.getRandomValues(new Uint8Array(16)), 16);
	return header;
}

function chunkAAD(header: Uint8Array | null, index: number): Uint8Array<ArrayBuffer> {
	const prefix = header ?? new Uint8Array(0);
	const aad = new Uint8Array(prefix.length + 2);
	aad.set(prefix, 0);
	new DataView(aad.buffer).setUint16(prefix.length, index);
	return aad;
}

/**
 * Encrypt a file in chunks. Yields one encrypted chunk at a time for upload; the first one
 * carries the FCH2 header, so the concatenated parts form a complete FCH2 blob.
 *
 * Memory usage: one chunk (~4 MB) at a time.
 */
export async function* encryptFileChunked(
	file: File,
	chunkSize = DEFAULT_CHUNK_SIZE
): AsyncGenerator<{ index: number; blob: Blob; totalChunks: number }> {
	const key = await getDriveKey();
	const totalChunks = Math.ceil(file.size / chunkSize);
	if (totalChunks > MAX_CHUNKS) throw new Error('File is too large to encrypt');
	yield* encryptChunks(key, file, chunkSize, totalChunks, chunkedHeader(chunkSize, totalChunks));
}

async function* encryptChunks(
	key: CryptoKey,
	file: Blob,
	chunkSize: number,
	totalChunks: number,
	header: Uint8Array<ArrayBuffer>
): AsyncGenerator<{ index: number; blob: Blob; totalChunks: number }> {
	for (let i = 0; i < totalChunks; i++) {
		const start = i * chunkSize;
		const end = Math.min(start + chunkSize, file.size);
		const plaintext = new Uint8Array(await file.slice(start, end).arrayBuffer());

		const iv = crypto.getRandomValues(new Uint8Array(12));
		const ciphertext = new Uint8Array(
			await crypto.subtle.encrypt(
				{ name: 'AES-GCM', iv, additionalData: chunkAAD(header, i) },
				key,
				plaintext
			)
		);

		const prefix = i === 0 ? HEADER_SIZE : 0;
		const chunk = new Uint8Array(prefix + CHUNK_OVERHEAD + ciphertext.byteLength);
		if (i === 0) chunk.set(header, 0);
		const view = new DataView(chunk.buffer);
		view.setUint16(prefix, i);
		view.setUint32(prefix + 2, ciphertext.byteLength);
		chunk.set(iv, prefix + 6);
		chunk.set(ciphertext, prefix + CHUNK_OVERHEAD);

		yield { index: i, blob: new Blob([chunk]), totalChunks };
	}
}

type ParsedChunk = { iv: Uint8Array<ArrayBuffer>; ciphertext: Uint8Array<ArrayBuffer> };

/**
 * Split a run of chunks starting at `offset`. Returns null unless the run is well formed: the
 * indexes count up from 0 and the last chunk ends exactly at the end of the data.
 */
function parseChunks(data: ArrayBuffer, offset: number): ParsedChunk[] | null {
	const view = new DataView(data);
	const chunks: ParsedChunk[] = [];
	while (offset < data.byteLength) {
		if (offset + CHUNK_OVERHEAD > data.byteLength) return null;
		const index = view.getUint16(offset);
		const length = view.getUint32(offset + 2);
		if (index !== chunks.length || offset + CHUNK_OVERHEAD + length > data.byteLength) return null;
		chunks.push({
			iv: new Uint8Array(data, offset + 6, 12),
			ciphertext: new Uint8Array(data, offset + CHUNK_OVERHEAD, length)
		});
		offset += CHUNK_OVERHEAD + length;
	}
	return chunks;
}

async function decryptChunkRun(
	key: CryptoKey,
	chunks: ParsedChunk[],
	header: Uint8Array | null
): Promise<Blob> {
	const parts: ArrayBuffer[] = [];
	for (let i = 0; i < chunks.length; i++) {
		parts.push(
			await crypto.subtle.decrypt(
				{ name: 'AES-GCM', iv: chunks[i].iv, additionalData: chunkAAD(header, i) },
				key,
				chunks[i].ciphertext
			)
		);
	}
	return new Blob(parts);
}

/** Decrypt an FCH2 blob, or an FCH1 blob (unauthenticated header) when `fch2` is false. */
async function decryptChunked(data: ArrayBuffer, fch2: boolean): Promise<Blob> {
	const headerSize = fch2 ? HEADER_SIZE : FCH1_HEADER_SIZE;
	if (data.byteLength < headerSize) throw new Error('Corrupt chunked file: header is cut off');
	const header = new Uint8Array(data.slice(0, headerSize));
	const totalChunks = new DataView(header.buffer).getUint32(8);
	const chunks = parseChunks(data, headerSize);
	if (!chunks) throw new Error('Corrupt chunked file: chunks are out of order or cut off');
	if (chunks.length !== totalChunks) throw new Error('Corrupt chunked file: chunks are missing');
	const key = await getDriveKey();
	return decryptChunkRun(key, chunks, fch2 ? header : null);
}

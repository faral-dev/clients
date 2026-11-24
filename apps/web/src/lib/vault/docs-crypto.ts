/**
 * Docs E2EE: encrypt TipTap JSON (or spreadsheet) content before storage.
 *
 * A document is a Drive file, so its content is encrypted with that file's node key (the Drive
 * key tree): `[FARAL_DOC_FEK]` + base64(`[4B key version][12B IV][AES-256-GCM ciphertext]`), with
 * the file's node id and the key version as AAD, so content can't be moved to another document or
 * key version. Sharing the file shares the document.
 *
 * Documents from before the key tree carry `[FARAL_DOC_AES]`: one per-user key for every document
 * (`documents:<email>`), wrapped with the Content Key in KMS. They decrypt as before and move to
 * their file's key when their owner opens them.
 *
 * Metadata (title, timestamps) stays plaintext.
 */

import { vault } from '$lib/vault/vault.svelte.js';
import { encryptContent, decryptContent } from '$lib/kms/content-crypto.js';
import { auth } from '$lib/stores/auth.svelte.js';
import { fromBase64, nodeKey, toBase64, uuidBytes, type KeyedNode } from './drive-keys.js';

const MARKER_AES = '[FARAL_DOC_AES]';
const MARKER_FEK = '[FARAL_DOC_FEK]';

function docsKeyRef(): string {
	return `documents:${auth.user?.email}`;
}

/** A document's Drive file, as far as its key goes. */
export type DocFile = KeyedNode;

const docFiles = new Map<string, DocFile>();

/** Record which Drive file an open document is, so its images decrypt with that file's key. */
export function registerDocFile(docId: string, file: DocFile): void {
	docFiles.set(docId, file);
}

/** The Drive file of a document opened this session, if known. */
export function registeredDocFile(docId: string): DocFile | undefined {
	return docFiles.get(docId);
}

/**
 * Reload the Drive file of a document opened this session, after its key rotated (the server
 * answers a save under the old key version with 409 key_version_changed), and record it.
 */
export async function refreshDocFile(docId: string): Promise<DocFile | undefined> {
	const file = docFiles.get(docId);
	if (!file) return undefined;
	const { loadDriveRow } = await import('./drive-files.js');
	const row = await loadDriveRow(file.id);
	docFiles.set(docId, row);
	return row;
}

/** Where a document's file comes from: the row itself, or a lookup made only when needed. */
export type DocFileSource =
	DocFile | null | undefined | (() => Promise<DocFile | null | undefined>);

async function resolveFile(source: DocFileSource): Promise<DocFile | null> {
	if (typeof source === 'function') return (await source()) ?? null;
	return source ?? null;
}

function contentAAD(fileId: string, version: number): Uint8Array<ArrayBuffer> {
	const aad = new Uint8Array(20);
	aad.set(uuidBytes(fileId), 0);
	new DataView(aad.buffer).setUint32(16, version);
	return aad;
}

/** Encrypt content under a document file's node key, at a given key version. */
export async function encryptDocContentForFile(
	contentJson: unknown,
	fileId: string,
	version: number,
	key: CryptoKey
): Promise<{ _encrypted: string }> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ct = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv, additionalData: contentAAD(fileId, version) },
			key,
			new TextEncoder().encode(JSON.stringify(contentJson))
		)
	);
	const body = new Uint8Array(4 + 12 + ct.length);
	new DataView(body.buffer).setUint32(0, version);
	body.set(iv, 4);
	body.set(ct, 16);
	return { _encrypted: MARKER_FEK + toBase64(body) };
}

/**
 * Encrypt document content for storage: under the document file's current key, or under the
 * per-user documents key while the file has none yet (a legacy document not yet opened).
 */
export async function encryptDocContent(
	contentJson: unknown,
	file?: DocFile | null
): Promise<unknown> {
	if (file?.key_version != null) {
		const key = await nodeKey(file);
		return encryptDocContentForFile(contentJson, file.id, file.key_version, key);
	}
	await vault.ensureContentKey();
	if (!vault.contentPublicKey) {
		throw new Error('Encryption key not available. Please log out and log back in.');
	}
	const encrypted = await encryptContent(docsKeyRef(), 'document', JSON.stringify(contentJson));
	return { _encrypted: MARKER_AES + encrypted };
}

/**
 * Thrown when a document's content is encrypted but cannot be decrypted: the content key is not
 * available, the ciphertext was altered, or the format is unknown. Callers must not fall back to
 * the ciphertext: an editor opened on it starts empty, and its next save overwrites the real
 * content.
 */
export class DocDecryptError extends Error {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, options);
		this.name = 'DocDecryptError';
	}
}

/**
 * Decrypt document content after retrieval. A document with no content yet (null, or `{}` as the
 * server stores a new one) is returned as is. Any other content either decrypts or throws
 * DocDecryptError: there is no unencrypted document. Content on the file key needs the document's file, which is looked up only
 * then.
 */
export async function decryptDocContent(
	docId: string,
	contentJson: unknown,
	file?: DocFileSource
): Promise<unknown> {
	const marker = docContentMarker(contentJson);
	if (!marker) {
		// Only a document that holds nothing yet may be unencrypted. Any other content without
		// encryption did not come from a client: showing it would let the server put words in
		// the document.
		if (isEmptyDocContent(contentJson)) return contentJson;
		throw new DocDecryptError('This document is stored without encryption, so it was not opened.');
	}
	const encrypted = (contentJson as { _encrypted: string })._encrypted;

	if (marker === 'unknown') {
		throw new DocDecryptError(
			'This document uses an encryption format that is no longer supported.'
		);
	}

	await vault.ensureContentKey();
	if (!vault.contentPrivateKey) {
		throw new DocDecryptError('Unlock your vault to open this document.');
	}

	try {
		if (marker === 'file') {
			const docFile = await resolveFile(file);
			if (!docFile) throw new Error(`Document ${docId} has no file to take its key from`);
			const body = fromBase64(encrypted.slice(MARKER_FEK.length));
			if (body.length < 4 + 12 + 16) throw new Error('Content is cut off');
			const version = new DataView(body.buffer, body.byteOffset).getUint32(0);
			const key = await nodeKey(
				docFile.key_version === version ? docFile : { id: docFile.id, key_version: version }
			);
			const plaintext = await crypto.subtle.decrypt(
				{ name: 'AES-GCM', iv: body.slice(4, 16), additionalData: contentAAD(docFile.id, version) },
				key,
				body.slice(16)
			);
			return JSON.parse(new TextDecoder().decode(plaintext));
		}
		const plaintext = await decryptContent(docsKeyRef(), encrypted.slice(MARKER_AES.length));
		return JSON.parse(plaintext);
	} catch (err) {
		throw new DocDecryptError('This document could not be decrypted.', { cause: err });
	}
}

/**
 * Which key a document's content is encrypted with: its file's ('file'), the per-user documents
 * key ('legacy'), an envelope this client doesn't know ('unknown'), or none (null).
 */
/** A document that holds nothing yet: no content at all, or the empty object a new one is stored as. */
export function isEmptyDocContent(contentJson: unknown): boolean {
	if (contentJson == null || contentJson === '') return true;
	return (
		typeof contentJson === 'object' &&
		!Array.isArray(contentJson) &&
		Object.keys(contentJson as object).length === 0
	);
}

export function docContentMarker(contentJson: unknown): 'file' | 'legacy' | 'unknown' | null {
	if (!contentJson || typeof contentJson !== 'object') return null;
	const encrypted = (contentJson as Record<string, unknown>)._encrypted;
	if (typeof encrypted !== 'string') return null;
	if (encrypted.startsWith(MARKER_FEK)) return 'file';
	if (encrypted.startsWith(MARKER_AES)) return 'legacy';
	return 'unknown';
}

/**
 * Check if document content is encrypted.
 */
export function isDocContentEncrypted(contentJson: unknown): boolean {
	const marker = docContentMarker(contentJson);
	return marker === 'file' || marker === 'legacy';
}

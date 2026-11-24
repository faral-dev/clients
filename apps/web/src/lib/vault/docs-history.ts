/**
 * Before a document is shared or linked, everything about it moves to its file's key, so the
 * people it is shared with can read its whole history (drive-key-tree, phase 4):
 * - versions still on the per-user documents key are re-encrypted under the file key;
 * - images still on the per-user drive key are re-encrypted as FSK1 blobs under the file key;
 * - images from before image encryption, stored in the clear and shown by URL, are encrypted
 *   under the file key, and every content that shows them (the document and its versions) is
 *   updated to point at them encrypted.
 * The server replaces each blob in place. Each image is converted once, however many versions
 * show it.
 */

import * as docsApi from '$lib/api/docs.js';
import { authFetch } from '$lib/api/client.js';
import { decryptData, encryptNodeContent, keyedBlobHeader } from './drive-crypto.js';
import * as keys from './drive-keys.js';
import { nodeKey } from './drive-keys.js';
import { loadDriveRow } from './drive-files.js';
import {
	decryptDocContent,
	docContentMarker,
	encryptDocContentForFile,
	type DocFile
} from './docs-crypto.js';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

export interface HistoryMoved {
	versions: number;
	images: number;
	/** The document content, updated if plain images were encrypted (then it was saved too). */
	content: unknown;
	/** The document's revision afterwards. */
	revision: number;
}

type ImageNode = { type?: string; attrs?: Record<string, unknown>; content?: unknown[] };

function* imageNodes(node: unknown): Generator<ImageNode> {
	if (!node || typeof node !== 'object') return;
	const n = node as ImageNode;
	if (n.type === 'image' && n.attrs) yield n;
	if (Array.isArray(n.content)) for (const child of n.content) yield* imageNodes(child);
}

export async function moveDocHistoryToFileKey(
	docId: string,
	file: DocFile,
	content: unknown,
	revision: number
): Promise<HistoryMoved> {
	if (file.key_version == null) throw new Error('The document has no key of its own yet');
	const version = file.key_version;
	const key = await nodeKey(file);
	const plainSrc = new RegExp(`/docs/${docId}/images/(${UUID})$`, 'i');

	// Which image a node shows, and whether it is one stored in the clear (shown by URL).
	const imageOf = (img: ImageNode): { id: string; plain: boolean } | null => {
		const attrs = img.attrs!;
		if (typeof attrs.faralImage === 'string') {
			const [doc, id] = attrs.faralImage.split('/');
			return doc === docId && id ? { id, plain: false } : null;
		}
		const m = typeof attrs.src === 'string' ? plainSrc.exec(attrs.src) : null;
		return m ? { id: m[1], plain: true } : null;
	};

	// Every content: the document's own, then each version's, decrypted.
	const versions: Array<{ id: string; legacy: boolean; content: unknown }> = [];
	for (const v of (await docsApi.listVersions(docId)) ?? []) {
		const full = await docsApi.getVersion(docId, v.id);
		const marker = docContentMarker(full.content_json);
		if (marker !== 'legacy' && marker !== 'file') continue;
		versions.push({
			id: v.id,
			legacy: marker === 'legacy',
			content: await decryptDocContent(docId, full.content_json, file)
		});
	}
	const contents = [content, ...versions.map((v) => v.content)];

	// Convert each image once.
	const converted = new Map<string, string>(); // image id -> MIME type, for images that were plain
	const done = new Set<string>();
	let images = 0;
	for (const c of contents) {
		for (const img of imageNodes(c)) {
			const ref = imageOf(img);
			if (!ref || done.has(ref.id)) continue;
			done.add(ref.id);
			const res = await authFetch(docsApi.getDocImageUrl(docId, ref.id));
			if (!res.ok) throw new Error(`Image download failed (${res.status})`);
			const data = await res.arrayBuffer();
			if (keyedBlobHeader(data)) continue; // already on the file key
			const plain = ref.plain ? new Uint8Array(data) : await decryptData(data);
			await docsApi.replaceDocImageContent(
				docId,
				ref.id,
				await encryptNodeContent(file.id, version, key, plain.slice().buffer as ArrayBuffer)
			);
			images++;
			if (ref.plain) {
				const type = res.headers.get('Content-Type') ?? '';
				converted.set(ref.id, type.startsWith('image/') ? type : 'image/png');
			}
		}
	}

	// Point every node that showed a converted image by URL at it encrypted.
	const patch = (c: unknown): boolean => {
		let changed = false;
		for (const img of imageNodes(c)) {
			const ref = imageOf(img);
			if (!ref?.plain || !converted.has(ref.id)) continue;
			img.attrs!.faralImage = `${docId}/${ref.id}`;
			img.attrs!.faralMime =
				typeof img.attrs!.faralMime === 'string' ? img.attrs!.faralMime : converted.get(ref.id);
			changed = true;
		}
		return changed;
	};

	let movedVersions = 0;
	for (const v of versions) {
		const patched = patch(v.content);
		if (!v.legacy && !patched) continue;
		await docsApi.replaceVersionContent(
			docId,
			v.id,
			await encryptDocContentForFile(v.content, file.id, version, key)
		);
		movedVersions++;
	}
	if (patch(content)) {
		revision = (
			await docsApi.updateDocumentContent(
				docId,
				await encryptDocContentForFile(content, file.id, version, key),
				revision
			)
		).revision;
	}
	return { versions: movedVersions, images, content, revision };
}

/**
 * Move an opened document onto its file's key. A legacy file gets its first key together with
 * the content re-encrypted under it (one commit on the server); a keyed file whose content is
 * still on the per-user key just saves it under the file key. Only content that actually arrived
 * is moved: a document whose blob failed to load comes back without content, and moving that
 * would store an empty document over the real one.
 */
export async function moveDocToFileKey(
	docId: string,
	file: DocFile & { parent_id?: string | null },
	content: unknown,
	revision: number
): Promise<{ file: DocFile; revision: number }> {
	if (file.key_version != null) {
		const key = await nodeKey(file);
		const saved = await docsApi.updateDocumentContent(
			docId,
			await encryptDocContentForFile(content, file.id, file.key_version, key),
			revision
		);
		return { file, revision: saved.revision };
	}
	const made = await keys.generateNodeKey(
		file.id,
		await keys.folderPlacement(file.parent_id ?? null)
	);
	try {
		await docsApi.rekeyDocument(
			docId,
			await encryptDocContentForFile(content, file.id, 1, made.key),
			made.tree_row
		);
	} catch (err) {
		// Another tab moved it first: its key won, and is the one to use from now on.
		if (keys.isKeyConflict(err, 'already_keyed'))
			return { file: await loadDriveRow(file.id), revision };
		throw err;
	}
	made.remember();
	// The same content on another key: not a change anyone else could have missed.
	return {
		file: {
			...file,
			key_version: 1,
			tree_key: { ...made.tree_row, node_id: file.id, key_version: 1 }
		},
		revision
	};
}

/**
 * Get one of the caller's documents ready to be shared: its content and its whole history on its
 * file's key, so the people it is shared with can read all of it.
 */
export async function prepareDocForSharing(fileId: string): Promise<void> {
	const doc = await docsApi.getDocByFileID(fileId);
	let file: DocFile & { parent_id?: string | null } = await loadDriveRow(fileId);
	const content = doc.content_json ? await decryptDocContent(doc.id, doc.content_json, file) : null;
	let revision = doc.revision ?? 0;
	if (file.key_version == null || docContentMarker(doc.content_json) === 'legacy') {
		({ file, revision } = await moveDocToFileKey(doc.id, file, content, revision));
	}
	await moveDocHistoryToFileKey(doc.id, file, content, revision);
}

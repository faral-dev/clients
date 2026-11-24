import { api } from './client.js';
import type { FaralDocument, DocumentListItem, DocumentVersion, DocumentImage } from './types.js';
import type { Rotation, TreeRow } from '$lib/vault/drive-keys.js';
import { API_URL } from '$lib/config.js';

const BASE = API_URL ? `${API_URL}/api` : '/api';

// --- Documents ---

/**
 * Create a document. Its Drive file is a keyed node at the root of the caller's Drive: the file id
 * is chosen by the client and its key wrapped with the tree root key (Drive key tree). A caller
 * with initial content encrypts it under that key first and passes the node it made; without one,
 * a node is made here.
 */
export async function createDocument(
	opts?: {
		title?: string;
		doc_type?: string;
		is_vault?: boolean;
		content_json?: unknown;
	},
	node?: { file_id: string; tree_row: TreeRow; parent_id?: string }
): Promise<FaralDocument> {
	if (!node) {
		const { newNodeKey } = await import('$lib/vault/drive-keys.js');
		const file_id = crypto.randomUUID();
		node = { file_id, tree_row: (await newNodeKey(file_id, null)).tree_row };
	}
	return api.post('/docs', { ...opts, ...node });
}

/**
 * Move a legacy document onto its file's key: the file's first tree row and the content
 * re-encrypted under that key, committed together.
 */
export function rekeyDocument(
	id: string,
	content_json: unknown,
	tree_row: TreeRow
): Promise<{ key_version: number }> {
	return api.post(`/docs/${id}/rekey`, { content_json, tree_row });
}

/** Replace a version's content with the same version re-encrypted under the file key. */
export function replaceVersionContent(
	docId: string,
	versionId: string,
	content_json: unknown
): Promise<{ status: string }> {
	return api.put(`/docs/${docId}/versions/${versionId}/content`, { content_json });
}

/** Replace an image's blob with the same image as an FSK1 blob under the file key. */
export async function replaceDocImageContent(
	docId: string,
	imageId: string,
	blob: Blob
): Promise<void> {
	const { authFetch } = await import('./client.js');
	const res = await authFetch(`${BASE}/docs/${docId}/images/${imageId}/content`, {
		method: 'PUT',
		headers: { 'Content-Type': 'application/octet-stream' },
		body: blob
	});
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new Error(body.error || res.statusText);
	}
}

export function getDocument(id: string): Promise<FaralDocument> {
	return api.get(`/docs/${id}`);
}

export function getDocByFileID(fileId: string): Promise<FaralDocument> {
	return api.get(`/docs/by-file/${fileId}`);
}

export function listDocuments(opts?: {
	filter?: 'all' | 'owned' | 'trash';
	limit?: number;
	offset?: number;
}): Promise<DocumentListItem[]> {
	const params = new URLSearchParams();
	if (opts?.filter) params.set('filter', opts.filter);
	if (opts?.limit) params.set('limit', String(opts.limit));
	if (opts?.offset) params.set('offset', String(opts.offset));
	const qs = params.toString();
	return api.get(`/docs${qs ? '?' + qs : ''}`);
}

/**
 * Save a document's content. baseRevision is the revision it was edited from: a save based on an
 * older one is refused with 409 doc_changed (someone else saved in between).
 */
export function updateDocumentContent(
	id: string,
	content_json: unknown,
	baseRevision: number
): Promise<{ status: string; revision: number }> {
	return api.put(`/docs/${id}`, { content_json, base_revision: baseRevision });
}

export function renameDocument(id: string, title: string): Promise<{ status: string }> {
	return api.patch(`/docs/${id}/title`, { title });
}

export function trashDocument(id: string): Promise<{ status: string }> {
	return api.delete(`/docs/${id}`);
}

export function restoreDocument(
	id: string,
	treeRow?: TreeRow,
	rotation?: Rotation
): Promise<{ status: string }> {
	return api.post(
		`/docs/${id}/restore`,
		treeRow || rotation ? { tree_row: treeRow, rotation } : undefined
	);
}

export function permanentlyDeleteDocument(id: string): Promise<{ status: string }> {
	return api.delete(`/docs/${id}/purge`);
}

// --- Versions ---

export function createVersion(docId: string, opts?: { name?: string }): Promise<DocumentVersion> {
	return api.post(`/docs/${docId}/versions`, opts);
}

export function listVersions(docId: string): Promise<DocumentVersion[]> {
	return api.get(`/docs/${docId}/versions`);
}

export function getVersion(docId: string, versionId: string): Promise<DocumentVersion> {
	return api.get(`/docs/${docId}/versions/${versionId}`);
}

export function restoreVersion(docId: string, versionId: string): Promise<{ status: string }> {
	return api.post(`/docs/${docId}/versions/${versionId}/restore`);
}

// --- Images ---

export async function uploadDocImage(docId: string, file: File): Promise<DocumentImage> {
	const form = new FormData();
	form.append('file', file);

	const { authFetch } = await import('./client.js');
	const res = await authFetch(`${BASE}/docs/${docId}/images`, {
		method: 'POST',
		body: form
	});
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new Error(body.error || res.statusText);
	}
	return res.json();
}

export function getDocImageUrl(docId: string, imageId: string): string {
	return `${BASE}/docs/${docId}/images/${imageId}`;
}

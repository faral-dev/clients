import { api, request, APIError } from './client.js';
import type {
	DriveItem,
	FileFavorite,
	DriveLabel,
	FileActivity,
	DriveQuota,
	VaultTrashContents
} from './types.js';
import type { DriveNodeKey } from '@faral/core/api-types';
import type { Rotation, SubtreeEntry, TreeRow } from '$lib/vault/drive-keys.js';
import { API_URL } from '$lib/config.js';

const BASE = API_URL ? `${API_URL}/api` : '/api';

// --- Folders ---

/** A keyed node's client-chosen id and tree row (Drive key tree). */
/** The size to show for a Drive item: a document's content and its images together. */
export function shownSize(item: { size_bytes?: number; images_bytes?: number }): number {
	return (item.size_bytes ?? 0) + (item.images_bytes ?? 0);
}

export interface NewNode {
	id: string;
	tree_row: TreeRow;
}

export function createFolder(
	name: string,
	parentId: string | undefined,
	node: NewNode
): Promise<DriveItem> {
	const body: Record<string, unknown> = { name, id: node.id, tree_row: node.tree_row };
	if (parentId) body.parentId = parentId;
	return api.post('/drive/folders', body);
}

export function listRootFolders(): Promise<DriveItem[]> {
	return api.get('/drive/folders');
}

export async function listFolderChildren(
	id: string
): Promise<{ items: DriveItem[]; folder_encrypted: boolean }> {
	return api.get(`/drive/folders/${encodeURIComponent(id)}/children`);
}

export function setFolderEncrypted(id: string): Promise<{ status: string; encrypted: boolean }> {
	return api.post(`/drive/folders/${encodeURIComponent(id)}/encrypt`);
}

export function unsetFolderEncrypted(id: string): Promise<{ status: string; encrypted: boolean }> {
	return api.delete(`/drive/folders/${encodeURIComponent(id)}/encrypt`);
}

export function renameFolder(id: string, name: string): Promise<{ status: string }> {
	return api.patch(`/drive/folders/${encodeURIComponent(id)}`, { name });
}

export function moveFolder(
	id: string,
	parentId: string | null,
	treeRow?: TreeRow,
	rotation?: Rotation
): Promise<{ status: string }> {
	return api.post(`/drive/folders/${encodeURIComponent(id)}/move`, {
		parentId,
		tree_row: treeRow,
		rotation
	});
}

export function trashFolder(id: string): Promise<{ status: string }> {
	return api.delete(`/drive/folders/${encodeURIComponent(id)}`);
}

// --- Files ---

export async function uploadFile(
	file: File | Blob,
	parentId: string | undefined,
	node: NewNode
): Promise<{ id: string; blobId: string; name: string; size: number }> {
	const form = new FormData();
	form.append('file', file);
	if (parentId) form.append('parentId', parentId);
	form.append('id', node.id);
	form.append('tree_row', JSON.stringify(node.tree_row));

	const { authFetch } = await import('./client.js');
	const res = await authFetch(`${BASE}/drive/files/upload`, {
		method: 'POST',
		body: form
	});
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new APIError(res.status, body.error || res.statusText);
	}
	return res.json();
}

// --- Chunked upload (S3 multipart) ---

export async function initChunkedUpload(req: {
	fileName: string;
	contentType: string;
	totalSize: number;
}): Promise<{ uploadId: string; fileId: string; s3Key: string }> {
	return api.post('/drive/files/init-chunked', req);
}

export async function uploadChunk(
	uploadId: string,
	s3Key: string,
	partNumber: number,
	blob: Blob
): Promise<{ etag: string; partNumber: number }> {
	const form = new FormData();
	form.append('uploadId', uploadId);
	form.append('s3Key', s3Key);
	form.append('partNumber', String(partNumber));
	form.append('chunkSize', String(blob.size));
	form.append('chunk', blob);

	const { authFetch } = await import('./client.js');
	const res = await authFetch(`${BASE}/drive/files/upload-chunk`, {
		method: 'POST',
		body: form
	});
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new Error(body.error || res.statusText);
	}
	return res.json();
}

export async function finalizeChunkedUpload(req: {
	uploadId: string;
	fileId: string;
	s3Key: string;
	fileName: string;
	fileType: string;
	parentId?: string;
	totalSize: number;
	parts: Array<{ partNumber: number; etag: string }>;
	id: string;
	tree_row: TreeRow;
}): Promise<{ id: string; name: string; size: number }> {
	return api.post('/drive/files/finalize-chunked', req);
}

export function getFile(id: string): Promise<DriveItem> {
	return api.get(`/drive/files/${encodeURIComponent(id)}`);
}

export function downloadFileUrl(id: string): string {
	return `${BASE}/drive/files/${encodeURIComponent(id)}/download`;
}

export function renameFile(id: string, name: string): Promise<{ status: string }> {
	return api.patch(`/drive/files/${encodeURIComponent(id)}`, { name });
}

export function moveFile(
	id: string,
	parentId: string | null,
	treeRow?: TreeRow,
	rotation?: Rotation
): Promise<{ status: string }> {
	return api.post(`/drive/files/${encodeURIComponent(id)}/move`, {
		parentId,
		tree_row: treeRow,
		rotation
	});
}

// --- Key tree ---

export function getPendingKeys(): Promise<{
	owner_id: string;
	root_key_version: number;
	pending: Array<{ id: string; parent_id?: string | null }>;
}> {
	return api.get('/drive/keys/pending');
}

export function keyFolders(
	folders: Array<TreeRow & { node_id: string }>
): Promise<{ keyed: string[]; refused: string[] }> {
	return api.post('/drive/keys', { folders });
}

export function getKeyPath(id: string): Promise<{ path: DriveNodeKey[] }> {
	return api.get(`/drive/files/${encodeURIComponent(id)}/key-path`);
}

/** Start moving a legacy file to its own key: a staging key and a multipart upload on it. */
export function rekeyInit(id: string): Promise<{ s3_key: string; upload_id: string }> {
	return api.post(`/drive/files/${encodeURIComponent(id)}/rekey/init`);
}

/** Commit a legacy file's re-encrypted blob, with its tree row. */
export function rekeyCommit(
	id: string,
	body: {
		old_s3_key: string;
		new_s3_key: string;
		upload_id: string;
		parts: Array<{ partNumber: number; etag: string }>;
		sha256: string;
		size: number;
		tree_row: TreeRow;
	}
): Promise<{ key_version: number; size: number }> {
	return api.post(`/drive/files/${encodeURIComponent(id)}/rekey`, body);
}

export function trashFile(id: string): Promise<{ status: string }> {
	return api.delete(`/drive/files/${encodeURIComponent(id)}`);
}

// --- Regular drive trash ---

export function listTrash(): Promise<DriveItem[]> {
	return api.get('/drive/trash');
}

export function restoreTrashItem(
	id: string,
	treeRow?: TreeRow,
	rotation?: Rotation
): Promise<{ status: string }> {
	return api.post(
		`/drive/trash/${id}/restore`,
		treeRow || rotation ? { tree_row: treeRow, rotation } : undefined
	);
}

export function purgeTrashItem(id: string): Promise<{ status: string }> {
	return api.delete(`/drive/trash/${id}`);
}

export function emptyTrash(): Promise<{ status: string; count: string }> {
	return api.delete('/drive/trash');
}

// --- Vault trash (vault-specific) ---

export function restoreVaultFile(id: string): Promise<{ status: string }> {
	return api.post(`/drive/vault/files/${id}/restore`);
}

export function purgeVaultFile(id: string): Promise<{ status: string }> {
	return api.delete(`/drive/vault/files/${id}/purge`);
}

export function listVaultTrash(): Promise<VaultTrashContents> {
	return api.get('/drive/vault/trash');
}

// --- Shared Features ---

export function listFavorites(): Promise<FileFavorite[]> {
	return api.get('/drive/favorites');
}

export function addFavorite(file_type: string, file_ref: string): Promise<{ status: string }> {
	return api.post('/drive/favorites', { file_type, file_ref });
}

export function removeFavorite(file_type: string, file_ref: string): Promise<{ status: string }> {
	return request('/drive/favorites', {
		method: 'DELETE',
		body: JSON.stringify({ file_type, file_ref })
	});
}

export function listRecent(): Promise<FileActivity[]> {
	return api.get('/drive/recent');
}

export function listLabels(): Promise<DriveLabel[]> {
	return api.get('/drive/labels');
}

export function createLabel(name: string, color: string): Promise<DriveLabel> {
	return api.post('/drive/labels', { name, color });
}

export function deleteLabel(id: string): Promise<{ status: string }> {
	return api.delete(`/drive/labels/${id}`);
}

export function addLabelToFile(
	fileId: string,
	labelId: string,
	fileType = 'regular'
): Promise<{ status: string }> {
	return api.post(`/drive/files/${encodeURIComponent(fileId)}/labels`, {
		label_id: labelId,
		file_type: fileType
	});
}

export function removeLabelFromFile(
	fileId: string,
	labelId: string,
	fileType = 'regular'
): Promise<{ status: string }> {
	return api.delete(
		`/drive/files/${encodeURIComponent(fileId)}/labels/${labelId}?file_type=${fileType}`
	);
}

// --- Sharing with members (key tree, phase 5) ---

/** View and download, or also edit (docs/architecture/README.md, Drive, "Editing what is shared"). */
export type SharePermission = 'view' | 'edit';

/** Someone a node is shared with. */
export interface NodeMember {
	user_id: string;
	email: string;
	name: string;
	permission: 'view' | 'edit';
	shared_at: string;
}

/** A node shared with the caller, with the caller's copy of its key and who shared it. */
export interface SharedNode extends DriveItem {
	permission: 'view' | 'edit';
	shared_by: string;
	shared_by_email: string;
	shared_at: string;
	member_key: DriveNodeKey | null;
}

/** Share one of the caller's keyed nodes with a member: their copy of its key, made for them. */
export function shareNode(
	id: string,
	body: {
		shared_with: string;
		key_version: number;
		wrapped_key: string;
		permission?: SharePermission;
	}
): Promise<{ id: string }> {
	return api.post(`/drive/files/${encodeURIComponent(id)}/share`, { permission: 'view', ...body });
}

export function listNodeMembers(id: string): Promise<{ members: NodeMember[] }> {
	return api.get(`/drive/files/${encodeURIComponent(id)}/members`);
}

/** Take a member off a node. A folder or document needs its subtree's rotation with it. */
export function unshareNode(
	id: string,
	userId: string,
	rotation?: Rotation
): Promise<{ status: string }> {
	return api.post(`/drive/files/${encodeURIComponent(id)}/unshare`, { user_id: userId, rotation });
}

export function getSubtree(id: string): Promise<{ nodes: SubtreeEntry[] }> {
	return api.get(`/drive/files/${encodeURIComponent(id)}/subtree`);
}

export function getSuccessors(id: string): Promise<{ successors: DriveNodeKey[] }> {
	return api.get(`/drive/files/${encodeURIComponent(id)}/successors`);
}

export function listSharedWithMe(): Promise<SharedNode[]> {
	return api.get('/drive/shared-with-me');
}

// A member's reads of what was shared with them.

export function getSharedNode(id: string): Promise<DriveItem & { permission?: SharePermission }> {
	return api.get(`/drive/shared/${encodeURIComponent(id)}`);
}

/** A shared folder's children, and what the caller may do there. */
export function listSharedChildren(
	id: string
): Promise<{ items: DriveItem[]; permission?: SharePermission }> {
	return api.get(`/drive/shared/${encodeURIComponent(id)}/children`);
}

/** Change what a member may do with one of the caller's shared nodes. */
export function setMemberPermission(
	id: string,
	userId: string,
	permission: SharePermission
): Promise<{ status: string }> {
	return api.patch(`/drive/files/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`, {
		permission
	});
}

export function sharedDownloadUrl(id: string): string {
	return `${BASE}/drive/shared/${encodeURIComponent(id)}/download`;
}

export function getSharedKeyPath(id: string): Promise<{ path: DriveNodeKey[] }> {
	return api.get(`/drive/shared/${encodeURIComponent(id)}/key-path`);
}

export function getSharedSuccessors(id: string): Promise<{ successors: DriveNodeKey[] }> {
	return api.get(`/drive/shared/${encodeURIComponent(id)}/successors`);
}

// --- External links (key tree, phase 6) ---

/** A link as its owner sees it: enough to show it again and to carry it through a rotation. */
export interface DriveLink {
	id: string;
	node_id: string;
	needs_passphrase: boolean;
	manager_kek: string;
	manager_secret: string;
	manager_key_version: number;
	expires_at: string;
	max_downloads?: number | null;
	download_count: number;
	failed_attempts: number;
	locked_until?: string | null;
	created_at: string;
}

/** A new link as the owner's client makes it; every key in it is wrapped (base64). */
export interface NewDriveLink {
	id: string;
	key_version: number;
	wrapped_key: string;
	auth_hash: string;
	kdf_salt?: string;
	kdf_params?: Record<string, number>;
	recipient_kek: string;
	manager_kek: string;
	manager_secret: string;
	expires_at: string;
	max_downloads?: number | null;
}

export function createLink(nodeId: string, link: NewDriveLink): Promise<DriveLink> {
	return api.post(`/drive/files/${encodeURIComponent(nodeId)}/links`, link);
}

export function listLinks(nodeId: string): Promise<{ links: DriveLink[] }> {
	return api.get(`/drive/files/${encodeURIComponent(nodeId)}/links`);
}

/** Revoke a link. A folder or document link needs its subtree's rotation with it. */
export function revokeLink(linkId: string, rotation?: Rotation): Promise<{ status: string }> {
	return api.post(
		`/drive/links/${encodeURIComponent(linkId)}/revoke`,
		rotation ? { rotation } : {}
	);
}

/** Clear a passphrase link's wait after wrong attempts. */
export function unlockLink(linkId: string): Promise<{ status: string }> {
	return api.post(`/drive/links/${encodeURIComponent(linkId)}/unlock`);
}

export function getQuota(): Promise<DriveQuota> {
	return api.get('/drive/quota');
}

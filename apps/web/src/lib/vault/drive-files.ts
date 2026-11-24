/**
 * Reading and writing Drive files on the key tree. Every place that decrypts Drive content goes
 * through readDriveFile, and every new Drive file is created through uploadDriveFile, so the
 * choice between a node key and the legacy per-user key is made in one place.
 */

import * as driveApi from '$lib/api/drive.js';
import { authFetch } from '$lib/api/client.js';
import type { DriveItem } from '$lib/api/types.js';
import { APIError } from '$lib/api/client.js';
import {
	buildRotation,
	ensureFolderKeys,
	folderPlacement,
	generateNodeKey,
	isKeyConflict,
	memberRowFor,
	movedTo,
	myUserId,
	newNodeKey,
	nodeKey,
	rememberRows,
	seenKeyed,
	treeRowFor,
	type KeyedNode,
	type Placement,
	type Rotation,
	type TreeRow
} from './drive-keys.js';
import {
	decryptFileContent,
	decryptNodeContent,
	encryptNodeChunked,
	encryptNodeContent
} from './drive-crypto.js';

/** Files up to this size go up as one FSK1 blob; larger ones in FCH3 chunks. */
export const CHUNK_THRESHOLD = 4 * 1024 * 1024;
const CHUNK_SIZE = 4 * 1024 * 1024;

type ReadableFile = KeyedNode & {
	mime_type?: string;
	s3_key?: string | null;
	parent_id?: string | null;
	owner_id?: string;
};

/**
 * Download one of the caller's Drive files and decrypt it. A keyed file decrypts only with its
 * own node key, and its blob must name it; a legacy file decrypts with the per-user key, unless
 * this device has seen it keyed before (then the server is rolling it back, and it is refused).
 *
 * `migrate` is for an explicit open in the viewer or editor: those are the moments a legacy file
 * moves to its own key. Reads for search, compose attach, imports and copies never migrate.
 */
export async function readDriveFile(
	file: ReadableFile,
	opts: { migrate?: boolean } = {}
): Promise<Blob> {
	// Someone else's file is one shared with the caller, read through the member routes.
	const shared = file.owner_id != null && file.owner_id !== (await myUserId());
	const res = await authFetch(
		shared ? driveApi.sharedDownloadUrl(file.id) : driveApi.downloadFileUrl(file.id)
	);
	if (!res.ok) throw new Error(`Download failed (${res.status})`);
	let row: ReadableFile = file;
	// A tab holding an older row than the blob it was served refetches the row before decrypting.
	const served = res.headers.get('X-Key-Version');
	if ((served ?? null) !== (file.key_version == null ? null : String(file.key_version))) {
		row = shared ? await driveApi.getSharedNode(file.id) : await driveApi.getFile(file.id);
		rememberRows([row]);
	}
	const data = await res.arrayBuffer();
	const type = row.mime_type || 'application/octet-stream';
	if (row.key_version != null) {
		const key = await nodeKey(row);
		return new Blob([await decryptNodeContent(data, row.id, row.key_version, key)], { type });
	}
	if (shared)
		throw new Error(
			"This file is still on its owner's old key. Ask them to open it once, then try again."
		);
	if (await seenKeyed(row.id))
		throw new Error('Drive served this file without its key. Reload and try again.');
	const plain = new Blob([await decryptFileContent(data)], { type });
	// Opening is never slowed or blocked by the migration: the plaintext goes back now.
	if (opts.migrate) void migrateLegacyFile(row, plain);
	return plain;
}

const migrating = new Set<string>();

/**
 * Move a legacy file to its own key, in the background, after its owner opened it: re-encrypt the
 * plaintext under a fresh node key (FSK1, or FCH3 over 4 MB) into a staging blob, then commit the
 * swap. The server commits only if the file is unchanged and the upload matches its size and
 * checksum; any failure leaves the file as it was, and the next open retries. The new key is used
 * only after the commit, so a migration that loses to another device is simply dropped.
 */
export async function migrateLegacyFile(row: ReadableFile, plain: Blob): Promise<boolean> {
	if (!row.s3_key || row.key_version != null || migrating.has(row.id)) return false;
	migrating.add(row.id);
	try {
		const at = await folderPlacement(row.parent_id ?? null);
		const made = await generateNodeKey(row.id, at);
		const parts: Blob[] = [];
		if (plain.size <= CHUNK_THRESHOLD) {
			parts.push(await encryptNodeContent(row.id, 1, made.key, await plain.arrayBuffer()));
		} else {
			for await (const { blob } of encryptNodeChunked(row.id, 1, made.key, plain, CHUNK_SIZE))
				parts.push(blob);
		}
		const whole = await new Blob(parts).arrayBuffer();
		const sha256 = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', whole)), (b) =>
			b.toString(16).padStart(2, '0')
		).join('');

		const init = await driveApi.rekeyInit(row.id);
		const uploaded: Array<{ partNumber: number; etag: string }> = [];
		for (let i = 0; i < parts.length; i++) {
			const res = await driveApi.uploadChunk(init.upload_id, init.s3_key, i + 1, parts[i]);
			uploaded.push({ partNumber: res.partNumber, etag: res.etag });
		}
		await driveApi.rekeyCommit(row.id, {
			old_s3_key: row.s3_key,
			new_s3_key: init.s3_key,
			upload_id: init.upload_id,
			parts: uploaded,
			sha256,
			size: whole.byteLength,
			tree_row: made.tree_row
		});
		made.remember();
		return true;
	} catch (err) {
		console.warn('[drive] moving a file to its own key failed; the next open retries', err);
		return false;
	} finally {
		migrating.delete(row.id);
	}
}

/**
 * A Drive row by id, with its tree row remembered: one of the caller's own, or else one shared
 * with them.
 */
export async function loadDriveRow(id: string): Promise<DriveItem> {
	let row: DriveItem;
	try {
		row = await driveApi.getFile(id);
	} catch (err) {
		if (!(err instanceof APIError && err.status === 404)) throw err;
		row = await driveApi.getSharedNode(id);
	}
	rememberRows([row]);
	return row;
}

/** Move one of the caller's legacy files to its own key now, and return its keyed row. */
async function keyLegacyFile(id: string): Promise<DriveItem> {
	const row = await driveApi.getFile(id);
	if (row.key_version == null && !(await migrateLegacyFile(row, await readDriveFile(row)))) {
		throw new Error(`Couldn't get "${row.name}" ready to move there. Try again.`);
	}
	const keyed = await driveApi.getFile(id);
	rememberRows([keyed]);
	return keyed;
}

/** Look a file up by id and read it (for views that only hold an id). */
export async function readDriveFileById(id: string): Promise<Blob> {
	return readDriveFile(await loadDriveRow(id));
}

/**
 * Encrypt and upload a new Drive file into a folder (or the root) as a keyed node: a fresh id and
 * key, FSK1 or FCH3, and its tree row in the same request.
 */
export async function uploadDriveFile(
	file: File,
	parentId: string | null | undefined,
	onProgress?: (completedBytes: number, totalBytes: number) => void
): Promise<{ id: string; name: string; size: number }> {
	await ensureFolderKeys();
	const at = await folderPlacement(parentId);
	const id = crypto.randomUUID();
	const { key, tree_row } = await newNodeKey(id, at);
	const type = file.type || 'application/octet-stream';

	if (file.size <= CHUNK_THRESHOLD) {
		const blob = await encryptNodeContent(id, 1, key, await file.arrayBuffer());
		const uploaded = await driveApi.uploadFile(
			new File([blob], file.name, { type }),
			parentId ?? undefined,
			{ id, tree_row }
		);
		return { id: uploaded.id, name: uploaded.name, size: uploaded.size };
	}

	const init = await driveApi.initChunkedUpload({
		fileName: file.name,
		contentType: type,
		totalSize: file.size
	});
	const parts: Array<{ partNumber: number; etag: string }> = [];
	let done = 0;
	onProgress?.(0, file.size);
	for await (const { index, blob } of encryptNodeChunked(id, 1, key, file, CHUNK_SIZE)) {
		const result = await driveApi.uploadChunk(init.uploadId, init.s3Key, index + 1, blob);
		parts.push({ partNumber: result.partNumber, etag: result.etag });
		done += Math.min(CHUNK_SIZE, file.size - index * CHUNK_SIZE);
		onProgress?.(done, file.size);
	}
	return driveApi.finalizeChunkedUpload({
		uploadId: init.uploadId,
		fileId: init.fileId,
		s3Key: init.s3Key,
		fileName: file.name,
		fileType: type,
		parentId: parentId ?? undefined,
		totalSize: file.size,
		parts,
		id,
		tree_row
	});
}

/**
 * Copy a file: decrypt it and upload the plaintext as a new node with a new key. Reusing the
 * original's key would mean that sharing the copy also hands out the original.
 */
export async function copyDriveFile(
	file: DriveItem,
	parentId: string | null,
	name = `Copy of ${file.name}`
) {
	const plain = await readDriveFile(file);
	return uploadDriveFile(new File([plain], name, { type: file.mime_type }), parentId);
}

/** Create a keyed folder. */
export async function createDriveFolder(name: string, parentId: string | null): Promise<DriveItem> {
	await ensureFolderKeys();
	const at = await folderPlacement(parentId);
	const id = crypto.randomUUID();
	const { tree_row } = await newNodeKey(id, at);
	const created = await driveApi.createFolder(name, parentId ?? undefined, { id, tree_row });
	rememberRows([created]);
	return created;
}

// --- Rotation-aware writes ---
//
// An operation that takes access away from someone (taking a member off a node, moving a node
// out of a shared folder) rotates the subtree's keys in the same request. The server says when
// one is needed (409 rotation_required), and refuses a rotation that went stale while it was
// built (rotation_incomplete, key_version_changed): the client builds it again from a fresh read.

const ROTATION_ATTEMPTS = 3;

function isStaleRotation(err: unknown): boolean {
	return isKeyConflict(err, 'rotation_incomplete') || isKeyConflict(err, 'key_version_changed');
}

/** Run an operation with a rotation of `rootId`'s subtree, rebuilding it if it went stale. */
async function rotateAndRun(
	rootId: string,
	rootAt: () => Promise<Placement | null>,
	op: (rotation: Rotation) => Promise<unknown>,
	revoked?: string
): Promise<void> {
	for (let attempt = 1; ; attempt++) {
		const { nodes } = await driveApi.getSubtree(rootId);
		const built = await buildRotation(nodes, await rootAt(), revoked);
		try {
			await op(built.rotation);
			built.applied();
			return;
		} catch (err) {
			if (!isStaleRotation(err) || attempt >= ROTATION_ATTEMPTS) throw err;
		}
	}
}

/** Run an operation, adding a rotation of `rootId`'s subtree when the server asks for one. */
async function withRotation(
	rootId: string,
	rootAt: () => Promise<Placement | null>,
	op: (rotation?: Rotation) => Promise<unknown>,
	revoked?: string
): Promise<{ rotated: boolean }> {
	try {
		await op();
		return { rotated: false };
	} catch (err) {
		if (!isKeyConflict(err, 'rotation_required')) throw err;
	}
	await rotateAndRun(rootId, rootAt, op, revoked);
	return { rotated: true };
}

/** Where a node sits now, from its tree row: its parent folder's key, or the root. */
function placementOf(node: {
	tree_key?: { holder_type: string; holder_id: string; holder_key_version?: number | null } | null;
}): Placement | null {
	const row = node.tree_key;
	if (!row || row.holder_type !== 'parent') return null;
	return { id: row.holder_id, key_version: row.holder_key_version ?? 0 };
}

/**
 * Move a file or folder. A keyed node carries its key re-wrapped for the new parent; moving it
 * out of a shared folder rotates its subtree too.
 */
export async function moveDriveNode(node: DriveItem, parentId: string | null): Promise<void> {
	const move = node.is_folder ? driveApi.moveFolder : driveApi.moveFile;
	if (node.key_version == null) {
		try {
			await move(node.id, parentId);
			return;
		} catch (err) {
			// Into a shared or linked folder a file has to be on its own key, or its members and
			// links couldn't open it: move it there first, then move it as a keyed node.
			if (!isKeyConflict(err, 'node_unkeyed') || node.is_folder) throw err;
			node = await keyLegacyFile(node.id);
		}
	}
	const keyed = node;
	const at = await folderPlacement(parentId);
	const row = await treeRowFor(keyed, at);
	// Someone else's item, in a folder shared with the caller to edit: a move that would take it
	// away from other people needs a rotation only its owner can build, so it is just refused.
	if (keyed.owner_id && keyed.owner_id !== (await myUserId())) {
		await move(keyed.id, parentId, row);
		movedTo(keyed.id, keyed.key_version!, row);
		return;
	}
	const { rotated } = await withRotation(
		keyed.id,
		async () => at,
		(rotation) => move(keyed.id, parentId, row, rotation)
	);
	if (!rotated) movedTo(keyed.id, keyed.key_version!, row);
}

/**
 * Restore a trashed item. If its folder is in the trash too it comes back at the root, which for
 * a keyed node needs its key re-wrapped with the root key (the server asks, and this sends it),
 * and, when it leaves a shared folder that way, its subtree rotated.
 */
export async function restoreDriveNode(id: string): Promise<void> {
	await restoreKeyed(
		async () => id,
		(row, rotation) => driveApi.restoreTrashItem(id, row, rotation)
	);
}

/**
 * The same for a document, whose Drive file is the node. The file id is looked up only when the
 * server asks for a row.
 */
export async function restoreDocumentNode(
	docId: string,
	fileIdOf: () => Promise<string | null | undefined>,
	restore: (docId: string, treeRow?: TreeRow, rotation?: Rotation) => Promise<unknown>
): Promise<void> {
	await restoreKeyed(fileIdOf, (row, rotation) => restore(docId, row, rotation));
}

async function restoreKeyed(
	fileIdOf: () => Promise<string | null | undefined>,
	restore: (row?: TreeRow, rotation?: Rotation) => Promise<unknown>
): Promise<void> {
	let fileId: string;
	try {
		await restore();
		return;
	} catch (err) {
		if (!isKeyConflict(err, 'rotation_required') && !isKeyConflict(err, 'tree_row_required'))
			throw err;
		const id = await fileIdOf();
		if (!id) throw err; // without a file there is no key to re-wrap
		fileId = id;
		if (isKeyConflict(err, 'rotation_required')) return rotated();
	}
	async function rotated() {
		await rotateAndRun(
			fileId,
			async () => null,
			(rotation) => restore(undefined, rotation)
		);
	}
	const node = await driveApi.getFile(fileId);
	try {
		await restore(await treeRowFor(node, null));
	} catch (err) {
		if (!isKeyConflict(err, 'rotation_required')) throw err;
		await rotated();
	}
}

// --- Sharing with members ---

/**
 * Get a subtree ready to be shared: every folder keyed, every legacy file in it moved to its own
 * key, and every document's content and history on its file's key. A member can only read what
 * is on the tree.
 */
export async function prepareForSharing(rootId: string): Promise<DriveItem> {
	await ensureFolderKeys();
	const { nodes } = await driveApi.getSubtree(rootId);
	for (const n of nodes) {
		if (n.is_folder) continue;
		if (n.is_doc) {
			const { prepareDocForSharing } = await import('./docs-history.js');
			await prepareDocForSharing(n.id);
		} else if (n.key_version == null) {
			const row = await driveApi.getFile(n.id);
			if (row.key_version != null) continue;
			const plain = await readDriveFile(row);
			if (!(await migrateLegacyFile(row, plain)))
				throw new Error(`Couldn't get "${row.name}" ready to share. Try again.`);
		}
	}
	const root = await driveApi.getFile(rootId);
	rememberRows([root]);
	if (root.key_version == null)
		throw new Error('This item has no key yet. Reload Drive and try again.');
	return root;
}

/** Share one of the caller's files or folders with a member of their organization. */
export async function shareDriveNode(
	id: string,
	member: { id: string; email: string },
	permission: driveApi.SharePermission = 'view'
): Promise<void> {
	let node = await prepareForSharing(id);
	for (let attempt = 1; ; attempt++) {
		try {
			await driveApi.shareNode(id, {
				shared_with: member.id,
				key_version: node.key_version!,
				wrapped_key: await memberRowFor(node, member),
				permission
			});
			return;
		} catch (err) {
			// It rotated while the row was made: make it again for the new version.
			if (!isKeyConflict(err, 'key_version_changed') || attempt >= ROTATION_ATTEMPTS) throw err;
			node = await driveApi.getFile(id);
			rememberRows([node]);
		}
	}
}

/**
 * Take a member off one of the caller's nodes. For a folder or a document the subtree rotates in
 * the same request, so nothing added or saved afterwards is readable to them.
 */
export async function unshareDriveNode(id: string, memberId: string): Promise<void> {
	await withRotation(
		id,
		async () => placementOf(await driveApi.getFile(id)),
		(rotation) => driveApi.unshareNode(id, memberId, rotation),
		memberId
	);
}

/**
 * Revoke one of the caller's links. For a folder or a document the subtree rotates in the same
 * request, carrying every other link and member over to the new keys.
 */
export async function revokeDriveLink(nodeId: string, linkId: string): Promise<void> {
	await withRotation(
		nodeId,
		async () => placementOf(await driveApi.getFile(nodeId)),
		(rotation) => driveApi.revokeLink(linkId, rotation),
		linkId
	);
}

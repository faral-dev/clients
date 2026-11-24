import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	get: vi.fn().mockResolvedValue({}),
	post: vi.fn().mockResolvedValue({}),
	put: vi.fn().mockResolvedValue({}),
	patch: vi.fn().mockResolvedValue({}),
	del: vi.fn().mockResolvedValue({}),
	request: vi.fn().mockResolvedValue({}),
	authFetch: vi.fn()
}));

vi.mock('./client.js', () => ({
	api: { get: h.get, post: h.post, put: h.put, patch: h.patch, delete: h.del },
	request: h.request,
	authFetch: h.authFetch,
	APIError: class APIError extends Error {
		constructor(
			public status: number,
			message: string
		) {
			super(message);
		}
	}
}));
vi.mock('$lib/config.js', () => ({ API_URL: '' }));

import * as drive from './drive.js';

beforeEach(() => vi.clearAllMocks());

const ROW = {
	holder_type: 'root' as const,
	holder_id: 'o',
	holder_key_version: 1,
	wrapped_key: 'AQ=='
};

/** The multipart fields of the last authFetch call, in order. */
function sentForm(): [string, FormDataEntryValue][] {
	const init = h.authFetch.mock.calls.at(-1)![1] as RequestInit;
	return [...(init.body as FormData).entries()];
}

describe('folders and files', () => {
	// IDs land in the path; encoding keeps a crafted id from addressing another route.
	it('encodes ids in paths', async () => {
		await drive.renameFile('a/b?c', 'n');
		await drive.listFolderChildren('../x');
		await drive.getFile('a#b');
		expect(h.patch).toHaveBeenCalledWith('/drive/files/a%2Fb%3Fc', { name: 'n' });
		expect(h.get).toHaveBeenCalledWith('/drive/folders/..%2Fx/children');
		expect(h.get).toHaveBeenCalledWith('/drive/files/a%23b');
		expect(drive.downloadFileUrl('a/b')).toBe('/api/drive/files/a%2Fb/download');
	});

	it('creates a folder with its client id and tree row, at the root or inside a parent', async () => {
		await drive.createFolder('Top', undefined, { id: 'n1', tree_row: ROW });
		await drive.createFolder('Sub', 'p1', { id: 'n2', tree_row: ROW });
		expect(h.post).toHaveBeenNthCalledWith(1, '/drive/folders', {
			name: 'Top',
			id: 'n1',
			tree_row: ROW
		});
		expect(h.post).toHaveBeenNthCalledWith(2, '/drive/folders', {
			name: 'Sub',
			parentId: 'p1',
			id: 'n2',
			tree_row: ROW
		});
	});

	it('moves to the root with a null parent, carrying the tree row for the new place', async () => {
		await drive.moveFile('f', null, ROW);
		await drive.moveFolder('d', 'p');
		expect(h.post).toHaveBeenCalledWith('/drive/files/f/move', { parentId: null, tree_row: ROW });
		expect(h.post).toHaveBeenCalledWith('/drive/folders/d/move', {
			parentId: 'p',
			tree_row: undefined
		});
	});

	it('calls the key tree routes', async () => {
		await drive.getPendingKeys();
		await drive.keyFolders([{ ...ROW, node_id: 'n' }]);
		await drive.getKeyPath('a/b');
		expect(h.get).toHaveBeenCalledWith('/drive/keys/pending');
		expect(h.post).toHaveBeenCalledWith('/drive/keys', { folders: [{ ...ROW, node_id: 'n' }] });
		expect(h.get).toHaveBeenCalledWith('/drive/files/a%2Fb/key-path');
	});

	it('calls the rekey routes for moving a legacy file to its own key', async () => {
		await drive.rekeyInit('a/b');
		const body = {
			old_s3_key: 'o',
			new_s3_key: 'n',
			upload_id: 'u',
			parts: [],
			sha256: 'f'.repeat(64),
			size: 3,
			tree_row: ROW
		};
		await drive.rekeyCommit('a/b', body);
		expect(h.post).toHaveBeenCalledWith('/drive/files/a%2Fb/rekey/init');
		expect(h.post).toHaveBeenCalledWith('/drive/files/a%2Fb/rekey', body);
	});

	it('uses the right verbs for the rest of the file and folder routes', async () => {
		await drive.listRootFolders();
		await drive.setFolderEncrypted('d');
		await drive.unsetFolderEncrypted('d');
		await drive.renameFolder('d', 'n');
		await drive.trashFolder('d');
		await drive.trashFile('f');
		expect(h.get).toHaveBeenCalledWith('/drive/folders');
		expect(h.post).toHaveBeenCalledWith('/drive/folders/d/encrypt');
		expect(h.del).toHaveBeenCalledWith('/drive/folders/d/encrypt');
		expect(h.patch).toHaveBeenCalledWith('/drive/folders/d', { name: 'n' });
		expect(h.del).toHaveBeenCalledWith('/drive/folders/d');
		expect(h.del).toHaveBeenCalledWith('/drive/files/f');
	});
});

describe('uploads', () => {
	it('posts the file, parent, node id and tree row as multipart form data', async () => {
		h.authFetch.mockResolvedValue(new Response(JSON.stringify({ id: 'x' })));
		const res = await drive.uploadFile(new Blob(['ct']), 'p1', { id: 'n1', tree_row: ROW });
		expect(res).toEqual({ id: 'x' });
		expect(h.authFetch.mock.calls[0][0]).toBe('/api/drive/files/upload');
		const form = sentForm();
		expect(form.map(([k]) => k)).toEqual(['file', 'parentId', 'id', 'tree_row']);
		expect(JSON.parse(form[3][1] as string)).toEqual(ROW);
	});

	it('surfaces the server error code with its status', async () => {
		h.authFetch.mockResolvedValue(
			new Response(JSON.stringify({ error: 'client_outdated' }), { status: 409 })
		);
		await expect(
			drive.uploadFile(new Blob(['x']), undefined, { id: 'n', tree_row: ROW })
		).rejects.toMatchObject({
			status: 409,
			message: 'client_outdated'
		});
		expect(sentForm().map(([k]) => k)).toEqual(['file', 'id', 'tree_row']);
	});

	it('falls back to the status text when the error body is not JSON', async () => {
		h.authFetch.mockResolvedValue(new Response('oops', { status: 502, statusText: 'Bad Gateway' }));
		await expect(drive.uploadChunk('u', 'k', 1, new Blob(['x']))).rejects.toThrow('Bad Gateway');
	});

	// The server streams the multipart body and rejects a chunk that arrives before its
	// uploadId, s3Key and partNumber, so the order of the fields matters.
	it('sends a chunk after the fields that identify it', async () => {
		h.authFetch.mockResolvedValue(new Response(JSON.stringify({ etag: 'e', partNumber: 3 })));
		const blob = new Blob(['12345']);
		expect(await drive.uploadChunk('u1', 'k1', 3, blob)).toEqual({ etag: 'e', partNumber: 3 });

		const form = sentForm();
		expect(form.map(([k]) => k)).toEqual(['uploadId', 's3Key', 'partNumber', 'chunkSize', 'chunk']);
		expect(form.slice(0, 4).map(([, v]) => v)).toEqual(['u1', 'k1', '3', '5']);
	});

	it('starts and finalizes a chunked upload with JSON bodies', async () => {
		const init = { fileName: 'v.mp4', contentType: 'video/mp4', totalSize: 9 };
		await drive.initChunkedUpload(init);
		expect(h.post).toHaveBeenCalledWith('/drive/files/init-chunked', init);
		const fin = {
			uploadId: 'u',
			fileId: 'f',
			s3Key: 'k',
			fileName: 'v.mp4',
			fileType: 'video/mp4',
			totalSize: 9,
			parts: [],
			id: 'n',
			tree_row: ROW
		};
		await drive.finalizeChunkedUpload(fin);
		expect(h.post).toHaveBeenCalledWith('/drive/files/finalize-chunked', fin);
	});
});

describe('trash, favorites, labels, shares', () => {
	it('calls the trash routes', async () => {
		await drive.listTrash();
		await drive.restoreTrashItem('t');
		await drive.restoreTrashItem('r', ROW);
		await drive.purgeTrashItem('t');
		await drive.emptyTrash();
		await drive.restoreVaultFile('v');
		await drive.purgeVaultFile('v');
		await drive.listVaultTrash();
		expect(h.get).toHaveBeenCalledWith('/drive/trash');
		expect(h.post).toHaveBeenCalledWith('/drive/trash/t/restore', undefined);
		expect(h.post).toHaveBeenCalledWith('/drive/trash/r/restore', { tree_row: ROW });
		expect(h.del).toHaveBeenCalledWith('/drive/trash/t');
		expect(h.del).toHaveBeenCalledWith('/drive/trash');
		expect(h.post).toHaveBeenCalledWith('/drive/vault/files/v/restore');
		expect(h.del).toHaveBeenCalledWith('/drive/vault/files/v/purge');
		expect(h.get).toHaveBeenCalledWith('/drive/vault/trash');
	});

	it('removes a favorite with a DELETE that carries a body', async () => {
		await drive.addFavorite('regular', 'f');
		await drive.removeFavorite('regular', 'f');
		await drive.listFavorites();
		expect(h.post).toHaveBeenCalledWith('/drive/favorites', {
			file_type: 'regular',
			file_ref: 'f'
		});
		expect(h.request).toHaveBeenCalledWith('/drive/favorites', {
			method: 'DELETE',
			body: JSON.stringify({ file_type: 'regular', file_ref: 'f' })
		});
	});

	it('labels files by kind, defaulting to regular', async () => {
		await drive.addLabelToFile('f', 'l');
		await drive.removeLabelFromFile('f', 'l', 'vault');
		await drive.listLabels();
		await drive.createLabel('Tax', '#f00');
		await drive.deleteLabel('l');
		expect(h.post).toHaveBeenCalledWith('/drive/files/f/labels', {
			label_id: 'l',
			file_type: 'regular'
		});
		expect(h.del).toHaveBeenCalledWith('/drive/files/f/labels/l?file_type=vault');
		expect(h.post).toHaveBeenCalledWith('/drive/labels', { name: 'Tax', color: '#f00' });
		expect(h.del).toHaveBeenCalledWith('/drive/labels/l');
	});

	it('shares with a member, view only, and takes them off with a rotation', async () => {
		await drive.shareNode('a/b', { shared_with: 'u', key_version: 2, wrapped_key: 'w' });
		expect(h.post).toHaveBeenCalledWith('/drive/files/a%2Fb/share', {
			permission: 'view',
			shared_with: 'u',
			key_version: 2,
			wrapped_key: 'w'
		});
		const rotation = { nodes: [], children: [] };
		await drive.unshareNode('f', 'u', rotation);
		expect(h.post).toHaveBeenCalledWith('/drive/files/f/unshare', { user_id: 'u', rotation });
		await drive.listNodeMembers('f');
		await drive.getSubtree('f');
		await drive.getSuccessors('f');
		await drive.listSharedWithMe();
		await drive.listRecent();
		await drive.getQuota();
		for (const path of [
			'/drive/files/f/members',
			'/drive/files/f/subtree',
			'/drive/files/f/successors',
			'/drive/shared-with-me',
			'/drive/recent',
			'/drive/quota'
		]) {
			expect(h.get).toHaveBeenCalledWith(path);
		}
	});

	it('changes what a member may do with a shared node', async () => {
		await drive.setMemberPermission('a/b', 'u/1', 'edit');
		expect(h.patch).toHaveBeenCalledWith('/drive/files/a%2Fb/members/u%2F1', {
			permission: 'edit'
		});
	});

	it('makes, lists, revokes and unlocks links', async () => {
		const body = { id: 'l', key_version: 1 } as never;
		await drive.createLink('a/b', body);
		expect(h.post).toHaveBeenCalledWith('/drive/files/a%2Fb/links', body);
		await drive.listLinks('f');
		expect(h.get).toHaveBeenCalledWith('/drive/files/f/links');
		await drive.revokeLink('l/1');
		expect(h.post).toHaveBeenCalledWith('/drive/links/l%2F1/revoke', {});
		const rotation = { nodes: [], children: [] };
		await drive.revokeLink('l', rotation);
		expect(h.post).toHaveBeenCalledWith('/drive/links/l/revoke', { rotation });
		await drive.unlockLink('l');
		expect(h.post).toHaveBeenCalledWith('/drive/links/l/unlock');
	});

	it('reads shared nodes through the member routes', async () => {
		await drive.getSharedNode('a/b');
		await drive.listSharedChildren('f');
		await drive.getSharedKeyPath('f');
		await drive.getSharedSuccessors('f');
		for (const path of [
			'/drive/shared/a%2Fb',
			'/drive/shared/f/children',
			'/drive/shared/f/key-path',
			'/drive/shared/f/successors'
		]) {
			expect(h.get).toHaveBeenCalledWith(path);
		}
		expect(drive.sharedDownloadUrl('a/b')).toBe('/api/drive/shared/a%2Fb/download');
	});

	it('sends a rotation with moves and restores when there is one', async () => {
		const rotation = { nodes: [], children: [] };
		await drive.moveFile('f', 'p', ROW, rotation);
		expect(h.post).toHaveBeenCalledWith('/drive/files/f/move', {
			parentId: 'p',
			tree_row: ROW,
			rotation
		});
		await drive.moveFolder('d', null, ROW, rotation);
		expect(h.post).toHaveBeenCalledWith('/drive/folders/d/move', {
			parentId: null,
			tree_row: ROW,
			rotation
		});
		await drive.restoreTrashItem('t', undefined, rotation);
		expect(h.post).toHaveBeenCalledWith('/drive/trash/t/restore', {
			tree_row: undefined,
			rotation
		});
	});
});

describe('shownSize', () => {
	it("adds a document's images to its content size, and is the plain size for any other file", () => {
		expect(drive.shownSize({ size_bytes: 660, images_bytes: 48_000 })).toBe(48_660);
		expect(drive.shownSize({ size_bytes: 1024 })).toBe(1024);
		expect(drive.shownSize({})).toBe(0);
	});
});

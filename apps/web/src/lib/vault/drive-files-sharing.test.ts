import { beforeEach, describe, expect, it, vi } from 'vitest';

// The flows around sharing in drive-files: when an operation needs a rotation (the server says so
// with 409 rotation_required), what is rotated and from where, rebuilding a rotation that went
// stale, getting a subtree ready before it is shared, and reading what someone shared. The key
// tree itself is a stand-in here; drive-sharing.test.ts covers the crypto.
const h = vi.hoisted(() => {
	class APIError extends Error {
		constructor(
			public status: number,
			message: string
		) {
			super(message);
		}
	}
	return {
		APIError,
		me: 'me',
		applied: vi.fn(),
		built: [] as Array<{ nodes: unknown; at: unknown; revoked?: string }>,
		fetched: [] as string[],
		blob: new Uint8Array([1, 2, 3])
	};
});
const conflict = (code: string) => new h.APIError(409, code);

vi.mock('$lib/api/client.js', () => ({
	APIError: h.APIError,
	authFetch: vi.fn(async (url: string) => {
		h.fetched.push(url);
		return new Response(h.blob.slice(), { headers: { 'X-Key-Version': '1' } });
	})
}));
vi.mock('./drive-crypto.js', () => ({
	decryptNodeContent: vi.fn(async (data: ArrayBuffer) => new Uint8Array(data)),
	decryptFileContent: vi.fn(),
	encryptNodeChunked: vi.fn(),
	encryptNodeContent: vi.fn()
}));
vi.mock('./drive-keys.js', () => ({
	buildRotation: vi.fn(async (nodes: unknown, at: unknown, revoked?: string) => {
		h.built.push({ nodes, at, revoked });
		return { rotation: { nodes: [], children: [], n: h.built.length }, applied: h.applied };
	}),
	ensureFolderKeys: vi.fn(async () => {}),
	folderPlacement: vi.fn(async (id: string | null) => (id ? { id, key_version: 3 } : null)),
	generateNodeKey: vi.fn(),
	isKeyConflict: (err: unknown, code: string) =>
		err instanceof h.APIError && err.status === 409 && err.message === code,
	memberRowFor: vi.fn(async (node: { key_version: number }) => `row-v${node.key_version}`),
	movedTo: vi.fn(),
	myUserId: vi.fn(async () => h.me),
	newNodeKey: vi.fn(),
	nodeKey: vi.fn(async () => ({})),
	rememberRows: vi.fn(),
	seenKeyed: vi.fn(async () => false),
	treeRowFor: vi.fn(async (_node: unknown, at: unknown) => ({
		holder_type: at ? 'parent' : 'root',
		wrapped_key: 'w'
	}))
}));
vi.mock('./docs-history.js', () => ({ prepareDocForSharing: vi.fn(async () => {}) }));
vi.mock('$lib/api/drive.js', () => ({
	downloadFileUrl: (id: string) => `/own/${id}`,
	sharedDownloadUrl: (id: string) => `/shared/${id}`,
	getFile: vi.fn(),
	getSharedNode: vi.fn(),
	getSubtree: vi.fn(async (id: string) => ({ nodes: [{ id }] })),
	moveFile: vi.fn(),
	moveFolder: vi.fn(),
	restoreTrashItem: vi.fn(),
	shareNode: vi.fn(),
	unshareNode: vi.fn(),
	revokeLink: vi.fn()
}));

import * as driveApi from '$lib/api/drive.js';
import * as keys from './drive-keys.js';
import { prepareDocForSharing } from './docs-history.js';
import {
	loadDriveRow,
	moveDriveNode,
	readDriveFile,
	restoreDocumentNode,
	restoreDriveNode,
	revokeDriveLink,
	shareDriveNode,
	unshareDriveNode
} from './drive-files.js';

const api = vi.mocked(driveApi);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const node = (extra: Record<string, unknown> = {}): any => ({
	id: 'n',
	name: 'n',
	is_folder: true,
	key_version: 1,
	owner_id: 'me',
	...extra
});

beforeEach(() => {
	vi.clearAllMocks();
	h.built.length = 0;
	h.fetched.length = 0;
	h.me = 'me';
	api.getSubtree.mockImplementation(async (id: string) => ({ nodes: [{ id }] as never }));
});

describe('moving out of a shared folder', () => {
	// Someone else's item, in a folder shared with the caller to edit: no rotation is attempted
	// (only its owner can build one); a refusal comes back as it is.
	it('moves someone else’s item without a rotation', async () => {
		api.moveFile.mockResolvedValueOnce({ status: 'moved' });
		await moveDriveNode(node({ is_folder: false, owner_id: 'owner' }), 'dest');
		expect(api.moveFile).toHaveBeenCalledWith(
			'n',
			'dest',
			expect.objectContaining({ holder_type: 'parent' })
		);
		expect(keys.movedTo).toHaveBeenCalled();
		api.moveFile.mockRejectedValueOnce(conflict('rotation_required'));
		await expect(
			moveDriveNode(node({ is_folder: false, owner_id: 'owner' }), 'dest')
		).rejects.toThrow('rotation_required');
		expect(keys.buildRotation).not.toHaveBeenCalled();
	});

	it('moves without a rotation when none is needed', async () => {
		api.moveFolder.mockResolvedValue({ status: 'moved' });
		await moveDriveNode(node(), 'dest');
		expect(api.moveFolder).toHaveBeenCalledTimes(1);
		expect(keys.movedTo).toHaveBeenCalled();
		expect(keys.buildRotation).not.toHaveBeenCalled();
	});

	it('rotates the subtree to where it goes when the server asks', async () => {
		api.moveFolder
			.mockRejectedValueOnce(conflict('rotation_required'))
			.mockResolvedValue({ status: 'moved' });
		await moveDriveNode(node(), 'dest');
		expect(h.built).toEqual([
			{ nodes: [{ id: 'n' }], at: { id: 'dest', key_version: 3 }, revoked: undefined }
		]);
		expect(api.moveFolder.mock.calls[1][3]).toMatchObject({ n: 1 });
		expect(h.applied).toHaveBeenCalledTimes(1);
		// The rotation carries the node's new row; the old-version row is not cached.
		expect(keys.movedTo).not.toHaveBeenCalled();
	});

	// The subtree changed while the rotation was built: build it again from a fresh read.
	it('passes any other refusal on', async () => {
		api.moveFolder.mockRejectedValue(new h.APIError(500, 'boom'));
		await expect(moveDriveNode(node(), 'dest')).rejects.toThrow('boom');
		expect(keys.buildRotation).not.toHaveBeenCalled();
	});

	it('rebuilds a stale rotation, and gives up after three tries', async () => {
		api.moveFile
			.mockRejectedValueOnce(conflict('rotation_required'))
			.mockRejectedValueOnce(conflict('rotation_incomplete'))
			.mockResolvedValue({ status: 'moved' });
		await moveDriveNode(node({ is_folder: false }), null);
		expect(h.built).toHaveLength(2);
		expect(h.applied).toHaveBeenCalledTimes(1);

		api.moveFile.mockReset();
		api.moveFile
			.mockRejectedValueOnce(conflict('rotation_required'))
			.mockRejectedValue(conflict('key_version_changed'));
		await expect(moveDriveNode(node({ is_folder: false }), null)).rejects.toThrow(
			'key_version_changed'
		);
		expect(api.moveFile).toHaveBeenCalledTimes(4);

		api.moveFile.mockReset();
		api.moveFile
			.mockRejectedValueOnce(conflict('rotation_required'))
			.mockRejectedValue(new h.APIError(500, 'boom'));
		await expect(moveDriveNode(node({ is_folder: false }), null)).rejects.toThrow('boom');
	});
});

describe('restoring out of a shared folder', () => {
	it('rotates to the root when the server asks first', async () => {
		api.restoreTrashItem
			.mockRejectedValueOnce(conflict('rotation_required'))
			.mockResolvedValue({ status: 'ok' });
		await restoreDriveNode('n');
		expect(h.built[0].at).toBeNull();
		expect(api.restoreTrashItem.mock.calls[1]).toEqual([
			'n',
			undefined,
			expect.objectContaining({ n: 1 })
		]);
	});

	it('rotates after a root row when the server asks for both', async () => {
		api.getFile.mockResolvedValue(node());
		api.restoreTrashItem
			.mockRejectedValueOnce(conflict('tree_row_required'))
			.mockRejectedValueOnce(conflict('rotation_required'))
			.mockResolvedValue({ status: 'ok' });
		await restoreDriveNode('n');
		expect(api.restoreTrashItem).toHaveBeenCalledTimes(3);
		expect(api.restoreTrashItem.mock.calls[1][1]).toMatchObject({ holder_type: 'root' });
		expect(api.restoreTrashItem.mock.calls[2][2]).toMatchObject({ n: 1 });

		api.restoreTrashItem.mockReset();
		api.restoreTrashItem
			.mockRejectedValueOnce(conflict('tree_row_required'))
			.mockRejectedValue(new h.APIError(500, 'boom'));
		await expect(restoreDriveNode('n')).rejects.toThrow('boom');
	});

	it('restores a document with a rotation, and passes the conflict on without a file', async () => {
		const restore = vi
			.fn()
			.mockRejectedValueOnce(conflict('rotation_required'))
			.mockResolvedValue({});
		await restoreDocumentNode('doc', async () => 'file', restore);
		expect(restore.mock.calls[1]).toEqual(['doc', undefined, expect.objectContaining({ n: 1 })]);
		expect(api.getSubtree).toHaveBeenCalledWith('file');

		const noFile = vi.fn().mockRejectedValue(conflict('rotation_required'));
		await expect(restoreDocumentNode('doc', async () => undefined, noFile)).rejects.toThrow(
			'rotation_required'
		);
	});
});

describe('sharing and unsharing', () => {
	it('gets the subtree ready, then shares with a row made for the member', async () => {
		api.getSubtree.mockResolvedValue({
			nodes: [
				{ id: 'n', is_folder: true, is_doc: false, key_version: 1 },
				{ id: 'doc', is_folder: false, is_doc: true, key_version: null },
				{ id: 'raced', is_folder: false, is_doc: false, key_version: null },
				{ id: 'keyed', is_folder: false, is_doc: false, key_version: 1 }
			] as never
		});
		api.getFile.mockImplementation(async (id: string) =>
			id === 'raced' ? node({ id, key_version: 1 }) : node({ id })
		);
		api.shareNode.mockResolvedValue({ id: 's' });

		await shareDriveNode('n', { id: 'bob', email: 'bob@example.com' });
		expect(keys.ensureFolderKeys).toHaveBeenCalled();
		await shareDriveNode('n', { id: 'bob', email: 'bob@example.com' }, 'edit');
		expect(api.shareNode.mock.calls.at(-1)![1]).toMatchObject({ permission: 'edit' });
		expect(prepareDocForSharing).toHaveBeenCalledWith('doc');
		expect(api.shareNode).toHaveBeenCalledWith('n', {
			shared_with: 'bob',
			key_version: 1,
			wrapped_key: 'row-v1',
			permission: 'view'
		});
	});

	it('makes the row again when the node rotated meanwhile', async () => {
		api.getFile.mockResolvedValueOnce(node()).mockResolvedValue(node({ key_version: 2 }));
		api.shareNode
			.mockRejectedValueOnce(conflict('key_version_changed'))
			.mockResolvedValue({ id: 's' });
		await shareDriveNode('n', { id: 'bob', email: 'bob@example.com' });
		expect(api.shareNode.mock.calls[1][1]).toMatchObject({ key_version: 2, wrapped_key: 'row-v2' });

		api.shareNode.mockReset();
		api.shareNode.mockRejectedValue(new h.APIError(409, 'already_shared'));
		await expect(shareDriveNode('n', { id: 'bob', email: 'bob@example.com' })).rejects.toThrow(
			'already_shared'
		);
	});

	it('refuses to share a legacy file it could not move to its own key, or a node without a key', async () => {
		api.getSubtree.mockResolvedValue({
			nodes: [{ id: 'old', is_folder: false, is_doc: false, key_version: null }] as never
		});
		// A legacy file read as itself, with no blob location to migrate: the migration can't run.
		api.getFile.mockResolvedValue(
			node({ id: 'old', name: 'old.pdf', is_folder: false, key_version: null })
		);
		vi.mocked(await import('./drive-crypto.js')).decryptFileContent.mockResolvedValue(
			new Uint8Array([1]) as never
		);
		await expect(shareDriveNode('old', { id: 'bob', email: 'b' })).rejects.toThrow(
			'Couldn\'t get "old.pdf" ready'
		);

		api.getSubtree.mockResolvedValue({
			nodes: [{ id: 'n', is_folder: true, is_doc: false, key_version: null }] as never
		});
		api.getFile.mockResolvedValue(node({ key_version: null }));
		await expect(shareDriveNode('n', { id: 'bob', email: 'b' })).rejects.toThrow('no key yet');
	});

	it('unshares a plain file without a rotation, and a folder with one from where it sits', async () => {
		api.unshareNode.mockResolvedValueOnce({ status: 'unshared' });
		await unshareDriveNode('f', 'bob');
		expect(keys.buildRotation).not.toHaveBeenCalled();

		api.unshareNode
			.mockRejectedValueOnce(conflict('rotation_required'))
			.mockResolvedValue({ status: 'unshared' });
		api.getFile.mockResolvedValue(
			node({ tree_key: { holder_type: 'parent', holder_id: 'p', holder_key_version: 4 } })
		);
		// (A parent row always carries its holder's version; a missing one reads as 0.)
		await unshareDriveNode('n', 'bob');
		expect(h.built[0]).toMatchObject({ at: { id: 'p', key_version: 4 }, revoked: 'bob' });
		expect(api.unshareNode.mock.calls[2]).toEqual(['n', 'bob', expect.objectContaining({ n: 1 })]);

		h.built.length = 0;
		api.unshareNode
			.mockRejectedValueOnce(conflict('rotation_required'))
			.mockResolvedValue({ status: 'unshared' });
		api.getFile.mockResolvedValue(
			node({ tree_key: { holder_type: 'root', holder_id: 'me', holder_key_version: 1 } })
		);
		await unshareDriveNode('n', 'bob');
		expect(h.built[0].at).toBeNull();

		h.built.length = 0;
		api.unshareNode
			.mockRejectedValueOnce(conflict('rotation_required'))
			.mockResolvedValue({ status: 'unshared' });
		api.getFile.mockResolvedValue(node({ tree_key: { holder_type: 'parent', holder_id: 'p' } }));
		await unshareDriveNode('n', 'bob');
		expect(h.built[0].at).toEqual({ id: 'p', key_version: 0 });
	});
});

describe('revoking a link', () => {
	it('revokes a file link outright, and a folder link with a rotation leaving the link out', async () => {
		api.revokeLink.mockResolvedValueOnce({ status: 'revoked' });
		await revokeDriveLink('f', 'link-1');
		expect(keys.buildRotation).not.toHaveBeenCalled();

		api.revokeLink
			.mockRejectedValueOnce(conflict('rotation_required'))
			.mockResolvedValue({ status: 'revoked' });
		api.getFile.mockResolvedValue(
			node({ tree_key: { holder_type: 'root', holder_id: 'me', holder_key_version: 1 } })
		);
		await revokeDriveLink('n', 'link-1');
		expect(h.built[0]).toMatchObject({ at: null, revoked: 'link-1' });
		expect(api.revokeLink.mock.calls.at(-1)).toEqual(['link-1', expect.objectContaining({ n: 1 })]);
	});
});

describe('reading what was shared', () => {
	it("reads someone else's file through the member routes", async () => {
		api.getSharedNode.mockResolvedValue(node({ owner_id: 'owner', key_version: 1 }));
		const blob = await readDriveFile({ id: 'n', key_version: 1, owner_id: 'owner' });
		expect(h.fetched).toEqual(['/shared/n']);
		expect(new Uint8Array(await blob.arrayBuffer())).toEqual(h.blob);

		// A stale row is refetched from the member routes too.
		await readDriveFile({ id: 'n', key_version: null, owner_id: 'owner' });
		expect(api.getSharedNode).toHaveBeenCalledWith('n');
		expect(api.getFile).not.toHaveBeenCalled();
	});

	it("explains a shared file still on its owner's old key", async () => {
		api.getSharedNode.mockResolvedValue(node({ owner_id: 'owner', key_version: null }));
		await expect(readDriveFile({ id: 'n', key_version: null, owner_id: 'owner' })).rejects.toThrow(
			"owner's old key"
		);
	});

	it("reads the caller's own file through the owner routes", async () => {
		await readDriveFile({ id: 'n', key_version: 1, owner_id: 'me' });
		expect(h.fetched).toEqual(['/own/n']);
	});

	it('loads a row from the owner routes, else the member routes', async () => {
		api.getFile.mockResolvedValueOnce(node({ id: 'mine' }));
		expect((await loadDriveRow('mine')).id).toBe('mine');

		api.getFile.mockRejectedValueOnce(new h.APIError(404, 'not found'));
		api.getSharedNode.mockResolvedValueOnce(node({ id: 'theirs', owner_id: 'owner' }));
		expect((await loadDriveRow('theirs')).owner_id).toBe('owner');
		expect(keys.rememberRows).toHaveBeenCalledTimes(2);

		api.getFile.mockRejectedValueOnce(new h.APIError(500, 'boom'));
		await expect(loadDriveRow('x')).rejects.toThrow('boom');
	});
});

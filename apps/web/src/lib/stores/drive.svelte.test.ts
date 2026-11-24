import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DriveItem } from '$lib/api/types.js';

vi.mock('$app/env', () => ({ browser: true }));

// Map-backed localStorage that survives vi.resetModules(), so a "refresh" can read it back.
const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
	writable: true,
	value: {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, v),
		removeItem: (k: string) => void storage.delete(k),
		clear: () => storage.clear()
	}
});

const h = vi.hoisted(() => {
	const fn = () => vi.fn();
	return {
		api: {
			createFolder: fn(),
			listRootFolders: fn(),
			listFolderChildren: fn(),
			renameFolder: fn(),
			moveFolder: fn(),
			trashFolder: fn(),
			uploadFile: fn(),
			initChunkedUpload: fn(),
			uploadChunk: fn(),
			finalizeChunkedUpload: fn(),
			getFile: fn(),
			downloadFileUrl: (id: string) => `/api/drive/files/${id}/download`,
			renameFile: fn(),
			moveFile: fn(),
			copyFile: fn(),
			trashFile: fn(),
			restoreVaultFile: fn(),
			purgeVaultFile: fn(),
			listFavorites: fn(),
			addFavorite: fn(),
			removeFavorite: fn(),
			listRecent: fn(),
			listLabels: fn(),
			createLabel: fn(),
			deleteLabel: fn(),
			listSharedWithMe: fn(),
			getQuota: fn(),
			listNodeMembers: fn(),
			listSharedChildren: fn(),
			listLinks: fn(),
			unlockLink: fn(),
			setMemberPermission: fn()
		},
		search: { search: vi.fn(), indexDocs: vi.fn(), removeDocs: vi.fn(), initDriveIndex: vi.fn() },
		// The key tree and the keyed file operations are tested in drive-keys and drive-files; here
		// they are stand-ins, so the tests see what the store asks of them.
		keys: { ensureFolderKeys: fn(), rememberRows: fn() },
		links: { createDriveLink: fn(), driveLinkUrl: fn() },
		files: {
			CHUNK_THRESHOLD: 4 * 1024 * 1024,
			createDriveFolder: fn(),
			uploadDriveFile: fn(),
			copyDriveFile: fn(),
			moveDriveNode: fn(),
			restoreDriveNode: fn(),
			readDriveFile: fn(),
			shareDriveNode: fn(),
			unshareDriveNode: fn(),
			revokeDriveLink: fn()
		}
	};
});

vi.mock('$lib/api/drive.js', () => h.api);
vi.mock('$lib/search/orchestrator.js', () => h.search);
vi.mock('$lib/vault/drive-keys.js', () => h.keys);
vi.mock('$lib/vault/drive-files.js', () => h.files);
vi.mock('$lib/vault/drive-links.js', () => h.links);

type Store = (typeof import('./drive.svelte.js'))['driveStore'];

async function freshStore(): Promise<Store> {
	vi.resetModules();
	return (await import('./drive.svelte.js')).driveStore;
}

function file(id: string, extra: Partial<DriveItem> = {}): DriveItem {
	return {
		id,
		name: `${id}.txt`,
		mime_type: 'text/plain',
		is_folder: false,
		size_bytes: 1,
		created_at: '',
		updated_at: '',
		is_vault: false,
		...extra
	};
}
const folder = (id: string, name = id) => file(id, { name, is_folder: true, mime_type: '' });

let driveStore: Store;

beforeEach(async () => {
	storage.clear();
	for (const v of Object.values(h.api)) if (vi.isMockFunction(v)) v.mockReset();
	for (const v of Object.values(h.search)) v.mockReset();
	for (const v of [...Object.values(h.keys), ...Object.values(h.files)])
		if (vi.isMockFunction(v)) v.mockReset();
	h.keys.ensureFolderKeys.mockResolvedValue(undefined);
	h.api.listRootFolders.mockResolvedValue([folder('f1', 'Projects'), file('a'), file('b')]);
	h.api.listFolderChildren.mockResolvedValue({ items: [file('c')], folder_encrypted: false });
	h.api.getQuota.mockResolvedValue({ drive_used_bytes: 10, vault_used_bytes: 2, quota_bytes: 100 });
	driveStore = await freshStore();
});

describe('navigation', () => {
	it('builds breadcrumbs going down, cuts them going back up, and clears them at the root', async () => {
		await driveStore.navigateToFolder('f1', 'Projects');
		await driveStore.navigateToFolder('f2', '2026');
		await driveStore.navigateToFolder('f3', 'Q3');
		expect(driveStore.breadcrumbs.map((b) => b.name)).toEqual(['Projects', '2026', 'Q3']);
		expect(h.api.listFolderChildren).toHaveBeenLastCalledWith('f3');
		expect(driveStore.items.map((i) => i.id)).toEqual(['c']);

		await driveStore.navigateToFolder('f1');
		expect(driveStore.breadcrumbs.map((b) => b.id)).toEqual(['f1']);
		expect(driveStore.currentFolderId).toBe('f1');

		await driveStore.navigateToFolder(null);
		expect(driveStore.breadcrumbs).toEqual([]);
		expect(h.api.listRootFolders).toHaveBeenCalled();
		expect(driveStore.items.map((i) => i.id)).toEqual(['f1', 'a', 'b']);
	});

	it('clears selection and focus when changing folder', async () => {
		await driveStore.loadFolder();
		driveStore.selectAll();
		driveStore.focusFile('a');
		await driveStore.navigateToFolder('f1', 'Projects');
		expect(driveStore.selectedIds.size).toBe(0);
		expect(driveStore.focusedFileId).toBeNull();
	});

	// Folders without a key are keyed before the first listing, and the listed rows are kept so
	// their keys unwrap without another request.
	it('keys pending folders and remembers the tree rows of what it lists', async () => {
		await driveStore.loadFolder();
		expect(h.keys.ensureFolderKeys).toHaveBeenCalled();
		expect(h.keys.rememberRows).toHaveBeenCalledWith(driveStore.items);
	});

	it('still lists the folder when keying fails', async () => {
		h.keys.ensureFolderKeys.mockRejectedValue(new Error('kms down'));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await driveStore.loadFolder();
		warn.mockRestore();
		expect(driveStore.items.map((i) => i.id)).toEqual(['f1', 'a', 'b']);
	});

	it('shows an empty folder when listing fails', async () => {
		h.api.listRootFolders.mockRejectedValue(new Error('500'));
		await driveStore.loadFolder();
		expect(driveStore.items).toEqual([]);
		expect(driveStore.loading).toBe(false);
	});

	// The list is replaced by a loader while `loading` is set, which closes an open dialog or
	// menu of a row. A change event from the server must not do that.
	it('a change event refreshes the list without the loader', async () => {
		await driveStore.loadFolder();
		let release!: (rows: unknown[]) => void;
		h.api.listRootFolders.mockReturnValue(new Promise((resolve) => (release = resolve)));

		driveStore.handleWsDelta();
		await vi.waitFor(() => expect(h.api.listRootFolders).toHaveBeenCalledTimes(2));
		expect(driveStore.loading).toBe(false);
		expect(driveStore.items.map((i) => i.id)).toEqual(['f1', 'a', 'b']);

		release([{ id: 'new', name: 'New', is_folder: false }]);
		await vi.waitFor(() => expect(driveStore.items.map((i) => i.id)).toEqual(['new']));
		expect(driveStore.loading).toBe(false);
	});

	it('a change event keeps the list when the refresh fails', async () => {
		await driveStore.loadFolder();
		h.api.listRootFolders.mockRejectedValue(new Error('500'));

		driveStore.handleWsDelta();
		await vi.waitFor(() => expect(h.api.listRootFolders).toHaveBeenCalledTimes(2));
		await Promise.resolve();
		expect(driveStore.items.map((i) => i.id)).toEqual(['f1', 'a', 'b']);
		expect(driveStore.loading).toBe(false);
	});

	// Breadcrumbs can't be rebuilt from a folder id, so a refresh lands at the root rather than
	// in a folder whose path the user can't see.
	it('restores view, nav and sort after a refresh, but starts at the root', async () => {
		driveStore.setViewMode('grid');
		driveStore.setActiveNav('favorites');
		driveStore.setSort('size');
		await driveStore.navigateToFolder('f1', 'Projects');

		const reloaded = await freshStore();
		expect(reloaded.viewMode).toBe('grid');
		expect(reloaded.activeNav).toBe('favorites');
		expect(reloaded.sortField).toBe('size');
		expect(reloaded.sortDir).toBe('desc');
		expect(reloaded.currentFolderId).toBeNull();
	});

	it.each([
		['regular', 'my-drive'],
		['vault', 'my-drive'],
		['recent', 'recent'],
		['bogus', 'my-drive']
	])('maps a stored nav of %s to %s', async (stored, expected) => {
		storage.set('faral:drive:activeNav', stored);
		expect((await freshStore()).activeNav).toBe(expected);
	});
});

describe('sorting and selection', () => {
	it('sorts names ascending and other fields newest/largest first, toggling on repeat', () => {
		expect([driveStore.sortField, driveStore.sortDir]).toEqual(['name', 'asc']);
		driveStore.setSort('name');
		expect(driveStore.sortDir).toBe('desc');
		driveStore.setSort('modified');
		expect([driveStore.sortField, driveStore.sortDir]).toEqual(['modified', 'desc']);
		driveStore.setSort('modified');
		expect(driveStore.sortDir).toBe('asc');
		driveStore.setSort('name');
		expect(driveStore.sortDir).toBe('asc');
	});

	it('selects one, toggles several, selects all and clears', async () => {
		await driveStore.loadFolder();
		driveStore.selectFile('a');
		expect(driveStore.selectedFileId).toBe('a');

		driveStore.toggleSelect('b');
		expect([...driveStore.selectedIds]).toEqual(['a', 'b']);
		expect(driveStore.selectedFileId).toBeNull();
		driveStore.toggleSelect('a');
		expect([...driveStore.selectedIds]).toEqual(['b']);

		driveStore.selectAll();
		expect(driveStore.selectedIds.size).toBe(3);
		driveStore.clearSelection();
		expect(driveStore.selectedIds.size).toBe(0);
		driveStore.selectFile(null);
		expect(driveStore.selectedFileId).toBeNull();
	});

	it('trashes files and folders with the right call and reports the ones that failed', async () => {
		await driveStore.loadFolder();
		driveStore.selectAll();
		h.api.trashFolder.mockResolvedValue({ status: 'ok' });
		h.api.trashFile.mockImplementation(async (id: string) => {
			if (id === 'b') throw new Error('locked');
			return { status: 'ok' };
		});

		await expect(driveStore.trashSelected()).rejects.toThrow('Failed to trash: b.txt');
		expect(h.api.trashFolder).toHaveBeenCalledWith('f1');
		expect(h.api.trashFile.mock.calls.map((c) => c[0])).toEqual(['a', 'b']);
		expect(driveStore.selectedIds.size).toBe(0);
	});

	it('does nothing when trashing an empty selection', async () => {
		await driveStore.trashSelected();
		expect(h.api.trashFile).not.toHaveBeenCalled();
	});
});

describe('folders', () => {
	it('creates a folder in the current folder and shows it straight away', async () => {
		await driveStore.navigateToFolder('f1', 'Projects');
		driveStore.startNewFolder();
		expect(driveStore.newFolderPending).toBe(true);
		h.files.createDriveFolder.mockResolvedValue(folder('new', 'Plans'));

		await driveStore.commitNewFolder('  Plans  ');
		expect(h.files.createDriveFolder).toHaveBeenCalledWith('Plans', 'f1');
		expect(driveStore.items.map((i) => i.id)).toEqual(['c', 'new']);
		expect(driveStore.newFolderPending).toBe(false);
	});

	it('cancels a new folder with a blank name', async () => {
		driveStore.startNewFolder();
		await driveStore.commitNewFolder('   ');
		expect(h.files.createDriveFolder).not.toHaveBeenCalled();
		expect(driveStore.newFolderPending).toBe(false);
		driveStore.startNewFolder();
		driveStore.cancelNewFolder();
		expect(driveStore.newFolderPending).toBe(false);
	});

	it('starting a new folder from another view goes back to the root of My Drive', async () => {
		driveStore.setActiveNav('recent');
		driveStore.startNewFolder();
		expect(driveStore.activeNav).toBe('my-drive');
		expect(driveStore.currentFolderId).toBeNull();
		expect(storage.get('faral:drive:activeNav')).toBe('my-drive');
	});

	it.each([
		[true, 'renameFolder', 'trashFolder'],
		[false, 'renameFile', 'trashFile']
	] as const)('routes rename and trash to the %s-folder API', async (isFolder, rename, trash) => {
		await driveStore.renameItem('x', 'New name', isFolder);
		await driveStore.trashItem('x', isFolder);
		expect(h.api[rename]).toHaveBeenCalledWith('x', 'New name');
		expect(h.api[trash]).toHaveBeenCalledWith('x');
		// Only files are in the search index.
		expect(h.search.removeDocs).toHaveBeenCalledTimes(isFolder ? 0 : 1);
	});

	// A move carries the node's key re-wrapped for its new parent, so it needs the node's row: from
	// the listing when it's there, else from the server.
	it('moves a listed item with its row, and looks up one that is not listed', async () => {
		await driveStore.loadFolder();
		await driveStore.moveItem('a', 'f1', false);
		expect(h.files.moveDriveNode).toHaveBeenLastCalledWith(file('a'), 'f1');
		expect(h.api.getFile).not.toHaveBeenCalled();

		h.api.getFile.mockResolvedValue(folder('elsewhere'));
		await driveStore.moveItem('elsewhere', null, true);
		expect(h.api.getFile).toHaveBeenCalledWith('elsewhere');
		expect(h.keys.rememberRows).toHaveBeenCalledWith([folder('elsewhere')]);
		expect(h.files.moveDriveNode).toHaveBeenLastCalledWith(folder('elsewhere'), null);
	});

	// Copying re-encrypts under a new key on the client; the server no longer copies blobs.
	it('copies a file into the current folder', async () => {
		h.api.listFolderChildren.mockResolvedValue({ items: [file('c')], folder_encrypted: false });
		await driveStore.navigateToFolder('f1', 'Projects');
		await driveStore.copyFile('c');
		expect(h.files.copyDriveFile).toHaveBeenCalledWith(file('c'), 'f1');
	});

	it('restores through the key tree helper', async () => {
		await driveStore.restoreItem('t');
		expect(h.files.restoreDriveNode).toHaveBeenCalledWith('t');
	});
});

describe('uploads', () => {
	it('uploads into the current folder and indexes the name', async () => {
		await driveStore.navigateToFolder('f1', 'Projects');
		h.files.uploadDriveFile.mockResolvedValue({ id: 'up', name: 'n.txt', size: 5 });
		const f = new File(['hello'], 'n.txt', { type: 'text/plain' });

		await driveStore.uploadFile(f);

		expect(h.files.uploadDriveFile).toHaveBeenCalledWith(f, 'f1', undefined);
		expect(h.search.indexDocs).toHaveBeenCalledWith('drive', [
			{ id: 'up', name: 'n.txt', content: '' }
		]);
		expect(driveStore.driveUsedBytes).toBe(10);
	});

	it('uploading from another view goes to the root of My Drive', async () => {
		await driveStore.navigateToFolder('f1', 'Projects');
		driveStore.setActiveNav('recent');
		h.files.uploadDriveFile.mockResolvedValue({ id: 'up' });
		await driveStore.uploadFile(new File(['x'], 'x.txt'));
		expect(h.files.uploadDriveFile.mock.calls[0][1]).toBeNull();
		expect(driveStore.activeNav).toBe('my-drive');
		expect(driveStore.breadcrumbs).toEqual([]);
	});

	it('shows progress for a large file while it uploads, and clears it after', async () => {
		const big = new File([new Uint8Array(4 * 1024 * 1024 * 2 + 10)], 'video.mp4', {
			type: 'video/mp4'
		});
		h.files.uploadDriveFile.mockImplementation(
			async (_f: File, _p: string | null, progress: (d: number, t: number) => void) => {
				progress(4 * 1024 * 1024, big.size);
				expect(driveStore.uploadProgress.get('video.mp4')).toEqual({
					completedBytes: 4 * 1024 * 1024,
					totalBytes: big.size
				});
				return { id: 'v' };
			}
		);

		await driveStore.uploadFile(big);
		expect(driveStore.uploadProgress.has('video.mp4')).toBe(false);
	});

	it('clears the progress bar when the upload fails', async () => {
		const big = new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'big.bin');
		h.files.uploadDriveFile.mockImplementation(
			async (_f: File, _p: string | null, progress: (d: number, t: number) => void) => {
				progress(0, big.size);
				throw new Error('network');
			}
		);

		await expect(driveStore.uploadFile(big)).rejects.toThrow('network');
		expect(driveStore.uploadProgress.size).toBe(0);
		expect(h.search.indexDocs).not.toHaveBeenCalled();
	});
});

describe('downloads', () => {
	// The details pane used to save the raw download, which is ciphertext.
	it('returns the decrypted file with its type, migrating only on an explicit open', async () => {
		await driveStore.loadFolder();
		h.files.readDriveFile.mockResolvedValue(new Blob(['ABC']));

		const blob = await driveStore.fetchDecryptedFile('a', 'text/plain');
		expect(h.files.readDriveFile).toHaveBeenLastCalledWith(file('a'), {});
		expect(blob.type).toBe('text/plain');
		expect(await blob.text()).toBe('ABC');

		await driveStore.fetchDecryptedFile('a', 'text/plain', { migrate: true });
		expect(h.files.readDriveFile).toHaveBeenLastCalledWith(file('a'), { migrate: true });
	});

	it('fails rather than handing over data that does not decrypt', async () => {
		await driveStore.loadFolder();
		h.files.readDriveFile.mockRejectedValue(new Error('OperationError'));
		await expect(driveStore.fetchDecryptedFile('a')).rejects.toThrow('OperationError');
	});
});

describe('favorites, labels, recent, shared, quota', () => {
	it('adds a favorite that is not there and removes one that is', async () => {
		h.api.listFavorites.mockResolvedValue([{ file_type: 'regular', file_ref: 'a' }]);
		await driveStore.loadFavorites();

		await driveStore.toggleFavorite('regular', 'a');
		expect(h.api.removeFavorite).toHaveBeenCalledWith('regular', 'a');
		await driveStore.toggleFavorite('regular', 'b');
		expect(h.api.addFavorite).toHaveBeenCalledWith('regular', 'b');
		// Same ref, other kind: a different favorite.
		await driveStore.toggleFavorite('vault', 'a');
		expect(h.api.addFavorite).toHaveBeenCalledWith('vault', 'a');
	});

	it('falls back to empty lists and zero quota when loading fails', async () => {
		for (const f of [
			'listFavorites',
			'listLabels',
			'listRecent',
			'listSharedWithMe',
			'getQuota'
		] as const) {
			h.api[f].mockRejectedValue(new Error('500'));
		}
		await Promise.all([
			driveStore.loadFavorites(),
			driveStore.loadLabels(),
			driveStore.loadRecent(),
			driveStore.loadSharedWithMe(),
			driveStore.loadQuota()
		]);
		expect(driveStore.favorites).toEqual([]);
		expect(driveStore.labels).toEqual([]);
		expect(driveStore.recentActivity).toEqual([]);
		expect(driveStore.sharedWithMe).toEqual([]);
		expect([driveStore.driveUsedBytes, driveStore.vaultUsedBytes, driveStore.quotaBytes]).toEqual([
			0, 0, 0
		]);
	});

	it('loads quota, recent and shared lists', async () => {
		h.api.listRecent.mockResolvedValue([{ file_ref: 'a' }]);
		h.api.listSharedWithMe.mockResolvedValue([{ id: 's1', member_key: { node_id: 's1' } }]);
		await Promise.all([
			driveStore.loadQuota(),
			driveStore.loadRecent(),
			driveStore.loadSharedWithMe()
		]);
		expect([driveStore.driveUsedBytes, driveStore.vaultUsedBytes, driveStore.quotaBytes]).toEqual([
			10, 2, 100
		]);
		expect(driveStore.recentActivity).toHaveLength(1);
		expect(driveStore.sharedWithMe).toHaveLength(1);
		// The caller's own copy of the key is remembered as the shared node's row.
		expect(h.keys.rememberRows).toHaveBeenCalledWith([{ id: 's1', tree_key: { node_id: 's1' } }]);
	});

	// In a folder shared to edit, the caller adds, renames, moves and trashes; to view, nothing.
	it('edits inside a folder shared to edit, and refuses in one shared to view', async () => {
		h.api.listSharedWithMe.mockResolvedValue([]);
		h.api.listSharedChildren.mockResolvedValue({ items: [file('c1')], permission: 'edit' });
		await driveStore.openSharedPath([
			{ id: 'team', name: 'Team' },
			{ id: 'sub', name: 'Sub' }
		]);
		expect(driveStore.sharedPermission).toBe('edit');
		expect(driveStore.editableSharedFolder()).toBe('sub');

		const reloads = () => h.api.listSharedChildren.mock.calls.length;
		let before = reloads();
		await driveStore.createSharedFolder('New');
		expect(h.files.createDriveFolder).toHaveBeenLastCalledWith('New', 'sub');
		const upload = new File(['x'], 'x.txt');
		await driveStore.uploadToShared(upload);
		expect(h.files.uploadDriveFile).toHaveBeenLastCalledWith(upload, 'sub');
		const item = file('c1');
		await driveStore.renameSharedItem(item, 'Renamed');
		expect(h.api.renameFile).toHaveBeenLastCalledWith('c1', 'Renamed');
		await driveStore.renameSharedItem({ ...item, is_folder: true }, 'Folder');
		expect(h.api.renameFolder).toHaveBeenLastCalledWith('c1', 'Folder');
		await driveStore.moveSharedItem(item, 'team');
		expect(h.files.moveDriveNode).toHaveBeenLastCalledWith(item, 'team');
		await driveStore.trashSharedItem(item);
		expect(h.api.trashFile).toHaveBeenLastCalledWith('c1');
		await driveStore.trashSharedItem({ ...item, is_folder: true });
		expect(h.api.trashFolder).toHaveBeenLastCalledWith('c1');
		expect(reloads() - before).toBe(7);

		await driveStore.setMemberPermission('n', 'u-bob', 'edit');
		expect(h.api.setMemberPermission).toHaveBeenCalledWith('n', 'u-bob', 'edit');

		h.api.listSharedChildren.mockResolvedValue({ items: [] });
		await driveStore.loadSharedFolder();
		expect(driveStore.sharedPermission).toBe('view');
		expect(() => driveStore.editableSharedFolder()).toThrow('to view');
		await expect(driveStore.createSharedFolder('x')).rejects.toThrow('to view');
		await expect(driveStore.trashSharedItem(item)).rejects.toThrow('to view');
		before = reloads();
		await driveStore.openSharedPath([]);
		expect(() => driveStore.editableSharedFolder()).toThrow();
		expect(reloads()).toBe(before);
	});

	// Browsing into what was shared survives a refresh, and a path that stopped resolving resets.
	it('browses shared folders and comes back to the same one after a refresh', async () => {
		h.api.listSharedWithMe.mockResolvedValue([]);
		h.api.listSharedChildren.mockResolvedValue({ items: [file('c1')] });
		await driveStore.openSharedPath([
			{ id: 'f1', name: 'Team' },
			{ id: 'f2', name: 'Q3' }
		]);
		expect(h.api.listSharedChildren).toHaveBeenLastCalledWith('f2');
		expect(driveStore.sharedItems.map((i) => i.id)).toEqual(['c1']);
		expect(driveStore.sharedLoading).toBe(false);

		const after = await freshStore();
		expect(after.sharedPath.map((c) => c.id)).toEqual(['f1', 'f2']);
		await after.loadSharedWithMe();
		expect(after.sharedItems.map((i) => i.id)).toEqual(['c1']);

		h.api.listSharedChildren.mockRejectedValue(new Error('404'));
		await after.loadSharedFolder();
		expect(after.sharedPath).toEqual([]);
		expect(after.sharedItems).toEqual([]);
		expect(storage.has('faral:drive:sharedPath')).toBe(false);

		await after.openSharedPath([]);
		await after.loadSharedFolder();
		expect(after.sharedItems).toEqual([]);
	});

	it('ignores a stored shared path that is not a path', async () => {
		storage.set('faral:drive:sharedPath', '{not json');
		expect((await freshStore()).sharedPath).toEqual([]);
		storage.set('faral:drive:sharedPath', JSON.stringify([{ id: 'f1', name: 'ok' }, { id: 3 }]));
		expect((await freshStore()).sharedPath).toEqual([{ id: 'f1', name: 'ok' }]);
	});

	it('reads a shared file through the keyed read', async () => {
		h.files.readDriveFile.mockResolvedValue(new Blob(['x']));
		const item = file('s1', { owner_id: 'other' });
		await driveStore.fetchSharedFile(item);
		expect(h.files.readDriveFile).toHaveBeenCalledWith(item);
	});

	it('creates and deletes labels, reloading the list each time', async () => {
		h.api.listLabels.mockResolvedValue([{ id: 'l1', name: 'Tax' }]);
		await driveStore.createLabel('Tax', '#f00');
		expect(h.api.createLabel).toHaveBeenCalledWith('Tax', '#f00');
		expect(driveStore.labels.map((l) => l.id)).toEqual(['l1']);
		h.api.listLabels.mockResolvedValue([]);
		await driveStore.deleteLabel('l1');
		expect(h.api.deleteLabel).toHaveBeenCalledWith('l1');
		expect(driveStore.labels).toEqual([]);
	});

	it('passes shares and vault actions through', async () => {
		const bob = { id: 'u-bob', email: 'bob@example.com' };
		await driveStore.shareItem('a', bob);
		expect(h.files.shareDriveNode).toHaveBeenCalledWith('a', bob, 'view');
		await driveStore.unshareItem('a', 'u-bob');
		expect(h.files.unshareDriveNode).toHaveBeenCalledWith('a', 'u-bob');
		h.api.listNodeMembers.mockResolvedValue({ members: [{ user_id: 'u-bob' }] });
		expect(await driveStore.listMembers('a')).toEqual([{ user_id: 'u-bob' }]);

		// Links
		h.api.listLinks.mockResolvedValue({ links: [{ id: 'l1' }] });
		expect(await driveStore.listLinks('a')).toEqual([{ id: 'l1' }]);
		const opts = { expiresAt: new Date(), passphrase: true };
		h.links.createDriveLink.mockResolvedValue({ url: 'u' });
		expect(await driveStore.createLink('a', opts)).toEqual({ url: 'u' });
		expect(h.links.createDriveLink).toHaveBeenCalledWith('a', opts);
		h.links.driveLinkUrl.mockResolvedValue('https://x/s/l1#s');
		expect(await driveStore.linkUrl('a', { id: 'l1' } as never)).toBe('https://x/s/l1#s');
		await driveStore.revokeLink('a', 'l1');
		expect(h.files.revokeDriveLink).toHaveBeenCalledWith('a', 'l1');
		await driveStore.unlockLink('l1');
		expect(h.api.unlockLink).toHaveBeenCalledWith('l1');
		await driveStore.restoreVaultFile('v1');
		expect(h.api.restoreVaultFile).toHaveBeenCalledWith('v1');
		await driveStore.purgeVaultFile('v1');
		expect(h.api.purgeVaultFile).toHaveBeenCalledWith('v1');
	});
});

describe('search', () => {
	it('shows the hits that still exist, dropping ones that fail to load', async () => {
		h.search.search.mockResolvedValue([{ id: 'a' }, { id: 'gone' }]);
		h.api.getFile.mockImplementation(async (id: string) => {
			if (id === 'gone') throw new Error('404');
			return file(id);
		});

		await driveStore.search('report');

		expect(h.search.search).toHaveBeenCalledWith('drive', 'report');
		expect(driveStore.searchResults.map((r) => r.id)).toEqual(['a']);
		expect(driveStore.searchQuery).toBe('report');
		expect(driveStore.isSearching).toBe(false);

		driveStore.clearSearch();
		expect(driveStore.searchQuery).toBe('');
		expect(driveStore.searchResults).toEqual([]);
	});

	it('ignores a blank query', async () => {
		await driveStore.search('  ');
		expect(h.search.search).not.toHaveBeenCalled();
	});

	it('indexes the whole tree, skipping folders it cannot list', async () => {
		h.api.listRootFolders.mockResolvedValue([folder('f1'), folder('f2'), file('a')]);
		h.api.listFolderChildren.mockImplementation(async (id: string) => {
			if (id === 'f1') return { items: [folder('f1a'), file('b')] };
			if (id === 'f1a') return { items: [file('c')] };
			throw new Error('403');
		});

		await driveStore.initSearchIndex();
		const all = await h.search.initDriveIndex.mock.calls[0][0]();

		expect(all.map((i: DriveItem) => i.id).sort()).toEqual(['a', 'b', 'c', 'f1', 'f1a', 'f2']);
	});
});

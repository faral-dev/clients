import * as driveApi from '$lib/api/drive.js';
import { browser } from '$app/env';
import type { DriveItem, FileFavorite, DriveLabel, FileActivity } from '$lib/api/types.js';
import type { DriveLink, NodeMember, SharedNode, SharePermission } from '$lib/api/drive.js';
import type { CreatedLink, LinkOptions } from '$lib/vault/drive-links.js';
import * as searchOrch from '$lib/search/orchestrator.js';

const STORAGE_PREFIX = 'faral:drive:';
const KEY_FOLDER = STORAGE_PREFIX + 'folderId';
const KEY_VIEW = STORAGE_PREFIX + 'viewMode';
const KEY_NAV = STORAGE_PREFIX + 'activeNav';
const KEY_SORT_FIELD = STORAGE_PREFIX + 'sortField';
const KEY_SORT_DIR = STORAGE_PREFIX + 'sortDir';
const KEY_SHARED_PATH = STORAGE_PREFIX + 'sharedPath';

function saveToStorage(key: string, value: string | null) {
	if (!browser) return;
	try {
		if (value == null) localStorage.removeItem(key);
		else localStorage.setItem(key, value);
	} catch {
		/* quota exceeded */
	}
}

function readFromStorage(key: string): string | null {
	if (!browser) return null;
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

type ViewMode = 'list' | 'grid';
type ActiveNav = 'my-drive' | 'recent' | 'favorites' | 'shared' | 'trash';
export type SortField = 'name' | 'size' | 'created' | 'modified';
export type SortDir = 'asc' | 'desc';

// Migrate old nav values
function migrateNav(raw: string | null): ActiveNav {
	if (raw === 'regular' || raw === 'vault') return 'my-drive';
	if (
		raw === 'my-drive' ||
		raw === 'recent' ||
		raw === 'favorites' ||
		raw === 'shared' ||
		raw === 'trash'
	)
		return raw as ActiveNav;
	return 'my-drive';
}

// --- State ---

// Don't restore folder ID on load — breadcrumbs can't be reconstructed, which causes
// a mismatch between what the user sees (root) and where actions target (stale subfolder).
// The user will navigate into folders naturally, which builds breadcrumbs correctly.
let currentFolderId = $state<string | null>(null);
let viewMode = $state<ViewMode>((readFromStorage(KEY_VIEW) as ViewMode) || 'list');
let sortField = $state<SortField>((readFromStorage(KEY_SORT_FIELD) as SortField) || 'name');
let sortDir = $state<SortDir>((readFromStorage(KEY_SORT_DIR) as SortDir) || 'asc');

// Unified items
let items = $state<DriveItem[]>([]);
let loading = $state(false);

// Shared features
let favorites = $state<FileFavorite[]>([]);
let labels = $state<DriveLabel[]>([]);
let recentActivity = $state<FileActivity[]>([]);
let sharedWithMe = $state<SharedNode[]>([]);
// Browsing what was shared with the caller: the folders opened from "Shared with me", outermost
// first, and what the innermost one holds. Kept across a refresh.
type SharedCrumb = { id: string; name: string };
let sharedPath = $state<SharedCrumb[]>(readSharedPath());
let sharedItems = $state<DriveItem[]>([]);
let sharedLoading = $state(false);
// What the caller may do in the shared folder they are in: view, or also edit.
let sharedPermission = $state<SharePermission>('view');

function readSharedPath(): SharedCrumb[] {
	try {
		const parsed = JSON.parse(readFromStorage(KEY_SHARED_PATH) ?? '[]');
		return Array.isArray(parsed)
			? parsed.filter((c) => typeof c?.id === 'string' && typeof c?.name === 'string')
			: [];
	} catch {
		return [];
	}
}
let vaultUsedBytes = $state(0);
let driveUsedBytes = $state(0);
let quotaBytes = $state(0);

let activeNav = $state<ActiveNav>(migrateNav(readFromStorage(KEY_NAV)));
let selectedIds = $state<Set<string>>(new Set());
let newFolderPending = $state(false);
let focusedFileId = $state<string | null>(null);

// Chunked upload progress: fileName → { completedBytes, totalBytes }
let uploadProgress = $state<Map<string, { completedBytes: number; totalBytes: number }>>(new Map());

// Search
let driveSearchQuery = $state('');
let driveSearchResults = $state<DriveItem[]>([]);
let driveSearching = $state(false);

type BreadcrumbEntry = { id: string; name: string };
let breadcrumbs = $state<BreadcrumbEntry[]>([]);

/** A node's row: from the current listing if it's there, else from the server. */
async function itemRow(id: string): Promise<DriveItem> {
	const listed = items.find((i) => i.id === id) ?? driveSearchResults.find((i) => i.id === id);
	if (listed) return listed;
	const row = await driveApi.getFile(id);
	const { rememberRows } = await import('$lib/vault/drive-keys.js');
	rememberRows([row]);
	return row;
}

export const driveStore = {
	// --- Getters ---
	get currentFolderId() {
		return currentFolderId;
	},
	get viewMode() {
		return viewMode;
	},
	get items() {
		return items;
	},
	get loading() {
		return loading;
	},
	get favorites() {
		return favorites;
	},
	get labels() {
		return labels;
	},
	get recentActivity() {
		return recentActivity;
	},
	get sharedWithMe() {
		return sharedWithMe;
	},
	get sharedPath() {
		return sharedPath;
	},
	get sharedItems() {
		return sharedItems;
	},
	get sharedLoading() {
		return sharedLoading;
	},
	get sharedPermission() {
		return sharedPermission;
	},
	get vaultUsedBytes() {
		return vaultUsedBytes;
	},
	get driveUsedBytes() {
		return driveUsedBytes;
	},
	get quotaBytes() {
		return quotaBytes;
	},
	get activeNav() {
		return activeNav;
	},
	get selectedIds() {
		return selectedIds;
	},
	get selectedFileId(): string | null {
		return selectedIds.size === 1 ? [...selectedIds][0] : null;
	},
	get focusedFileId() {
		return focusedFileId;
	},
	get uploadProgress() {
		return uploadProgress;
	},

	focusFile(id: string | null) {
		focusedFileId = id;
	},
	get newFolderPending() {
		return newFolderPending;
	},
	get breadcrumbs() {
		return breadcrumbs;
	},
	get sortField() {
		return sortField;
	},
	get sortDir() {
		return sortDir;
	},
	get searchQuery() {
		return driveSearchQuery;
	},
	get isSearching() {
		return driveSearching;
	},
	get searchResults() {
		return driveSearchResults;
	},

	async search(query: string) {
		if (!query.trim()) return;
		driveSearchQuery = query;
		driveSearching = true;
		try {
			const hits = await searchOrch.search('drive', query);
			// Fetch actual DriveItem objects for the result IDs
			const fetched = await Promise.allSettled(hits.map((h) => driveApi.getFile(h.id)));
			driveSearchResults = fetched
				.filter((r): r is PromiseFulfilledResult<DriveItem> => r.status === 'fulfilled')
				.map((r) => r.value);
		} finally {
			driveSearching = false;
		}
	},

	clearSearch() {
		driveSearchQuery = '';
		driveSearchResults = [];
	},

	// --- Navigation ---

	setActiveNav(nav: ActiveNav) {
		activeNav = nav;
		saveToStorage(KEY_NAV, nav);
	},

	setViewMode(mode: ViewMode) {
		viewMode = mode;
		saveToStorage(KEY_VIEW, mode);
	},

	setSort(field: SortField) {
		if (sortField === field) {
			sortDir = sortDir === 'asc' ? 'desc' : 'asc';
		} else {
			sortField = field;
			sortDir = field === 'name' ? 'asc' : 'desc';
		}
		saveToStorage(KEY_SORT_FIELD, sortField);
		saveToStorage(KEY_SORT_DIR, sortDir);
	},

	selectFile(id: string | null) {
		selectedIds = id ? new Set([id]) : new Set();
	},

	toggleSelect(id: string) {
		const next = new Set(selectedIds);
		if (next.has(id)) {
			next.delete(id);
		} else {
			next.add(id);
		}
		selectedIds = next;
	},

	selectAll() {
		selectedIds = new Set(items.map((i) => i.id));
	},

	clearSelection() {
		selectedIds = new Set();
	},

	async trashSelected() {
		const ids = [...selectedIds];
		if (ids.length === 0) return;
		const itemMap = new Map(items.map((i) => [i.id, i]));
		const errors: string[] = [];
		for (const id of ids) {
			const item = itemMap.get(id);
			if (!item) continue;
			const isFolder = item.is_folder;
			try {
				if (isFolder) {
					await driveApi.trashFolder(id);
				} else {
					await driveApi.trashFile(id);
				}
			} catch {
				errors.push(item.name);
			}
		}
		selectedIds = new Set();
		await this.loadFolder();
		if (errors.length > 0) {
			throw new Error(`Failed to trash: ${errors.join(', ')}`);
		}
	},

	async navigateToFolder(folderId: string | null, folderName?: string) {
		if (folderId === null) {
			// Going to root
			breadcrumbs = [];
		} else {
			// Check if navigating to an ancestor in the breadcrumb
			const idx = breadcrumbs.findIndex((b) => b.id === folderId);
			if (idx >= 0) {
				breadcrumbs = breadcrumbs.slice(0, idx + 1);
			} else if (folderName) {
				breadcrumbs = [...breadcrumbs, { id: folderId, name: folderName }];
			}
		}
		currentFolderId = folderId;
		saveToStorage(KEY_FOLDER, folderId);
		selectedIds = new Set();
		focusedFileId = null;
		await this.loadFolder();
	},

	// --- Unified Drive ---

	/**
	 * Load the folder in view. A quiet load is a refresh in the background: the list stays on
	 * screen while it runs and after a failure, so an open dialog or menu of a row is not
	 * closed (the list is replaced by a loader while `loading` is set).
	 */
	async loadFolder(quiet = false) {
		if (!quiet) loading = true;
		try {
			// Give any folder without a key yet its own (once per session; nothing to do after).
			const { ensureFolderKeys, rememberRows } = await import('$lib/vault/drive-keys.js');
			await ensureFolderKeys().catch((err) => console.warn('[drive] keying folders failed', err));
			if (currentFolderId) {
				const resp = await driveApi.listFolderChildren(currentFolderId);
				items = resp.items ?? [];
			} else {
				const resp = await driveApi.listRootFolders();
				items = Array.isArray(resp) ? resp : [];
			}
			rememberRows(items);
		} catch {
			if (!quiet) items = [];
		} finally {
			if (!quiet) loading = false;
		}
	},

	startNewFolder() {
		if (activeNav !== 'my-drive') {
			activeNav = 'my-drive';
			saveToStorage(KEY_NAV, 'my-drive');
			currentFolderId = null;
			saveToStorage(KEY_FOLDER, null);
			breadcrumbs = [];
			void this.loadFolder();
		}
		newFolderPending = true;
	},

	cancelNewFolder() {
		newFolderPending = false;
	},

	async commitNewFolder(name: string) {
		const trimmed = name.trim();
		if (!trimmed) {
			newFolderPending = false;
			return;
		}
		const { createDriveFolder } = await import('$lib/vault/drive-files.js');
		const created = await createDriveFolder(trimmed, currentFolderId);
		newFolderPending = false;
		// Optimistically add the folder — Stalwart's query cache may not reflect it yet
		items = [...items, created];
	},

	async uploadFile(file: File) {
		// If not on my-drive, upload to root and switch view
		const targetFolder = activeNav === 'my-drive' ? currentFolderId : null;
		if (activeNav !== 'my-drive') {
			activeNav = 'my-drive';
			saveToStorage(KEY_NAV, 'my-drive');
			currentFolderId = null;
			saveToStorage(KEY_FOLDER, null);
			breadcrumbs = [];
		}

		const { uploadDriveFile, CHUNK_THRESHOLD } = await import('$lib/vault/drive-files.js');
		const chunked = file.size > CHUNK_THRESHOLD;
		try {
			const uploaded = await uploadDriveFile(
				file,
				targetFolder,
				chunked
					? (completedBytes, totalBytes) => {
							uploadProgress = new Map(uploadProgress);
							uploadProgress.set(file.name, { completedBytes, totalBytes });
						}
					: undefined
			);
			searchOrch.indexDocs('drive', [{ id: uploaded.id, name: file.name, content: '' }]);
		} finally {
			if (chunked) {
				uploadProgress = new Map(uploadProgress);
				uploadProgress.delete(file.name);
			}
		}

		await this.loadFolder();
		await this.loadQuota();
	},

	async renameItem(id: string, name: string, isFolder: boolean) {
		if (isFolder) {
			await driveApi.renameFolder(id, name);
		} else {
			await driveApi.renameFile(id, name);
		}
		await this.loadFolder();
	},

	async moveItem(id: string, parentId: string | null, isFolder: boolean) {
		void isFolder;
		const { moveDriveNode } = await import('$lib/vault/drive-files.js');
		await moveDriveNode(await itemRow(id), parentId);
		await this.loadFolder();
	},

	async trashItem(id: string, isFolder: boolean) {
		if (isFolder) {
			await driveApi.trashFolder(id);
		} else {
			await driveApi.trashFile(id);
			searchOrch.removeDocs('drive', [id]);
		}
		await this.loadFolder();
	},

	/** Copy a file: decrypted and re-encrypted under a new key, as a new upload. */
	async copyFile(id: string) {
		const { copyDriveFile } = await import('$lib/vault/drive-files.js');
		await copyDriveFile(await itemRow(id), currentFolderId);
		await this.loadFolder();
		await this.loadQuota();
	},

	/** Restore a trashed item (with its key re-wrapped for the root if it comes back there). */
	async restoreItem(id: string) {
		const { restoreDriveNode } = await import('$lib/vault/drive-files.js');
		await restoreDriveNode(id);
	},

	/**
	 * Download a file and decrypt it. The result is the plaintext with the given MIME type;
	 * throws when the download fails or the content does not decrypt.
	 */
	async fetchDecryptedFile(
		id: string,
		mimeType = 'application/octet-stream',
		opts: { migrate?: boolean } = {}
	): Promise<Blob> {
		const { readDriveFile } = await import('$lib/vault/drive-files.js');
		const plain = await readDriveFile(await itemRow(id), opts);
		return new Blob([plain], { type: mimeType });
	},

	// --- Vault trash ---

	async restoreVaultFile(id: string) {
		await driveApi.restoreVaultFile(id);
		await this.loadFolder();
	},

	async purgeVaultFile(id: string) {
		await driveApi.purgeVaultFile(id);
		await this.loadQuota();
	},

	// --- Shared Features ---

	async loadFavorites() {
		try {
			favorites = await driveApi.listFavorites();
		} catch {
			favorites = [];
		}
	},

	async toggleFavorite(fileType: 'regular' | 'vault', fileRef: string) {
		const existing = favorites.find((f) => f.file_type === fileType && f.file_ref === fileRef);
		if (existing) {
			await driveApi.removeFavorite(fileType, fileRef);
		} else {
			await driveApi.addFavorite(fileType, fileRef);
		}
		await this.loadFavorites();
	},

	async loadLabels() {
		try {
			labels = await driveApi.listLabels();
		} catch {
			labels = [];
		}
	},

	async createLabel(name: string, color: string) {
		await driveApi.createLabel(name, color);
		await this.loadLabels();
	},

	async deleteLabel(id: string) {
		await driveApi.deleteLabel(id);
		await this.loadLabels();
	},

	async loadRecent() {
		try {
			recentActivity = await driveApi.listRecent();
		} catch {
			recentActivity = [];
		}
	},

	async loadSharedWithMe() {
		try {
			sharedWithMe = await driveApi.listSharedWithMe();
			const { rememberRows } = await import('$lib/vault/drive-keys.js');
			// The caller's own copy of each shared node's key is its row, for them.
			rememberRows(sharedWithMe.map((n) => ({ id: n.id, tree_key: n.member_key })));
		} catch {
			sharedWithMe = [];
		}
		if (sharedPath.length > 0) await this.loadSharedFolder();
	},

	/** List the shared folder at the end of sharedPath; a path that no longer resolves resets. */
	async loadSharedFolder() {
		const at = sharedPath[sharedPath.length - 1];
		if (!at) {
			sharedItems = [];
			return;
		}
		sharedLoading = true;
		try {
			const { items: children, permission } = await driveApi.listSharedChildren(at.id);
			const { rememberRows } = await import('$lib/vault/drive-keys.js');
			rememberRows(children);
			sharedItems = children;
			sharedPermission = permission ?? 'view';
		} catch {
			this.openSharedPath([]);
		} finally {
			sharedLoading = false;
		}
	},

	/** Open a folder shared with the caller (or one inside it); an empty path is the list. */
	async openSharedPath(path: SharedCrumb[]) {
		sharedPath = path;
		sharedItems = [];
		saveToStorage(KEY_SHARED_PATH, path.length > 0 ? JSON.stringify(path) : null);
		if (path.length > 0) await this.loadSharedFolder();
	},

	/** Read a file someone shared with the caller. */
	async fetchSharedFile(item: DriveItem): Promise<Blob> {
		const { readDriveFile } = await import('$lib/vault/drive-files.js');
		return readDriveFile(item);
	},

	async loadQuota() {
		try {
			const q = await driveApi.getQuota();
			driveUsedBytes = q.drive_used_bytes;
			vaultUsedBytes = q.vault_used_bytes;
			quotaBytes = q.quota_bytes;
		} catch {
			driveUsedBytes = 0;
			vaultUsedBytes = 0;
			quotaBytes = 0;
		}
	},

	/** Who one of the caller's files or folders is shared with. */
	async listMembers(id: string): Promise<NodeMember[]> {
		return (await driveApi.listNodeMembers(id)).members;
	},

	/** Share one of the caller's files or folders with a member of their organization (view only). */
	async shareItem(
		id: string,
		member: { id: string; email: string },
		permission: SharePermission = 'view'
	) {
		const { shareDriveNode } = await import('$lib/vault/drive-files.js');
		await shareDriveNode(id, member, permission);
	},

	/** Change what a member may do with one of the caller's shared files or folders. */
	async setMemberPermission(id: string, memberId: string, permission: SharePermission) {
		await driveApi.setMemberPermission(id, memberId, permission);
	},

	// --- Editing in a folder shared with the caller (docs/architecture/README.md, Drive, "Editing what is shared") ---
	// The shared folder in view is the last of sharedPath. Each action goes through the same
	// paths as in the caller's own Drive; the server acts as the folder's owner.

	/** The shared folder in view, when the caller may edit it. */
	editableSharedFolder(): string {
		const at = sharedPath[sharedPath.length - 1];
		if (!at || sharedPermission !== 'edit')
			throw new Error('This folder is shared with you to view.');
		return at.id;
	},

	async createSharedFolder(name: string) {
		const { createDriveFolder } = await import('$lib/vault/drive-files.js');
		await createDriveFolder(name, this.editableSharedFolder());
		await this.loadSharedFolder();
	},

	async uploadToShared(file: File) {
		const { uploadDriveFile } = await import('$lib/vault/drive-files.js');
		await uploadDriveFile(file, this.editableSharedFolder());
		await this.loadSharedFolder();
	},

	async renameSharedItem(item: DriveItem, name: string) {
		this.editableSharedFolder();
		await (item.is_folder ? driveApi.renameFolder : driveApi.renameFile)(item.id, name);
		await this.loadSharedFolder();
	},

	/** Move an item within what is shared with the caller. */
	async moveSharedItem(item: DriveItem, folderId: string) {
		this.editableSharedFolder();
		const { moveDriveNode } = await import('$lib/vault/drive-files.js');
		await moveDriveNode(item, folderId);
		await this.loadSharedFolder();
	},

	/** Move an item to the trash: its owner's trash, which only they can restore from. */
	async trashSharedItem(item: DriveItem) {
		this.editableSharedFolder();
		await (item.is_folder ? driveApi.trashFolder : driveApi.trashFile)(item.id);
		await this.loadSharedFolder();
	},

	/** The links to one of the caller's files or folders. */
	async listLinks(id: string): Promise<DriveLink[]> {
		return (await driveApi.listLinks(id)).links;
	},

	/** Create a link to one of the caller's files or folders; its URL and passphrase show once. */
	async createLink(id: string, opts: LinkOptions): Promise<CreatedLink> {
		const { createDriveLink } = await import('$lib/vault/drive-links.js');
		return createDriveLink(id, opts);
	},

	/** A link's URL again (the passphrase isn't kept). */
	async linkUrl(id: string, link: DriveLink): Promise<string> {
		const { driveLinkUrl } = await import('$lib/vault/drive-links.js');
		return driveLinkUrl(id, link);
	},

	/** Turn a link off; a folder or document gets new keys so nothing later reaches it. */
	async revokeLink(id: string, linkId: string) {
		const { revokeDriveLink } = await import('$lib/vault/drive-files.js');
		await revokeDriveLink(id, linkId);
	},

	/** Clear a passphrase link's wait after wrong attempts. */
	async unlockLink(linkId: string) {
		await driveApi.unlockLink(linkId);
	},

	/** Take a member off one of the caller's files or folders. */
	async unshareItem(id: string, memberId: string) {
		const { unshareDriveNode } = await import('$lib/vault/drive-files.js');
		await unshareDriveNode(id, memberId);
	},

	// --- Search ---

	async initSearchIndex() {
		await searchOrch.initDriveIndex(async () => {
			// Walk the entire folder tree to collect all items
			const allItems: DriveItem[] = [];
			const rootFolders = await driveApi.listRootFolders();
			allItems.push(...rootFolders);
			const queue = rootFolders.filter((f) => f.is_folder).map((f) => f.id);
			while (queue.length > 0) {
				const folderId = queue.shift()!;
				try {
					const { items: children } = await driveApi.listFolderChildren(folderId);
					allItems.push(...children);
					for (const child of children) {
						if (child.is_folder) queue.push(child.id);
					}
				} catch {
					/* skip inaccessible folders */
				}
			}
			return allItems;
		});
	},

	// --- WebSocket delta handler ---

	handleWsDelta() {
		// Quiet: a change elsewhere, or the caller's own share, must not close what is open.
		void driveStore.loadFolder(true);
		void driveStore.loadQuota();
	}
};

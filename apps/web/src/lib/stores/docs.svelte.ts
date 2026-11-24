import * as docsApi from '$lib/api/docs.js';
import {
	encryptDocContent,
	encryptDocContentForFile,
	decryptDocContent,
	docContentMarker,
	registerDocFile,
	refreshDocFile,
	DocDecryptError,
	type DocFile
} from '$lib/vault/docs-crypto.js';
import { moveDocToFileKey } from '$lib/vault/docs-history.js';
import * as searchOrch from '$lib/search/orchestrator.js';
import { docToSearchDoc } from '$lib/search/extract-docs.js';
import { browser } from '$app/env';
import { toast } from './toast.svelte.js';
import type { FaralDocument, DocumentListItem, DocumentVersion } from '$lib/api/types.js';

const STORAGE_PREFIX = 'faral:docs:';
const KEY_ACTIVE_NAV = STORAGE_PREFIX + 'activeNav';
const KEY_OPEN_DOC = STORAGE_PREFIX + 'openDocId';

type DocsNav = 'all' | 'owned' | 'trash';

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

// --- State ---

let activeNav = $state<DocsNav>((readFromStorage(KEY_ACTIVE_NAV) as DocsNav) || 'all');
let documents = $state<DocumentListItem[]>([]);
let loading = $state(false);
let openDoc = $state<FaralDocument | null>(null);
let openDocId = $state<string | null>(readFromStorage(KEY_OPEN_DOC));
// The open document's Drive file: its key encrypts the content (Drive key tree).
let openDocFile = $state<DocFile | null>(null);
// A document shared with the caller to view: they can read it, not save it.
let readOnly = $state(false);
// The revision the open document was loaded at, or last saved as; a save names it, and one based
// on an older revision is refused (someone else saved in between).
let revision = 0;
// Set when a save was refused that way: who saved in between, and the content that wasn't saved.
// Nothing is saved until the editor loads the newer version or keeps theirs as a copy.
let conflict = $state<{ by: string | null; content: unknown } | null>(null);
// The background move of a legacy document to its file key; a save waits for it.
let pendingMove: Promise<unknown> = Promise.resolve();
let saving = $state(false);
let lastSavedAt = $state<Date | null>(null);
let versions = $state<DocumentVersion[]>([]);
let versionsOpen = $state(false);
let searchQuery = $state('');
let searchResultIds = $state<string[]>([]);
let isSearching = $state(false);

/** A document's Drive file row, with its tree row remembered for the key. */
async function loadDocFile(fileId: string): Promise<DocFile> {
	const { loadDriveRow } = await import('$lib/vault/drive-files.js');
	return loadDriveRow(fileId);
}

export const docsStore = {
	// Getters
	get activeNav() {
		return activeNav;
	},
	get documents() {
		return documents;
	},
	get loading() {
		return loading;
	},
	get openDoc() {
		return openDoc;
	},
	get openDocId() {
		return openDocId;
	},
	get saving() {
		return saving;
	},
	get readOnly() {
		return readOnly;
	},
	get conflict() {
		return conflict;
	},
	get lastSavedAt() {
		return lastSavedAt;
	},
	get versions() {
		return versions;
	},
	get versionsOpen() {
		return versionsOpen;
	},
	get searchQuery() {
		return searchQuery;
	},
	get isSearching() {
		return isSearching;
	},
	/** Documents filtered by search (or all if no active search). */
	get filteredDocuments(): DocumentListItem[] {
		if (!searchQuery) return documents;
		const ids = new Set(searchResultIds);
		return documents.filter((d) => ids.has(d.id));
	},

	async search(query: string) {
		if (!query.trim()) return;
		searchQuery = query;
		isSearching = true;
		try {
			const hits = await searchOrch.search('docs', query);
			searchResultIds = hits.map((h) => h.id);
		} finally {
			isSearching = false;
		}
	},

	clearSearch() {
		searchQuery = '';
		searchResultIds = [];
	},

	// Navigation
	setActiveNav(nav: DocsNav) {
		activeNav = nav;
		saveToStorage(KEY_ACTIVE_NAV, nav);
		this.loadDocuments();
	},

	// List
	async loadDocuments() {
		loading = true;
		try {
			const filter = activeNav === 'all' ? 'all' : activeNav === 'owned' ? 'owned' : 'trash';
			documents = (await docsApi.listDocuments({ filter })) ?? [];
		} catch (err) {
			console.error('Failed to load documents', err);
			documents = [];
		} finally {
			loading = false;
		}
	},

	// Create
	async createDocument(
		title?: string,
		isVault = false,
		docType?: string,
		contentJson?: unknown,
		parentId?: string | null
	): Promise<FaralDocument | null> {
		try {
			// The document's file is a new node with its own key, and the initial content is
			// encrypted under it like every later save: the server never sees it in the clear.
			// Without a key this throws, and nothing is sent. In a folder (one of the caller's, or
			// one shared with them to edit) the key is wrapped under the folder's.
			const { folderPlacement, newNodeKey } = await import('$lib/vault/drive-keys.js');
			const fileId = crypto.randomUUID();
			const { key, tree_row } = await newNodeKey(fileId, await folderPlacement(parentId ?? null));
			const content =
				contentJson === undefined
					? undefined
					: await encryptDocContentForFile(contentJson, fileId, 1, key);
			const doc = await docsApi.createDocument(
				{ title, is_vault: isVault, doc_type: docType, content_json: content },
				{ file_id: fileId, tree_row, ...(parentId ? { parent_id: parentId } : {}) }
			);
			await this.loadDocuments();
			docToSearchDoc(doc)
				.then((sd) => searchOrch.indexDocs('docs', [sd]))
				.catch(() => {});
			return doc;
		} catch (err) {
			console.error('Failed to create document', err);
			toast.error(err instanceof Error ? err.message : 'Failed to create document');
			return null;
		}
	},

	async createSpreadsheet(title?: string, parentId?: string | null): Promise<FaralDocument | null> {
		const initialContent: Record<string, unknown> = {
			type: 'spreadsheet',
			version: 1,
			sheets: [
				{
					id: crypto.randomUUID(),
					name: 'Sheet1',
					cells: {},
					colWidths: {},
					rowHeights: {},
					colCount: 26,
					rowCount: 100
				}
			],
			activeSheetId: '',
			defaultColWidth: 100,
			defaultRowHeight: 24
		};
		(initialContent as { activeSheetId: string }).activeSheetId = (
			initialContent.sheets as Array<{ id: string }>
		)[0].id;

		const doc = await this.createDocument(
			title ?? 'Untitled spreadsheet',
			false,
			'spreadsheet',
			initialContent,
			parentId
		);
		return doc;
	},

	// Open/close
	async openDocument(id: string) {
		openDocId = id;
		saveToStorage(KEY_OPEN_DOC, id);
		try {
			const doc = await docsApi.getDocument(id);
			const file = doc.file_id ? await loadDocFile(doc.file_id) : null;
			if (file) registerDocFile(doc.id, file);
			const stored = doc.content_json;
			// Decrypt content if encrypted
			if (doc.content_json) {
				doc.content_json = await decryptDocContent(doc.id, doc.content_json, file);
			}
			const { myUserId } = await import('$lib/vault/drive-keys.js');
			const isOwner = doc.owner_id === (await myUserId());
			readOnly = !(doc.can_edit ?? isOwner);
			revision = doc.revision ?? 0;
			conflict = null;
			openDoc = doc;
			openDocFile = file;
			// A document not on its file's key yet moves now, in the background; opening isn't slowed.
			// Only its owner can move it.
			if (isOwner && file && stored != null && docContentMarker(stored) !== 'file') {
				const base = revision;
				pendingMove = moveDocToFileKey(doc.id, file, doc.content_json, base)
					.then(({ file: moved, revision: after }) => {
						if (openDocId === doc.id) {
							openDocFile = moved;
							if (revision === base) revision = after;
						}
						registerDocFile(doc.id, moved);
					})
					.catch((err) =>
						console.warn(
							'[docs] moving the document to its file key failed; the next open retries',
							err
						)
					);
			}
		} catch (err) {
			console.error('Failed to open document', err);
			openDoc = null;
			// A document that can't be decrypted must not reach the editor (see DocDecryptError).
			if (err instanceof DocDecryptError) toast.error(err.message);
		}
	},

	closeDocument() {
		openDoc = null;
		openDocFile = null;
		readOnly = false;
		conflict = null;
		openDocId = null;
		saveToStorage(KEY_OPEN_DOC, null);
		versions = [];
		versionsOpen = false;
	},

	// Save content
	async saveContent(contentJson: unknown) {
		const doc = openDoc;
		if (!doc || readOnly || conflict) return;
		saving = true;
		try {
			await pendingMove.catch(() => {});
			let saved: { revision: number };
			try {
				saved = await docsApi.updateDocumentContent(
					doc.id,
					await encryptDocContent(contentJson, openDocFile),
					revision
				);
			} catch (err) {
				const { isKeyConflict } = await import('$lib/vault/drive-keys.js');
				if (err instanceof Error && err.message === 'doc_changed') {
					// Someone else saved in between: stop, and let the editor choose.
					const newer = await docsApi.getDocument(doc.id).catch(() => null);
					conflict = { by: newer?.updated_by ?? null, content: contentJson };
					return;
				}
				// The document got a new key since it was opened (someone was taken off it, or it
				// left a shared folder): save under the new one.
				if (!isKeyConflict(err, 'key_version_changed')) throw err;
				const fresh = await refreshDocFile(doc.id);
				if (!fresh) throw err;
				openDocFile = fresh;
				saved = await docsApi.updateDocumentContent(
					doc.id,
					await encryptDocContent(contentJson, fresh),
					revision
				);
			}
			revision = saved.revision;
			lastSavedAt = new Date();
			if (openDoc) {
				openDoc = { ...openDoc, content_json: contentJson, updated_at: lastSavedAt.toISOString() };
				docToSearchDoc(openDoc)
					.then((sd) => searchOrch.indexDocs('docs', [sd]))
					.catch(() => {});
			}
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Failed to save document';
			console.error('[docs] save failed:', err);
			toast.error(msg);
		} finally {
			saving = false;
		}
	},

	/**
	 * After a refused save: keep the editor's version as a new document in their own Drive, and
	 * return it (the page opens it).
	 */
	async saveMineAsCopy(): Promise<FaralDocument | null> {
		const doc = openDoc;
		if (!doc || !conflict) return null;
		return this.createDocument(`${doc.title} (my copy)`, false, doc.doc_type, conflict.content);
	},

	// Rename
	async renameDocument(id: string, title: string) {
		try {
			await docsApi.renameDocument(id, title);
			if (openDoc && openDoc.id === id) {
				openDoc = { ...openDoc, title };
				docToSearchDoc(openDoc)
					.then((sd) => searchOrch.indexDocs('docs', [sd]))
					.catch(() => {});
			}
			const idx = documents.findIndex((d) => d.id === id);
			if (idx >= 0) {
				documents[idx] = { ...documents[idx], title };
			}
		} catch (err) {
			console.error('Failed to rename document', err);
		}
	},

	// Trash / Restore / Delete
	async trashDocument(id: string) {
		try {
			await docsApi.trashDocument(id);
			searchOrch.removeDocs('docs', [id]);
			await this.loadDocuments();
			if (openDocId === id) this.closeDocument();
		} catch (err) {
			console.error('Failed to trash document', err);
		}
	},

	async restoreDocument(id: string) {
		try {
			const { restoreDocumentNode } = await import('$lib/vault/drive-files.js');
			await restoreDocumentNode(
				id,
				async () => (await docsApi.getDocument(id)).file_id,
				docsApi.restoreDocument
			);
			await this.loadDocuments();
		} catch (err) {
			console.error('Failed to restore document', err);
		}
	},

	async permanentlyDeleteDocument(id: string) {
		try {
			await docsApi.permanentlyDeleteDocument(id);
			searchOrch.removeDocs('docs', [id]);
			await this.loadDocuments();
			if (openDocId === id) this.closeDocument();
		} catch (err) {
			console.error('Failed to delete document', err);
		}
	},

	// Search
	async initSearchIndex() {
		await searchOrch.initDocsIndex(async () => {
			const list = await docsApi.listDocuments({ filter: 'all' });
			// Fetch full content for each doc (needed for decryption + text extraction)
			const docs = [];
			for (const item of list ?? []) {
				try {
					docs.push(await docsApi.getDocument(item.id));
				} catch {
					/* skip inaccessible docs */
				}
			}
			return docs;
		});
	},

	// Versions
	async loadVersions(docId: string) {
		try {
			versions = (await docsApi.listVersions(docId)) ?? [];
		} catch (err) {
			console.error('Failed to load versions', err);
			versions = [];
		}
	},

	async createVersion(name?: string) {
		if (!openDoc) return;
		try {
			await docsApi.createVersion(openDoc.id, { name });
			await this.loadVersions(openDoc.id);
		} catch (err) {
			console.error('Failed to create version', err);
		}
	},

	async restoreVersion(versionId: string) {
		if (!openDoc) return;
		try {
			await docsApi.restoreVersion(openDoc.id, versionId);
			// Reload the doc to get restored content
			await this.openDocument(openDoc.id);
			await this.loadVersions(openDoc.id);
		} catch (err) {
			console.error('Failed to restore version', err);
		}
	},

	toggleVersions() {
		versionsOpen = !versionsOpen;
		if (versionsOpen && openDoc) {
			this.loadVersions(openDoc.id);
		}
	}
};

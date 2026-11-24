import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FaralDocument, DocumentListItem } from '$lib/api/types.js';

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

const h = vi.hoisted(() => ({
	restoreDocumentNode: vi.fn(
		async (
			id: string,
			fileIdOf: () => Promise<unknown>,
			restore: (id: string) => Promise<unknown>
		) => {
			await restore(id);
			return fileIdOf;
		}
	),
	api: {
		listDocuments: vi.fn(),
		createDocument: vi.fn(),
		getDocument: vi.fn(),
		updateDocumentContent: vi.fn(),
		renameDocument: vi.fn(),
		trashDocument: vi.fn(),
		restoreDocument: vi.fn(),
		permanentlyDeleteDocument: vi.fn(),
		listVersions: vi.fn(),
		createVersion: vi.fn(),
		restoreVersion: vi.fn(),
		rekeyDocument: vi.fn()
	},
	// The key tree is tested in drive-keys; here it hands out a fixed row and records what is asked.
	keys: {
		newNodeKey: vi.fn(async () => ({
			key: {},
			tree_row: { holder_type: 'root', holder_id: 'u', holder_key_version: 1, wrapped_key: 'AQ==' }
		})),
		generateNodeKey: vi.fn(),
		nodeKey: vi.fn(async () => ({})),
		folderPlacement: vi.fn(async () => null),
		rememberRows: vi.fn(),
		myUserId: vi.fn(async () => 'u'),
		isKeyConflict: (err: unknown, code: string) => err instanceof Error && err.message === code
	},
	getFile: vi.fn(),
	registered: new Map<string, unknown>(),
	// Stand-in for docs-crypto: a reversible envelope, so tests can check what reaches the API.
	locked: false,
	tamper: new Set<string>(),
	search: {
		search: vi.fn(),
		indexDocs: vi.fn(),
		removeDocs: vi.fn(),
		initDocsIndex: vi.fn()
	},
	toastError: vi.fn(),
	refreshDocFile: vi.fn()
}));

vi.mock('$lib/api/docs.js', () => h.api);
vi.mock('$lib/vault/drive-keys.js', () => h.keys);
vi.mock('$lib/api/drive.js', () => ({ getFile: h.getFile }));
// Restoring goes through the key tree helper, which re-wraps the file's key when it lands at the
// root; that flow is tested in drive-files.
vi.mock('$lib/vault/drive-files.js', () => ({
	restoreDocumentNode: h.restoreDocumentNode,
	loadDriveRow: async (id: string) => {
		const row = await h.getFile(id);
		h.keys.rememberRows([row]);
		return row;
	}
}));
vi.mock('$lib/api/client.js', () => ({ authFetch: vi.fn() }));
vi.mock('$lib/search/orchestrator.js', () => h.search);
vi.mock('$lib/search/extract-docs.js', () => ({
	docToSearchDoc: async (d: FaralDocument) => ({ id: d.id, title: d.title, content: '' })
}));
vi.mock('./toast.svelte.js', () => ({ toast: { error: h.toastError } }));
vi.mock('$lib/vault/docs-crypto.js', () => {
	class DocDecryptError extends Error {}
	return {
		DocDecryptError,
		// The file key's envelope names the file and version it was made for, so tests can check
		// which key a save used.
		encryptDocContent: async (
			content: unknown,
			file?: { id: string; key_version?: number | null } | null
		) => {
			if (h.locked)
				throw new Error('Encryption key not available. Please log out and log back in.');
			if (file?.key_version != null)
				return {
					_encrypted:
						`[FARAL_DOC_FEK]${file.id}:${file.key_version}:` + btoa(JSON.stringify(content))
				};
			return { _encrypted: '[FARAL_DOC_AES]' + btoa(JSON.stringify(content)) };
		},
		encryptDocContentForFile: async (content: unknown, fileId: string, version: number) => {
			if (h.locked)
				throw new Error('Encryption key not available. Please log out and log back in.');
			return { _encrypted: `[FARAL_DOC_FEK]${fileId}:${version}:` + btoa(JSON.stringify(content)) };
		},
		decryptDocContent: async (_id: string, content: unknown) => {
			const env = content as { _encrypted?: string } | null;
			if (!env || typeof env._encrypted !== 'string') return content;
			if (h.locked || h.tamper.has(env._encrypted))
				throw new DocDecryptError('This document could not be decrypted.');
			const body = env._encrypted.startsWith('[FARAL_DOC_FEK]')
				? env._encrypted.split(':').slice(2).join(':')
				: env._encrypted.slice('[FARAL_DOC_AES]'.length);
			return JSON.parse(atob(body));
		},
		docContentMarker: (content: unknown) => {
			const enc = (content as { _encrypted?: unknown } | null)?._encrypted;
			if (typeof enc !== 'string') return null;
			return enc.startsWith('[FARAL_DOC_FEK]') ? 'file' : 'legacy';
		},
		registerDocFile: (docId: string, file: unknown) => void h.registered.set(docId, file),
		refreshDocFile: h.refreshDocFile
	};
});

type Store = (typeof import('./docs.svelte.js'))['docsStore'];

async function freshStore(): Promise<Store> {
	vi.resetModules();
	return (await import('./docs.svelte.js')).docsStore;
}

function doc(id: string, extra: Partial<FaralDocument> = {}): FaralDocument {
	return {
		id,
		tenant_id: 't',
		owner_id: 'u',
		title: `Doc ${id}`,
		is_vault: false,
		created_at: '2026-01-01T00:00:00Z',
		updated_at: '2026-01-01T00:00:00Z',
		...extra
	};
}

function item(id: string): DocumentListItem {
	return { id, title: `Doc ${id}`, is_vault: false, owner_id: 'u', created_at: '', updated_at: '' };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

let docsStore: Store;

beforeEach(async () => {
	storage.clear();
	h.locked = false;
	h.tamper.clear();
	for (const fn of [
		...Object.values(h.api),
		...Object.values(h.search),
		h.toastError,
		h.getFile,
		h.keys.generateNodeKey,
		h.refreshDocFile
	])
		fn.mockReset();
	h.registered.clear();
	h.api.listDocuments.mockResolvedValue([item('a'), item('b')]);
	h.api.createDocument.mockImplementation(
		async (opts: { title?: string; content_json?: unknown }) =>
			doc('new', { title: opts.title ?? 'Untitled document', content_json: opts.content_json })
	);
	h.api.updateDocumentContent.mockImplementation(
		async (_id: string, _c: unknown, base: number) => ({ status: 'ok', revision: base + 1 })
	);
	h.api.listVersions.mockResolvedValue([]);
	vi.spyOn(console, 'error').mockImplementation(() => {});
	docsStore = await freshStore();
});

describe('creating documents', () => {
	// Regression: a new spreadsheet's first save went to the server as plaintext JSON.
	it('encrypts the initial content of a new spreadsheet before it leaves the browser', async () => {
		const created = await docsStore.createSpreadsheet();

		expect(created?.id).toBe('new');
		const sent = h.api.createDocument.mock.calls[0][0];
		expect(sent.doc_type).toBe('spreadsheet');
		expect(sent.title).toBe('Untitled spreadsheet');
		expect(Object.keys(sent.content_json)).toEqual(['_encrypted']);
		expect(JSON.stringify(sent)).not.toContain('Sheet1');

		// It is encrypted under the new file's own key, and that file is the node sent with it.
		const node = h.api.createDocument.mock.calls[0][1];
		expect(sent.content_json._encrypted.startsWith(`[FARAL_DOC_FEK]${node.file_id}:1:`)).toBe(true);
		expect(node.tree_row).toMatchObject({ holder_type: 'root' });

		// What was encrypted is a valid empty sheet whose active tab is its only tab.
		const sheet = JSON.parse(atob(sent.content_json._encrypted.split(':').slice(2).join(':')));
		expect(sheet).toMatchObject({
			type: 'spreadsheet',
			version: 1,
			defaultColWidth: 100,
			defaultRowHeight: 24
		});
		expect(sheet.sheets).toHaveLength(1);
		expect(sheet.sheets[0]).toMatchObject({
			name: 'Sheet1',
			colCount: 26,
			rowCount: 100,
			cells: {}
		});
		expect(sheet.activeSheetId).toBe(sheet.sheets[0].id);
	});

	it('creates nothing when the content cannot be encrypted, and tells the user', async () => {
		h.locked = true;
		const created = await docsStore.createSpreadsheet('Budget');

		expect(created).toBeNull();
		expect(h.api.createDocument).not.toHaveBeenCalled();
		expect(h.toastError).toHaveBeenCalledWith(
			expect.stringContaining('Encryption key not available')
		);
	});

	it('sends no content for an empty text document, then refreshes the list and indexes it', async () => {
		const created = await docsStore.createDocument('Notes');

		expect(created?.title).toBe('Notes');
		expect(h.api.createDocument).toHaveBeenCalledWith(
			{ title: 'Notes', is_vault: false, doc_type: undefined, content_json: undefined },
			{
				file_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
				tree_row: expect.objectContaining({ holder_type: 'root' })
			}
		);
		expect(docsStore.documents.map((d) => d.id)).toEqual(['a', 'b']);
		await flush();
		expect(h.search.indexDocs).toHaveBeenCalledWith('docs', [
			{ id: 'new', title: 'Notes', content: '' }
		]);
	});

	it('returns null when the server rejects the create', async () => {
		h.api.createDocument.mockRejectedValue(new Error('quota exceeded'));
		expect(await docsStore.createDocument('X')).toBeNull();
		expect(h.toastError).toHaveBeenCalledWith('quota exceeded');
	});
});

describe('moving documents to their file key (phase 4)', () => {
	const legacyBody = {
		type: 'doc',
		content: [{ type: 'paragraph', content: [{ type: 'text', text: 'old' }] }]
	};
	const legacy = () => ({ _encrypted: '[FARAL_DOC_AES]' + btoa(JSON.stringify(legacyBody)) });
	const ROW = { holder_type: 'root', holder_id: 'u', holder_key_version: 1, wrapped_key: 'AQ==' };

	// A legacy file: its first key and the re-encrypted content go up together, in one commit.
	it('keys a legacy document file and moves its content in one rekey, then saves on the file key', async () => {
		h.api.getDocument.mockResolvedValue(doc('a', { file_id: 'f1', content_json: legacy() }));
		h.getFile.mockResolvedValue({ id: 'f1', key_version: null, parent_id: null });
		const remember = vi.fn();
		h.keys.generateNodeKey.mockResolvedValue({ key: {}, tree_row: ROW, remember });
		h.api.rekeyDocument.mockResolvedValue({ key_version: 1 });

		await docsStore.openDocument('a');
		expect(docsStore.openDoc?.content_json).toEqual(legacyBody);
		await flush();

		const [docId, content, row] = h.api.rekeyDocument.mock.calls[0];
		expect(docId).toBe('a');
		expect(content._encrypted.startsWith('[FARAL_DOC_FEK]f1:1:')).toBe(true);
		expect(row).toEqual(ROW);
		expect(remember).toHaveBeenCalled();

		await docsStore.saveContent({ type: 'doc', content: [] });
		expect(
			h.api.updateDocumentContent.mock.calls
				.at(-1)![1]
				._encrypted.startsWith('[FARAL_DOC_FEK]f1:1:')
		).toBe(true);
	});

	it('re-saves content still on the per-user key when the file already has its key', async () => {
		h.api.getDocument.mockResolvedValue(doc('a', { file_id: 'f1', content_json: legacy() }));
		h.getFile.mockResolvedValue({ id: 'f1', key_version: 1, tree_key: ROW });
		await docsStore.openDocument('a');
		await flush();
		expect(h.api.rekeyDocument).not.toHaveBeenCalled();
		expect(
			h.api.updateDocumentContent.mock.calls[0][1]._encrypted.startsWith('[FARAL_DOC_FEK]f1:1:')
		).toBe(true);
		expect(h.registered.get('a')).toMatchObject({ id: 'f1' });
	});

	// Another tab moved it first: its key won, and this tab saves with it from now on.
	it('takes the winner key when another tab moved the document first', async () => {
		h.api.getDocument.mockResolvedValue(doc('a', { file_id: 'f1', content_json: legacy() }));
		h.getFile.mockResolvedValueOnce({ id: 'f1', key_version: null }).mockResolvedValueOnce({
			id: 'f1',
			key_version: 1,
			tree_key: { ...ROW, wrapped_key: 'Ag==' }
		});
		const remember = vi.fn();
		h.keys.generateNodeKey.mockResolvedValue({ key: {}, tree_row: ROW, remember });
		h.api.rekeyDocument.mockRejectedValue(new Error('already_keyed'));

		await docsStore.openDocument('a');
		await flush();
		expect(remember).not.toHaveBeenCalled();
		await docsStore.saveContent({ type: 'doc' });
		expect(
			h.api.updateDocumentContent.mock.calls
				.at(-1)![1]
				._encrypted.startsWith('[FARAL_DOC_FEK]f1:1:')
		).toBe(true);
	});

	// The server returns a document without content when its blob failed to load: moving that would
	// store an empty document over the real one.
	it('moves nothing when the content did not arrive, or is already on the file key', async () => {
		h.api.getDocument.mockResolvedValue(doc('a', { file_id: 'f1' }));
		h.getFile.mockResolvedValue({ id: 'f1', key_version: null });
		await docsStore.openDocument('a');
		h.api.getDocument.mockResolvedValue(
			doc('b', { file_id: 'f2', content_json: { _encrypted: '[FARAL_DOC_FEK]f2:1:' + btoa('{}') } })
		);
		h.getFile.mockResolvedValue({ id: 'f2', key_version: 1 });
		await docsStore.openDocument('b');
		await flush();
		expect(h.api.rekeyDocument).not.toHaveBeenCalled();
		expect(h.api.updateDocumentContent).not.toHaveBeenCalled();
	});

	it('keeps the document open when the move fails, to retry on the next open', async () => {
		h.api.getDocument.mockResolvedValue(doc('a', { file_id: 'f1', content_json: legacy() }));
		h.getFile.mockResolvedValue({ id: 'f1', key_version: null });
		h.keys.generateNodeKey.mockResolvedValue({ key: {}, tree_row: ROW, remember: vi.fn() });
		h.api.rekeyDocument.mockRejectedValue(new Error('boom'));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await docsStore.openDocument('a');
		await flush();
		warn.mockRestore();
		expect(docsStore.openDoc?.content_json).toEqual(legacyBody);
		// Still on the per-user key, which the server accepts for a file without one.
		await docsStore.saveContent({ type: 'doc' });
		expect(
			h.api.updateDocumentContent.mock.calls.at(-1)![1]._encrypted.startsWith('[FARAL_DOC_AES]')
		).toBe(true);
	});
});

describe('opening and saving', () => {
	it('decrypts content on open and encrypts it on save', async () => {
		const body = { type: 'doc', content: [{ type: 'paragraph' }] };
		h.api.getDocument.mockResolvedValue(
			doc('a', { content_json: { _encrypted: '[FARAL_DOC_AES]' + btoa(JSON.stringify(body)) } })
		);

		await docsStore.openDocument('a');
		expect(docsStore.openDoc?.content_json).toEqual(body);
		expect(docsStore.openDocId).toBe('a');

		const edited = {
			type: 'doc',
			content: [{ type: 'paragraph', content: [{ type: 'text', text: 'secret plan' }] }]
		};
		await docsStore.saveContent(edited);

		const [id, wire] = h.api.updateDocumentContent.mock.calls[0];
		expect(id).toBe('a');
		expect(JSON.stringify(wire)).not.toContain('secret plan');
		expect(docsStore.openDoc?.content_json).toEqual(edited);
		expect(docsStore.lastSavedAt).toBeInstanceOf(Date);
		expect(docsStore.saving).toBe(false);
	});

	// Regression: undecryptable content used to reach the editor as the ciphertext envelope; the
	// editor opened empty and the next autosave overwrote the document.
	it('does not open a document it cannot decrypt', async () => {
		const env = '[FARAL_DOC_AES]' + btoa('{}');
		h.tamper.add(env);
		h.api.getDocument.mockResolvedValue(doc('a', { content_json: { _encrypted: env } }));

		await docsStore.openDocument('a');

		expect(docsStore.openDoc).toBeNull();
		expect(h.toastError).toHaveBeenCalledWith('This document could not be decrypted.');
		await docsStore.saveContent({ type: 'doc', content: [] });
		expect(h.api.updateDocumentContent).not.toHaveBeenCalled();
	});

	it('opens plaintext documents from before encryption as they are', async () => {
		const body = { type: 'doc', content: [] };
		h.api.getDocument.mockResolvedValue(doc('a', { content_json: body }));
		await docsStore.openDocument('a');
		expect(docsStore.openDoc?.content_json).toEqual(body);
	});

	it('keeps the open document when a save fails, and reports the error', async () => {
		h.api.getDocument.mockResolvedValue(doc('a', { content_json: null }));
		await docsStore.openDocument('a');
		h.api.updateDocumentContent.mockRejectedValue(new Error('network down'));

		await docsStore.saveContent({ type: 'doc', content: [] });

		expect(h.toastError).toHaveBeenCalledWith('network down');
		expect(docsStore.lastSavedAt).toBeNull();
		expect(docsStore.openDoc?.id).toBe('a');
		expect(docsStore.saving).toBe(false);
	});

	it('does nothing on save when no document is open', async () => {
		await docsStore.saveContent({ type: 'doc' });
		expect(h.api.updateDocumentContent).not.toHaveBeenCalled();
	});

	it('restores the open document after a refresh, and forgets it once closed', async () => {
		h.api.getDocument.mockResolvedValue(doc('a', { content_json: null }));
		await docsStore.openDocument('a');
		expect((await freshStore()).openDocId).toBe('a');

		docsStore.closeDocument();
		expect(docsStore.openDoc).toBeNull();
		expect((await freshStore()).openDocId).toBeNull();
	});
});

describe('list, navigation and search', () => {
	it('loads the list for the chosen view and remembers the view across a refresh', async () => {
		docsStore.setActiveNav('trash');
		await flush();
		expect(h.api.listDocuments).toHaveBeenLastCalledWith({ filter: 'trash' });
		expect(docsStore.activeNav).toBe('trash');

		const reloaded = await freshStore();
		expect(reloaded.activeNav).toBe('trash');
	});

	it('shows an empty list when loading fails', async () => {
		h.api.listDocuments.mockRejectedValue(new Error('500'));
		await docsStore.loadDocuments();
		expect(docsStore.documents).toEqual([]);
		expect(docsStore.loading).toBe(false);
	});

	it('filters the list to search hits, and shows everything again when cleared', async () => {
		await docsStore.loadDocuments();
		h.search.search.mockResolvedValue([{ id: 'b' }]);

		await docsStore.search('budget');
		expect(h.search.search).toHaveBeenCalledWith('docs', 'budget');
		expect(docsStore.filteredDocuments.map((d) => d.id)).toEqual(['b']);
		expect(docsStore.isSearching).toBe(false);

		docsStore.clearSearch();
		expect(docsStore.filteredDocuments.map((d) => d.id)).toEqual(['a', 'b']);
	});

	it('ignores a blank search', async () => {
		await docsStore.search('   ');
		expect(h.search.search).not.toHaveBeenCalled();
	});

	it('indexes every readable document, skipping ones it cannot fetch', async () => {
		h.api.getDocument.mockImplementation(async (id: string) => {
			if (id === 'b') throw new Error('gone');
			return doc(id);
		});
		await docsStore.initSearchIndex();
		const loader = h.search.initDocsIndex.mock.calls[0][0];
		const docs = await loader();
		expect(docs.map((d: FaralDocument) => d.id)).toEqual(['a']);
	});
});

describe('rename, trash, restore, delete', () => {
	beforeEach(async () => {
		await docsStore.loadDocuments();
		h.api.getDocument.mockResolvedValue(doc('a', { content_json: null }));
		await docsStore.openDocument('a');
	});

	it('renames in the list and in the open document', async () => {
		h.api.renameDocument.mockResolvedValue({ status: 'ok' });
		await docsStore.renameDocument('a', 'Q3 plan');
		expect(h.api.renameDocument).toHaveBeenCalledWith('a', 'Q3 plan');
		expect(docsStore.openDoc?.title).toBe('Q3 plan');
		expect(docsStore.documents.find((d) => d.id === 'a')?.title).toBe('Q3 plan');
	});

	it('keeps the old title when the rename fails', async () => {
		h.api.renameDocument.mockRejectedValue(new Error('nope'));
		await docsStore.renameDocument('a', 'Q3 plan');
		expect(docsStore.openDoc?.title).toBe('Doc a');
	});

	it('trashing the open document closes it and drops it from search', async () => {
		h.api.trashDocument.mockResolvedValue({ status: 'ok' });
		await docsStore.trashDocument('a');
		expect(h.search.removeDocs).toHaveBeenCalledWith('docs', ['a']);
		expect(docsStore.openDoc).toBeNull();
		expect(docsStore.openDocId).toBeNull();
	});

	it('trashing another document keeps the open one', async () => {
		h.api.trashDocument.mockResolvedValue({ status: 'ok' });
		await docsStore.trashDocument('b');
		expect(docsStore.openDocId).toBe('a');
	});

	it('a failed trash keeps the document open and in search', async () => {
		h.api.trashDocument.mockRejectedValue(new Error('nope'));
		await docsStore.trashDocument('a');
		expect(h.search.removeDocs).not.toHaveBeenCalled();
		expect(docsStore.openDocId).toBe('a');
	});

	it('restores from trash and reloads the list', async () => {
		h.api.restoreDocument.mockResolvedValue({ status: 'ok' });
		h.api.listDocuments.mockClear();
		await docsStore.restoreDocument('a');
		expect(h.restoreDocumentNode).toHaveBeenCalledWith(
			'a',
			expect.any(Function),
			h.api.restoreDocument
		);
		expect(h.api.listDocuments).toHaveBeenCalled();
		// The file id comes from the document itself, only when a row is needed.
		h.api.getDocument.mockResolvedValue({ id: 'a', file_id: 'file-a' });
		const fileIdOf = h.restoreDocumentNode.mock.calls[0][1];
		expect(await fileIdOf()).toBe('file-a');
	});

	it('permanently deleting the open document closes it', async () => {
		h.api.permanentlyDeleteDocument.mockResolvedValue({ status: 'ok' });
		await docsStore.permanentlyDeleteDocument('a');
		expect(h.search.removeDocs).toHaveBeenCalledWith('docs', ['a']);
		expect(docsStore.openDoc).toBeNull();
	});
});

describe('versions', () => {
	beforeEach(async () => {
		h.api.getDocument.mockResolvedValue(doc('a', { content_json: null }));
		await docsStore.openDocument('a');
	});

	it('loads versions when the panel opens', async () => {
		h.api.listVersions.mockResolvedValue([{ id: 'v1', document_id: 'a' }]);
		docsStore.toggleVersions();
		await flush();
		expect(docsStore.versionsOpen).toBe(true);
		expect(h.api.listVersions).toHaveBeenCalledWith('a');
		expect(docsStore.versions.map((v) => v.id)).toEqual(['v1']);

		docsStore.toggleVersions();
		expect(docsStore.versionsOpen).toBe(false);
	});

	it('creates a named version and reloads the list', async () => {
		h.api.createVersion.mockResolvedValue({ id: 'v2' });
		await docsStore.createVersion('v1.0');
		expect(h.api.createVersion).toHaveBeenCalledWith('a', { name: 'v1.0' });
		expect(h.api.listVersions).toHaveBeenCalledWith('a');
	});

	it('restoring a version reopens the document with the restored content', async () => {
		const restored = { type: 'doc', content: [{ type: 'paragraph' }] };
		h.api.restoreVersion.mockResolvedValue({ status: 'ok' });
		h.api.getDocument.mockResolvedValue(
			doc('a', { content_json: { _encrypted: '[FARAL_DOC_AES]' + btoa(JSON.stringify(restored)) } })
		);

		await docsStore.restoreVersion('v1');

		expect(h.api.restoreVersion).toHaveBeenCalledWith('a', 'v1');
		expect(docsStore.openDoc?.content_json).toEqual(restored);
	});

	it('shows no versions when loading them fails', async () => {
		h.api.listVersions.mockRejectedValue(new Error('500'));
		await docsStore.loadVersions('a');
		expect(docsStore.versions).toEqual([]);
	});

	it('closing the document clears its versions', async () => {
		h.api.listVersions.mockResolvedValue([{ id: 'v1', document_id: 'a' }]);
		await docsStore.loadVersions('a');
		docsStore.closeDocument();
		expect(docsStore.versions).toEqual([]);
		expect(docsStore.versionsOpen).toBe(false);
	});
});

describe('documents shared with the caller (phase 5)', () => {
	const legacyBody = { type: 'doc', content: [] };

	// A member can read a shared document, not save it, and never moves someone else's document.
	it("opens someone else's document view-only, without moving or saving it", async () => {
		h.api.getDocument.mockResolvedValue(
			doc('a', {
				owner_id: 'owner',
				file_id: 'f1',
				content_json: { _encrypted: '[FARAL_DOC_AES]' + btoa(JSON.stringify(legacyBody)) }
			})
		);
		h.getFile.mockResolvedValue({ id: 'f1', key_version: 1, owner_id: 'owner' });
		await docsStore.openDocument('a');
		await flush();
		expect(docsStore.readOnly).toBe(true);
		expect(docsStore.openDoc?.content_json).toEqual(legacyBody);
		expect(h.api.rekeyDocument).not.toHaveBeenCalled();
		expect(h.api.updateDocumentContent).not.toHaveBeenCalled();

		await docsStore.saveContent({ type: 'doc' });
		expect(h.api.updateDocumentContent).not.toHaveBeenCalled();

		docsStore.closeDocument();
		expect(docsStore.readOnly).toBe(false);
	});

	it("opens the caller's own document editable", async () => {
		h.api.getDocument.mockResolvedValue(
			doc('a', { file_id: 'f1', content_json: { _encrypted: '[FARAL_DOC_FEK]f1:1:' + btoa('{}') } })
		);
		h.getFile.mockResolvedValue({ id: 'f1', key_version: 1 });
		await docsStore.openDocument('a');
		expect(docsStore.readOnly).toBe(false);
	});
});

describe('saving after the document got a new key', () => {
	// Someone was taken off the document (or it left a shared folder) while it was open: the
	// server refuses a save under the old key version, and the store saves again under the new one.
	it('reloads its file and saves under the new key version', async () => {
		h.api.getDocument.mockResolvedValue(
			doc('a', { file_id: 'f1', content_json: { _encrypted: '[FARAL_DOC_FEK]f1:1:' + btoa('{}') } })
		);
		h.getFile.mockResolvedValue({ id: 'f1', key_version: 1 });
		await docsStore.openDocument('a');
		h.api.updateDocumentContent
			.mockRejectedValueOnce(new Error('key_version_changed'))
			.mockResolvedValue({});
		h.refreshDocFile.mockResolvedValue({ id: 'f1', key_version: 2 });
		await docsStore.saveContent({ type: 'doc' });
		expect(h.refreshDocFile).toHaveBeenCalledWith('a');
		expect(
			h.api.updateDocumentContent.mock.calls
				.at(-1)![1]
				._encrypted.startsWith('[FARAL_DOC_FEK]f1:2:')
		).toBe(true);
		expect(h.toastError).not.toHaveBeenCalled();

		// The next save goes straight to the new version.
		await docsStore.saveContent({ type: 'doc' });
		expect(
			h.api.updateDocumentContent.mock.calls
				.at(-1)![1]
				._encrypted.startsWith('[FARAL_DOC_FEK]f1:2:')
		).toBe(true);
	});

	it('reports other failures, and one it can’t reload for', async () => {
		h.api.getDocument.mockResolvedValue(
			doc('a', { file_id: 'f1', content_json: { _encrypted: '[FARAL_DOC_FEK]f1:1:' + btoa('{}') } })
		);
		h.getFile.mockResolvedValue({ id: 'f1', key_version: 1 });
		await docsStore.openDocument('a');
		h.api.updateDocumentContent.mockRejectedValueOnce(new Error('boom'));
		await docsStore.saveContent({ type: 'doc' });
		expect(h.toastError).toHaveBeenCalledWith('boom');
		h.api.updateDocumentContent.mockRejectedValueOnce(new Error('key_version_changed'));
		h.refreshDocFile.mockResolvedValue(undefined);
		await docsStore.saveContent({ type: 'doc' });
		expect(h.toastError).toHaveBeenLastCalledWith('key_version_changed');
	});
});

describe('revisions and editors', () => {
	const fek = (v = 1) => ({ _encrypted: `[FARAL_DOC_FEK]f1:${v}:` + btoa('{}') });

	it('names the revision a save was based on, and moves on with each save', async () => {
		h.api.getDocument.mockResolvedValue(
			doc('a', { file_id: 'f1', content_json: fek(), revision: 7 })
		);
		h.getFile.mockResolvedValue({ id: 'f1', key_version: 1 });
		await docsStore.openDocument('a');
		await docsStore.saveContent({ type: 'doc' });
		expect(h.api.updateDocumentContent.mock.calls[0][2]).toBe(7);
		await docsStore.saveContent({ type: 'doc' });
		expect(h.api.updateDocumentContent.mock.calls[1][2]).toBe(8);
	});

	// Someone else saved in between: nothing more is saved until the editor chooses.
	it('stops on a newer version, says who, and can keep the editor’s version as a copy', async () => {
		h.api.getDocument.mockResolvedValue(
			doc('a', { file_id: 'f1', content_json: fek(), revision: 2, title: 'Plan' })
		);
		h.getFile.mockResolvedValue({ id: 'f1', key_version: 1 });
		await docsStore.openDocument('a');
		h.api.updateDocumentContent.mockRejectedValueOnce(new Error('doc_changed'));
		h.api.getDocument.mockResolvedValue(
			doc('a', { file_id: 'f1', content_json: fek(), revision: 3, updated_by: 'u-bob' })
		);
		const mine = { type: 'doc', content: [{ type: 'paragraph' }] };
		await docsStore.saveContent(mine);
		expect(docsStore.conflict).toEqual({ by: 'u-bob', content: mine });
		expect(h.toastError).not.toHaveBeenCalled();

		await docsStore.saveContent({ type: 'doc' });
		expect(h.api.updateDocumentContent).toHaveBeenCalledTimes(1);

		const copy = await docsStore.saveMineAsCopy();
		expect(copy?.id).toBe('new');
		const [sent] = h.api.createDocument.mock.calls.at(-1)!;
		expect(sent.title).toBe('Plan (my copy)');

		docsStore.closeDocument();
		expect(docsStore.conflict).toBeNull();
		expect(await docsStore.saveMineAsCopy()).toBeNull();
	});

	it('says nothing about who when the newer version can’t be read', async () => {
		h.api.getDocument.mockResolvedValueOnce(doc('a', { file_id: 'f1', content_json: fek() }));
		h.getFile.mockResolvedValue({ id: 'f1', key_version: 1 });
		await docsStore.openDocument('a');
		h.api.updateDocumentContent.mockRejectedValueOnce(new Error('doc_changed'));
		h.api.getDocument.mockRejectedValue(new Error('offline'));
		await docsStore.saveContent({ type: 'doc' });
		expect(docsStore.conflict?.by).toBeNull();
	});

	// Someone it is shared with to edit can save; one who may only view can't.
	it('follows what the server says the caller may do', async () => {
		h.api.getDocument.mockResolvedValue(
			doc('a', {
				owner_id: 'owner',
				file_id: 'f1',
				content_json: { _encrypted: '[FARAL_DOC_AES]' + btoa('{}') },
				can_edit: true
			})
		);
		h.getFile.mockResolvedValue({ id: 'f1', key_version: 1 });
		await docsStore.openDocument('a');
		await flush();
		expect(docsStore.readOnly).toBe(false);
		expect(h.api.rekeyDocument).not.toHaveBeenCalled();
		expect(h.api.updateDocumentContent).not.toHaveBeenCalled();
		await docsStore.saveContent({ type: 'doc' });
		expect(h.api.updateDocumentContent).toHaveBeenCalledTimes(1);

		h.api.getDocument.mockResolvedValue(
			doc('a', { file_id: 'f1', content_json: fek(), can_edit: false })
		);
		await docsStore.openDocument('a');
		expect(docsStore.readOnly).toBe(true);
	});

	// The background move of a legacy document saves too: the next save is based on what it saved.
	it('waits for the move to the file key and saves on from its revision', async () => {
		h.api.getDocument.mockResolvedValue(
			doc('a', {
				file_id: 'f1',
				content_json: { _encrypted: '[FARAL_DOC_AES]' + btoa('{}') },
				revision: 4
			})
		);
		h.getFile.mockResolvedValue({ id: 'f1', key_version: 1 });
		await docsStore.openDocument('a');
		await docsStore.saveContent({ type: 'doc' });
		expect(h.api.updateDocumentContent.mock.calls.map((c: unknown[]) => c[2])).toEqual([4, 5]);
	});

	it('creates a document in a folder, with its key under the folder’s', async () => {
		await docsStore.createDocument('In the folder', false, 'document', undefined, 'folder-1');
		expect(h.keys.folderPlacement).toHaveBeenLastCalledWith('folder-1');
		expect(h.api.createDocument.mock.calls.at(-1)![1]).toMatchObject({ parent_id: 'folder-1' });
		await docsStore.createSpreadsheet('Sheet', 'folder-2');
		expect(h.api.createDocument.mock.calls.at(-1)![1]).toMatchObject({ parent_id: 'folder-2' });
	});
});

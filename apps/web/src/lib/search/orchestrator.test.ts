import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MiniSearch from 'minisearch';
import type { DriveItem, Email, FaralDocument } from '$lib/api/types.js';
import type { WorkerInMessage } from './protocol.js';
import { schemas } from './schemas.js';

// The orchestrator runs on the main thread: it fetches and decrypts the stored snapshot,
// feeds the Worker, answers search calls and persists snapshots. Here the Worker is the
// real worker module running in-process behind a stand-in Worker class, so the message
// protocol between the two is exercised for real. Network and blob crypto are stand-ins
// (the crypto has its own tests).

const h = vi.hoisted(() => ({
	authFetch: vi.fn(),
	encryptIndexBlob: vi.fn(),
	decryptIndexBlob: vi.fn()
}));

vi.mock('$lib/api/client.js', () => ({ authFetch: h.authFetch }));
vi.mock('$lib/config.js', () => ({ API_URL: '' }));
vi.mock('./crypto.js', () => ({
	encryptIndexBlob: h.encryptIndexBlob,
	decryptIndexBlob: h.decryptIndexBlob
}));
vi.mock('./extract.js', () => ({
	OWN_MAILBOX: { account: null, keys: async () => [] },
	emailToSearchEntry: vi.fn(async (e: Email) => ({
		doc: {
			id: e.id,
			subject: e.subject ?? '',
			from: '',
			to: '',
			body: `body of ${e.id}`
		},
		body: 'decrypted'
	}))
}));
vi.mock('./extract-docs.js', () => ({
	docToSearchDoc: vi.fn(async (d: FaralDocument) => ({ id: d.id, title: d.title, content: '' }))
}));

// --- In-process Worker running the real worker module ---

type Handler = (e: { data: WorkerInMessage }) => void;

class FakeWorker {
	static instances: FakeWorker[] = [];
	static handler: Handler | null = null;

	onmessage: ((e: MessageEvent) => void) | null = null;
	onerror: ((e: unknown) => void) | null = null;
	posted: WorkerInMessage[] = [];
	terminated = false;
	private loaded: Promise<void>;

	constructor() {
		FakeWorker.instances.push(this);
		const scope = {
			onmessage: null as Handler | null,
			postMessage: (data: unknown) =>
				queueMicrotask(() => {
					if (!this.terminated) this.onmessage?.({ data } as MessageEvent);
				})
		};
		(globalThis as unknown as { self: unknown }).self = scope;
		this.loaded = FakeWorker.handler
			? Promise.resolve()
			: import('./worker.js').then(() => {
					FakeWorker.handler = scope.onmessage;
				});
	}

	postMessage(msg: WorkerInMessage) {
		this.posted.push(msg);
		void this.loaded.then(() => {
			if (!this.terminated) FakeWorker.handler!({ data: msg });
		});
	}

	terminate() {
		this.terminated = true;
	}

	types(): string[] {
		return this.posted.map((m) => m.type);
	}
}

type Orchestrator = typeof import('./orchestrator.js');
let orch: Orchestrator;

beforeEach(async () => {
	vi.resetModules();
	FakeWorker.instances = [];
	FakeWorker.handler = null;
	vi.stubGlobal('Worker', FakeWorker);
	vi.spyOn(console, 'debug').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'error').mockImplementation(() => {});

	h.authFetch.mockReset();
	h.encryptIndexBlob
		.mockReset()
		.mockImplementation(
			async (serialized: string, cursor: string) =>
				new TextEncoder().encode(`enc(${cursor}|${serialized.length})`).buffer
		);
	h.decryptIndexBlob.mockReset();
	vi.mocked((await import('./extract.js')).emailToSearchEntry).mockClear();
	orch = await import('./orchestrator.js');
});

afterEach(() => {
	orch.destroy();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function worker(): FakeWorker {
	const w = FakeWorker.instances.at(-1);
	if (!w) throw new Error('no worker started');
	return w;
}

/** Let queued Worker messages and promise chains run. */
async function settle(rounds = 20) {
	for (let i = 0; i < rounds; i++) await new Promise((r) => setTimeout(r, 0));
}

function mkEmail(id: string, subject = `subject ${id}`): Email {
	return { id, subject } as unknown as Email;
}

async function* pages(...batches: Email[][]) {
	for (const emails of batches) yield { emails, total: 0 };
}

/** A real MiniSearch snapshot of the given mail docs, as a stored blob would contain. */
function snapshotOf(ids: string[]): string {
	const ms = new MiniSearch({ fields: schemas.mail.fields, storeFields: schemas.mail.storeFields });
	ms.addAll(
		ids.map((id) => ({ id, subject: `subject ${id}`, from: '', to: '', body: `body of ${id}` }))
	);
	return JSON.stringify(ms.toJSON());
}

function storedBlob() {
	h.authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
		if (!init?.method) return new Response(new Uint8Array([1, 2, 3]));
		return new Response('{"status":"ok"}');
	});
}

function noStoredBlob() {
	h.authFetch.mockImplementation(async (_url: string, init?: RequestInit) =>
		init?.method === 'PUT' ? new Response('{"status":"ok"}') : new Response('', { status: 404 })
	);
}

function uploads() {
	return h.authFetch.mock.calls.filter(
		([, init]) => (init as RequestInit | undefined)?.method === 'PUT'
	);
}

// --- Mail: full build ---

describe('initMailIndex without a stored snapshot', () => {
	it('builds the index from every page, reports progress, and persists a snapshot', async () => {
		noStoredBlob();
		const states: Array<{ ready: boolean; indexing: boolean; count: number }> = [];
		orch.searchState.onStateChange(() =>
			states.push({
				ready: orch.searchState.ready,
				indexing: orch.searchState.indexing,
				count: orch.searchState.indexedCount
			})
		);

		await orch.initMailIndex(
			pages([mkEmail('e1'), mkEmail('e2')], [mkEmail('e3', 'Invoice March')])
		);

		expect(states[0]).toEqual({ ready: false, indexing: true, count: 0 });
		expect(orch.searchState.ready).toBe(true);
		expect(orch.searchState.indexing).toBe(false);
		expect(orch.searchState.indexedCount).toBe(3);
		expect(h.authFetch).toHaveBeenCalledWith('/api/search/indexes/mail');

		await settle();
		expect(await orch.search('mail', 'invoice')).toEqual([expect.objectContaining({ id: 'e3' })]);

		// The initial snapshot is encrypted and uploaded as an opaque blob.
		expect(h.encryptIndexBlob).toHaveBeenCalledTimes(1);
		const [serialized, cursor] = h.encryptIndexBlob.mock.calls[0];
		expect(JSON.parse(serialized).documentCount).toBe(3);
		expect(cursor).toBe('');
		const [[url, init]] = uploads();
		expect(url).toBe('/api/search/indexes/mail');
		expect(init).toMatchObject({
			method: 'PUT',
			headers: { 'Content-Type': 'application/octet-stream' }
		});
		expect(new TextDecoder().decode((init as RequestInit).body as ArrayBuffer)).toMatch(/^enc\(/);
	});

	it('tracks the mailbox total reported by the pages', async () => {
		noStoredBlob();
		async function* withTotal() {
			yield { emails: [mkEmail('e1')], total: 2 };
			yield { emails: [mkEmail('e2')], total: 2 };
		}
		await orch.initMailIndex(withTotal());
		expect(orch.searchState.indexTotal).toBe(2);
	});

	it('falls back to a full build when the stored snapshot cannot be fetched', async () => {
		h.authFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
			if (init?.method === 'PUT') return new Response('{}');
			throw new TypeError('network down');
		});
		await orch.initMailIndex(pages([mkEmail('e1')]));
		expect(worker().types()).toContain('index');
		expect(orch.searchState.indexedCount).toBe(1);
	});

	it('falls back to a full build on a server error', async () => {
		h.authFetch.mockImplementation(async (_url: string, init?: RequestInit) =>
			init?.method === 'PUT' ? new Response('{}') : new Response('', { status: 503 })
		);
		await orch.initMailIndex(pages([mkEmail('e1')]));
		expect(h.decryptIndexBlob).not.toHaveBeenCalled();
		expect(worker().types()).toContain('index');
	});
});

// --- Mail: hydrate + catch-up ---

describe('initMailIndex with a stored snapshot', () => {
	it('hydrates, then indexes only the mail that arrived since the snapshot', async () => {
		storedBlob();
		h.decryptIndexBlob.mockResolvedValue({ cursor: 'c-1', serialized: snapshotOf(['e1', 'e2']) });

		await orch.initMailIndex(pages([mkEmail('e4'), mkEmail('e3'), mkEmail('e2')], [mkEmail('e1')]));
		await settle();

		const w = worker();
		expect(w.posted[0]).toMatchObject({ type: 'hydrate', index: 'mail', cursor: 'c-1' });
		const indexed = w.posted.filter((m) => m.type === 'index');
		expect(indexed).toHaveLength(1);
		expect(indexed[0]).toMatchObject({ docs: [{ id: 'e4' }, { id: 'e3' }] });

		expect(orch.searchState.ready).toBe(true);
		// The Worker's count, not the hydrated count plus the catch-up counted twice.
		expect(orch.searchState.indexedCount).toBe(4);
		// Only the new mail is decrypted; paging stops at the first fully indexed page.
		const { emailToSearchEntry } = await import('./extract.js');
		expect(vi.mocked(emailToSearchEntry).mock.calls.map(([e]) => e.id)).toEqual(['e4', 'e3']);
		// The catch-up is persisted.
		expect(uploads()).toHaveLength(1);
		expect((await orch.search('mail', 'e3')).map((x) => x.id)).toContain('e3');
	});

	it('does not re-upload when nothing new arrived', async () => {
		storedBlob();
		h.decryptIndexBlob.mockResolvedValue({ cursor: '', serialized: snapshotOf(['e1']) });

		await orch.initMailIndex(pages([mkEmail('e1')]));
		await settle();

		expect(worker().types()).not.toContain('index');
		expect(uploads()).toHaveLength(0);
		expect(orch.searchState.indexedCount).toBe(1);
	});

	it('rebuilds from scratch when the snapshot is from another schema version', async () => {
		storedBlob();
		h.decryptIndexBlob.mockResolvedValue(null);

		await orch.initMailIndex(pages([mkEmail('e1')]));

		expect(worker().types()).not.toContain('hydrate');
		expect(worker().types()).toContain('index');
	});

	it('rebuilds from scratch when the snapshot cannot be decrypted', async () => {
		storedBlob();
		h.decryptIndexBlob.mockRejectedValue(new Error('OperationError'));

		await orch.initMailIndex(pages([mkEmail('e1')]));

		expect(worker().types()).not.toContain('hydrate');
		expect(orch.searchState.indexedCount).toBe(1);
	});

	it('keeps search working when the catch-up fails', async () => {
		storedBlob();
		h.decryptIndexBlob.mockResolvedValue({ cursor: '', serialized: snapshotOf(['e1']) });
		async function* broken(): AsyncGenerator<{ emails: Email[]; total: number }> {
			throw new Error('JMAP down');
		}

		await orch.initMailIndex(broken());
		await settle();

		expect(orch.searchState.ready).toBe(true);
		expect((await orch.search('mail', 'subject')).map((x) => x.id)).toEqual(['e1']);
	});
});

describe('rebuildMailIndex', () => {
	it('drops the old index before building a new one', async () => {
		noStoredBlob();
		await orch.initMailIndex(pages([mkEmail('old', 'Stale entry')]));
		await settle();

		await orch.rebuildMailIndex(pages([mkEmail('new', 'Fresh entry')]));
		await settle();

		const types = worker().types();
		expect(types.lastIndexOf('destroy')).toBeGreaterThan(types.indexOf('index'));
		expect(await orch.search('mail', 'stale')).toEqual([]);
		expect((await orch.search('mail', 'fresh')).map((x) => x.id)).toEqual(['new']);
		expect(orch.searchState.indexedCount).toBe(1);
		expect(uploads()).toHaveLength(2);
	});
});

// --- Docs and Drive ---

function mkDoc(id: string, title: string): FaralDocument {
	return { id, title } as FaralDocument;
}

function mkItem(id: string, name: string, isFolder = false): DriveItem {
	return { id, name, is_folder: isFolder } as DriveItem;
}

describe('initDocsIndex', () => {
	it('builds from every document when nothing is stored', async () => {
		noStoredBlob();
		const fetchAll = vi.fn(async () => [mkDoc('d1', 'Roadmap 2027'), mkDoc('d2', 'Hiring plan')]);

		await orch.initDocsIndex(fetchAll);
		await settle();

		expect(fetchAll).toHaveBeenCalledTimes(1);
		expect((await orch.search('docs', 'roadmap')).map((x) => x.id)).toEqual(['d1']);
		expect(uploads().map(([url]) => url)).toEqual(['/api/search/indexes/docs']);
	});

	it('hydrates the stored snapshot without fetching every document', async () => {
		storedBlob();
		const ms = new MiniSearch({
			fields: schemas.docs.fields,
			storeFields: schemas.docs.storeFields
		});
		ms.add({ id: 'd9', title: 'Board minutes', content: '' });
		h.decryptIndexBlob.mockResolvedValue({ cursor: '', serialized: JSON.stringify(ms.toJSON()) });
		const fetchAll = vi.fn(async () => []);

		await orch.initDocsIndex(fetchAll);
		await settle();

		expect(fetchAll).not.toHaveBeenCalled();
		expect((await orch.search('docs', 'minutes')).map((x) => x.id)).toEqual(['d9']);
	});

	it('builds when the stored snapshot is unusable, and posts nothing to index for no documents', async () => {
		storedBlob();
		h.decryptIndexBlob.mockRejectedValue(new Error('bad blob'));

		await orch.initDocsIndex(async () => []);

		expect(worker().types()).not.toContain('index');
		expect(worker().types()).toContain('snapshot');
	});
});

describe('initDriveIndex', () => {
	it('indexes files by name and skips folders', async () => {
		noStoredBlob();
		await orch.initDriveIndex(async () => [
			mkItem('f1', 'Contract.pdf'),
			mkItem('dir', 'Contracts', true)
		]);
		await settle();

		expect((await orch.search('drive', 'contract')).map((x) => x.id)).toEqual(['f1']);
	});

	it('hydrates a stored snapshot', async () => {
		storedBlob();
		const ms = new MiniSearch({
			fields: schemas.drive.fields,
			storeFields: schemas.drive.storeFields
		});
		ms.add({ id: 'f7', name: 'Payslip.pdf', content: '' });
		h.decryptIndexBlob.mockResolvedValue({ cursor: '', serialized: JSON.stringify(ms.toJSON()) });
		const fetchAll = vi.fn(async () => []);

		await orch.initDriveIndex(fetchAll);

		expect(fetchAll).not.toHaveBeenCalled();
		expect(worker().posted[0]).toMatchObject({ type: 'hydrate', index: 'drive' });
	});

	it('builds when the stored snapshot is unusable', async () => {
		storedBlob();
		h.decryptIndexBlob.mockResolvedValue(null);
		await orch.initDriveIndex(async () => [mkItem('f1', 'a.txt')]);
		expect(worker().types()).toContain('index');
	});
});

// --- Live updates and lookups ---

describe('indexDocs / removeDocs / getDoc', () => {
	it('applies live updates and reads stored fields back', async () => {
		orch.indexDocs('mail', [
			{ id: 'm1', subject: 'Offsite agenda', from: 'Dana', to: '', body: 'Day one' }
		]);
		await settle();
		expect(await orch.getDoc('mail', 'm1')).toEqual({
			id: 'm1',
			subject: 'Offsite agenda',
			from: 'Dana',
			body: 'Day one'
		});

		orch.removeDocs('mail', ['m1']);
		await settle();
		expect(await orch.getDoc('mail', 'm1')).toBeNull();
	});

	it('does not wake the Worker for empty batches', () => {
		orch.indexDocs('mail', []);
		orch.removeDocs('mail', []);
		expect(FakeWorker.instances).toHaveLength(0);
	});
});

describe('timeouts', () => {
	it('resolves search, getDoc and snapshot requests when the Worker never answers', async () => {
		vi.useFakeTimers();
		// A Worker that never loads: requests queue forever.
		FakeWorker.handler = () => {};

		const hits = orch.search('mail', 'anything');
		const doc = orch.getDoc('mail', 'x');
		const snap = orch.requestSnapshot('mail');

		await vi.advanceTimersByTimeAsync(2_000);
		await expect(snap).resolves.toBeUndefined();
		await vi.advanceTimersByTimeAsync(3_000);
		await expect(hits).resolves.toEqual([]);
		await expect(doc).resolves.toBeNull();
	});
});

// --- Persistence ---

describe('snapshots', () => {
	it('snapshots every active index on the five-minute timer, only when changed', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		noStoredBlob();
		await orch.initMailIndex(pages([mkEmail('e1')]));
		await settle();
		expect(uploads()).toHaveLength(1);

		vi.advanceTimersByTime(5 * 60 * 1000);
		await settle();
		expect(uploads()).toHaveLength(1); // nothing changed

		orch.indexDocs('mail', [{ id: 'e2', subject: 'new', from: '', to: '', body: '' }]);
		vi.advanceTimersByTime(5 * 60 * 1000);
		await settle();
		expect(uploads()).toHaveLength(2);
	});

	it('logs a failed upload as a failure and retries on the next tick', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		let fail = true;
		h.authFetch.mockImplementation(async (_url: string, init?: RequestInit) => {
			if (init?.method !== 'PUT') return new Response('', { status: 404 });
			return fail ? new Response('{"error":"upload failed"}', { status: 500 }) : new Response('{}');
		});

		await orch.initMailIndex(pages([mkEmail('e1')]));
		await settle();

		expect(console.error).toHaveBeenCalledWith(
			'[search] snapshot upload failed:',
			expect.any(Error)
		);
		expect(console.debug).not.toHaveBeenCalledWith(expect.stringContaining('snapshot saved'));
		expect(worker().types()).toContain('markDirty');

		// The index did not change, but the stored copy is stale: the next tick uploads again.
		fail = false;
		vi.advanceTimersByTime(5 * 60 * 1000);
		await settle();
		expect(uploads()).toHaveLength(2);
		expect(console.debug).toHaveBeenCalledWith(expect.stringContaining('mail snapshot saved'));
	});

	it('flushes snapshots when the page is hidden or unloaded', async () => {
		const listeners: Record<string, () => void> = {};
		const doc = { visibilityState: 'visible' };
		vi.stubGlobal('window', {
			addEventListener: (ev: string, fn: () => void) => (listeners[ev] = fn)
		});
		vi.stubGlobal('document', doc);
		noStoredBlob();

		await orch.initMailIndex(pages([mkEmail('e1')]));
		await settle();
		const snapshotsBefore = worker()
			.types()
			.filter((t) => t === 'snapshot').length;

		listeners.visibilitychange();
		expect(
			worker()
				.types()
				.filter((t) => t === 'snapshot')
		).toHaveLength(snapshotsBefore);
		doc.visibilityState = 'hidden';
		listeners.visibilitychange();
		listeners.beforeunload();
		expect(
			worker()
				.types()
				.filter((t) => t === 'snapshot')
		).toHaveLength(snapshotsBefore + 2);
	});
});

// --- Worker events ---

describe('worker events', () => {
	it('logs Worker-side errors without breaking the index', async () => {
		storedBlob();
		h.decryptIndexBlob.mockResolvedValue({ cursor: '', serialized: '{corrupt' });

		await orch.initMailIndex(pages());
		await settle();

		expect(console.error).toHaveBeenCalledWith(expect.stringContaining('Worker error in hydrate'));
	});

	it('wires the Worker error handler', async () => {
		orch.indexDocs('mail', [{ id: 'x', subject: '', from: '', to: '', body: '' }]);
		worker().onerror?.(new Error('boom'));
		expect(console.error).toHaveBeenCalledWith('[search] Worker error:', expect.any(Error));
	});
});

// --- Logout ---

describe('destroy', () => {
	it('drops every index, stops the Worker and resets the state', async () => {
		noStoredBlob();
		await orch.initMailIndex(pages([mkEmail('e1')]));
		orch.indexDocs('docs', [{ id: 'd1', title: 't', content: '' }]);
		await settle();
		const w = worker();

		orch.destroy();

		expect(w.terminated).toBe(true);
		expect(w.posted.filter((m) => m.type === 'destroy').map((m) => m.index)).toEqual(['mail']);
		expect(orch.searchState).toMatchObject({
			ready: false,
			indexing: false,
			indexedCount: 0,
			indexTotal: 0
		});
	});

	it('settles requests that are still waiting on the Worker', async () => {
		FakeWorker.handler = () => {}; // the Worker never answers
		const hits = orch.search('mail', 'q');
		const doc = orch.getDoc('mail', 'id');
		const snap = orch.requestSnapshot('mail');

		orch.destroy();

		// Without settling on destroy these would never resolve: their timeouts only
		// resolve entries that are still pending.
		await expect(hits).resolves.toEqual([]);
		await expect(doc).resolves.toBeNull();
		await expect(snap).resolves.toBeUndefined();
	});

	it('starts a fresh Worker for the next session', async () => {
		orch.indexDocs('mail', [{ id: 'x', subject: '', from: '', to: '', body: '' }]);
		orch.destroy();
		orch.indexDocs('mail', [{ id: 'y', subject: '', from: '', to: '', body: '' }]);
		expect(FakeWorker.instances).toHaveLength(2);
	});
});

// --- One index per mailbox ---

describe('mail indexes per mailbox', () => {
	const shared = { account: 'res-1', keys: async () => [] };

	it('builds another mailbox’s index in memory, apart from the user’s own', async () => {
		noStoredBlob();
		await orch.initMailIndex(pages([mkEmail('s1', 'Shared budget')]), {
			index: 'mail:res-1',
			source: shared
		});
		await settle();

		// Nothing is fetched from or saved to the server for it.
		expect(h.authFetch).not.toHaveBeenCalled();
		const { emailToSearchEntry } = await import('./extract.js');
		expect(vi.mocked(emailToSearchEntry).mock.calls[0][1]).toBe(shared);
		expect((await orch.search('mail:res-1', 'budget')).map((hit) => hit.id)).toEqual(['s1']);
		expect(await orch.search('mail', 'budget')).toEqual([]);
	});

	it('keeps each mailbox’s progress apart and reports the one on screen', async () => {
		noStoredBlob();
		await orch.initMailIndex(pages([mkEmail('e1'), mkEmail('e2')]));
		await orch.initMailIndex(pages([mkEmail('s1')]), { index: 'mail:res-1', source: shared });
		await settle();

		orch.setActiveMailIndex('mail:res-1');
		expect(orch.searchState.indexedCount).toBe(1);
		expect(orch.searchState.ready).toBe(true);
		orch.setActiveMailIndex('mail:res-2');
		expect(orch.searchState.ready).toBe(false);
		expect(orch.hasMailIndex('mail:res-2')).toBe(false);
		orch.setActiveMailIndex('mail');
		expect(orch.searchState.indexedCount).toBe(2);
	});

	it('drops the work of a build whose index was dropped while it ran', async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		async function* slowPages() {
			await gate;
			yield { emails: [mkEmail('s1', 'Late arrival')], total: 0 };
		}

		const build = orch.initMailIndex(slowPages(), { index: 'mail:res-1', source: shared });
		await settle();
		orch.dropMailIndex('mail:res-1');
		release();
		await build;
		await settle();

		expect(orch.hasMailIndex('mail:res-1')).toBe(false);
		expect(await orch.search('mail:res-1', 'late')).toEqual([]);
	});

	it('empties the index and says why when the feed turns out to be for another account', async () => {
		const { FeedAccountMismatchError } = await import('./mail-feed.js');
		async function* wrongAccount() {
			yield { emails: [mkEmail('s1', 'Leaked personal mail')], total: 0 };
			throw new FeedAccountMismatchError('res-1');
		}

		orch.setActiveMailIndex('mail:res-1');
		await expect(
			orch.initMailIndex(wrongAccount(), { index: 'mail:res-1', source: shared })
		).rejects.toBeInstanceOf(FeedAccountMismatchError);
		await settle();

		expect(orch.searchState.error).toMatch(/unavailable/);
		expect(orch.searchState.ready).toBe(false);
		expect(orch.searchState.indexing).toBe(false);
		expect(await orch.search('mail:res-1', 'leaked')).toEqual([]);
	});

	it('never saves another mailbox’s index', async () => {
		noStoredBlob();
		await orch.initMailIndex(pages([mkEmail('s1')]), { index: 'mail:res-1', source: shared });
		await orch.requestSnapshot('mail:res-1');
		await settle();

		expect(
			worker().posted.filter((m) => m.type === 'snapshot' && m.index === 'mail:res-1')
		).toEqual([]);
		expect(uploads()).toEqual([]);
	});

	it('lists and drops the other mailboxes’ indexes, leaving the user’s own', async () => {
		noStoredBlob();
		await orch.initMailIndex(pages([mkEmail('e1')]));
		await orch.initMailIndex(pages([mkEmail('s1')]), { index: 'mail:res-1', source: shared });
		expect(orch.otherMailIndexes()).toEqual(['mail:res-1']);

		for (const index of orch.otherMailIndexes()) orch.dropMailIndex(index);
		await settle();

		expect(orch.otherMailIndexes()).toEqual([]);
		expect(orch.hasMailIndex('mail')).toBe(true);
		expect(worker().posted.some((m) => m.type === 'destroy' && m.index === 'mail:res-1')).toBe(
			true
		);
	});

	it('does not mark mail search ready when another kind of index is ready', async () => {
		storedBlob();
		const ms = new MiniSearch({
			fields: schemas.docs.fields,
			storeFields: schemas.docs.storeFields
		});
		h.decryptIndexBlob.mockResolvedValue({ serialized: JSON.stringify(ms.toJSON()), cursor: '' });

		await orch.initDocsIndex(async () => []);
		await settle();

		expect(orch.searchState.ready).toBe(false);
	});
});

// --- Shared snapshot of a shared mailbox ---

describe('shared mailbox snapshot', () => {
	const PATH = '/api/search/shared-mailboxes/res-1/snapshot';
	type Keyring = { version: number; key: import('openpgp').PrivateKey }[];
	let keyring: Keyring;

	beforeEach(async () => {
		const { generateKey } = await import('openpgp');
		const { privateKey } = await generateKey({
			type: 'ecc',
			curve: 'curve25519Legacy',
			userIDs: [{ email: 'support@resource.test' }],
			format: 'object'
		});
		keyring = [{ version: 1, key: privateKey }];
	});

	const source = () => ({
		account: 'res-1',
		keys: async () => keyring.map((k) => k.key),
		keyring: async () => keyring
	});

	/** The API's compare-and-swap rules over one stored snapshot, with switchable failures. */
	function sharedServer(initial?: { revision: number; bytes: Uint8Array }) {
		const server = {
			revision: initial?.revision ?? 0,
			bytes: initial?.bytes ?? (null as Uint8Array | null),
			puts: [] as string[],
			refuseSize: false,
			getStatus: 0,
			putStatus: 0,
			noEtag: false,
			/** Another member saves first every time. */
			alwaysStale: false,
			/** Called between receiving a save and answering it. */
			onPut: null as null | (() => Promise<void>)
		};
		h.authFetch.mockImplementation(async (url: string, init?: RequestInit) => {
			if (url !== PATH) return new Response('', { status: 404 });
			const etag = (): Record<string, string> =>
				server.noEtag ? {} : { ETag: `"${server.revision}"` };
			if (!init?.method) {
				if (server.getStatus) return new Response('', { status: server.getStatus });
				if (!server.bytes) return new Response('', { status: 404 });
				return new Response(server.bytes as BodyInit, { headers: etag() });
			}
			const headers = init.headers as Record<string, string>;
			server.puts.push(headers['If-Match'] ?? `none-match ${headers['If-None-Match']}`);
			if (server.onPut) await server.onPut();
			if (server.putStatus) return new Response('', { status: server.putStatus });
			if (server.refuseSize) return new Response('', { status: 413 });
			if (server.alwaysStale) {
				server.revision += 1;
				return new Response('', { status: 412 });
			}
			const fresh = headers['If-None-Match'] === '*';
			if (fresh ? server.bytes !== null : headers['If-Match'] !== `"${server.revision}"`) {
				return new Response('', { status: 412 });
			}
			server.revision += 1;
			server.bytes = init.body as Uint8Array;
			return new Response(JSON.stringify({ revision: server.revision }), { headers: etag() });
		});
		return server;
	}

	async function sealed(build: (c: import('./shared-snapshot.js').SnapshotContent) => void) {
		const snap = await import('./shared-snapshot.js');
		const content = snap.emptySnapshot('res-1');
		build(content);
		return snap.sealSnapshot(content, 'res-1', keyring[0]);
	}

	async function stored(server: { bytes: Uint8Array | null }) {
		const snap = await import('./shared-snapshot.js');
		return snap.openSnapshot(server.bytes!, 'res-1', keyring);
	}

	function entry(subject: string) {
		return {
			rev: 1,
			x: 1,
			body: 'decrypted' as const,
			doc: { subject, from: '', to: '', body: '' }
		};
	}

	it('is searchable from the members’ snapshot before the feed is read, then catches up and saves', async () => {
		const server = sharedServer({
			revision: 3,
			bytes: await sealed((c) => (c.entries.old = entry('Quarterly figures')))
		});
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		async function* feed() {
			await gate;
			yield {
				emails: [mkEmail('new', 'Fresh arrival'), mkEmail('old', 'Quarterly figures')],
				total: 0
			};
		}

		await orch.initMailIndex(feed(), { index: 'mail:res-1', source: source() });
		await settle();
		expect((await orch.search('mail:res-1', 'quarterly')).map((hit) => hit.id)).toEqual(['old']);

		release();
		await settle(60);

		expect((await orch.search('mail:res-1', 'fresh')).map((hit) => hit.id)).toEqual(['new']);
		expect(server.puts).toEqual(['"3"']);
		expect(Object.keys((await stored(server)).entries).sort()).toEqual(['new', 'old']);
	});

	it('builds from the feed when no member has saved one, leaving drafts out', async () => {
		const server = sharedServer();
		const draft = { ...mkEmail('d1', 'Unsent draft'), keywords: { $draft: true } } as Email;

		await orch.initMailIndex(pages([mkEmail('e1', 'Invoice'), draft]), {
			index: 'mail:res-1',
			source: source()
		});
		await settle(60);

		expect(server.puts).toEqual(['none-match *']);
		expect(Object.keys((await stored(server)).entries)).toEqual(['e1']);
		expect(await orch.search('mail:res-1', 'unsent')).toEqual([]);
	});

	it('merges a save that lost to another member’s, then saves the union', async () => {
		const server = sharedServer({
			revision: 1,
			bytes: await sealed((c) => (c.entries.a = entry('Alpha report')))
		});
		await orch.initMailIndex(pages([mkEmail('a', 'Alpha report')]), {
			index: 'mail:res-1',
			source: source()
		});
		await settle(60);
		expect(server.puts).toEqual([]);

		// Another member deletes `a` and adds `b` while this one adds `c`.
		server.revision = 2;
		const deletedAt = Date.now();
		server.bytes = await sealed((c) => {
			c.tombstones.a = deletedAt;
			c.entries.b = entry('Bravo memo');
		});
		orch.indexMailEntries('mail:res-1', [
			{ doc: { id: 'c', subject: 'Charlie note', from: '', to: '', body: '' }, body: 'plain' }
		]);
		await orch.saveSharedSnapshot('mail:res-1');
		await settle();

		expect(server.puts).toEqual(['"1"', '"2"']);
		const union = await stored(server);
		expect(Object.keys(union.entries).sort()).toEqual(['b', 'c']);
		expect(union.tombstones.a).toBe(deletedAt);
		expect(await orch.search('mail:res-1', 'alpha')).toEqual([]);
		expect((await orch.search('mail:res-1', 'bravo')).map((hit) => hit.id)).toEqual(['b']);
	});

	it('records a deletion so no member finds the email again', async () => {
		const server = sharedServer({
			revision: 1,
			bytes: await sealed((c) => (c.entries.x = entry('Old thread')))
		});
		await orch.initMailIndex(pages([mkEmail('x', 'Old thread')]), {
			index: 'mail:res-1',
			source: source()
		});
		await settle(60);

		orch.removeMail('mail:res-1', ['x']);
		await orch.saveSharedSnapshot('mail:res-1');

		const after = await stored(server);
		expect(after.entries.x).toBeUndefined();
		expect(after.tombstones.x).toBeGreaterThan(0);
		expect(await orch.search('mail:res-1', 'thread')).toEqual([]);
	});

	it('replaces a snapshot this member cannot read', async () => {
		const server = sharedServer({ revision: 5, bytes: new Uint8Array([1, 2, 3, 4]) });
		await orch.initMailIndex(pages([mkEmail('e1', 'Readable now')]), {
			index: 'mail:res-1',
			source: source()
		});
		await settle(60);

		expect(server.puts).toEqual(['"5"']);
		expect(Object.keys((await stored(server)).entries)).toEqual(['e1']);
	});

	it('stops saving when the server refuses the size, and keeps searching locally', async () => {
		const server = sharedServer();
		server.refuseSize = true;
		await orch.initMailIndex(pages([mkEmail('e1', 'Large mailbox')]), {
			index: 'mail:res-1',
			source: source()
		});
		await settle(60);
		orch.indexMailEntries('mail:res-1', [
			{ doc: { id: 'e2', subject: 'More mail', from: '', to: '', body: '' }, body: 'plain' }
		]);
		await orch.saveSharedSnapshot('mail:res-1');

		expect(server.puts).toHaveLength(1);
		expect((await orch.search('mail:res-1', 'more')).map((hit) => hit.id)).toEqual(['e2']);
	});

	it('forgets the shared snapshot when the index is dropped', async () => {
		const server = sharedServer();
		await orch.initMailIndex(pages([mkEmail('e1', 'Before')]), {
			index: 'mail:res-1',
			source: source()
		});
		await settle(60);
		const puts = server.puts.length;

		orch.dropMailIndex('mail:res-1');
		orch.indexMailEntries('mail:res-1', [
			{ doc: { id: 'e2', subject: 'After', from: '', to: '', body: '' }, body: 'plain' }
		]);
		await orch.saveSharedSnapshot('mail:res-1');

		expect(server.puts).toHaveLength(puts);
	});

	function addMail(id: string, subject: string) {
		orch.indexMailEntries('mail:res-1', [
			{ doc: { id, subject, from: '', to: '', body: '' }, body: 'plain' }
		]);
	}

	it('builds locally when the snapshot cannot be fetched, and saves once it can', async () => {
		const server = sharedServer({
			revision: 2,
			bytes: await sealed((c) => (c.entries.a = entry('Alpha')))
		});
		server.getStatus = 500;
		await orch.initMailIndex(pages([mkEmail('b', 'Bravo')]), {
			index: 'mail:res-1',
			source: source()
		});
		await settle(60);

		expect((await orch.search('mail:res-1', 'bravo')).map((hit) => hit.id)).toEqual(['b']);
		// Never having read a revision, it saves as a first save; the server holds one, so it merges.
		server.getStatus = 0;
		await orch.saveSharedSnapshot('mail:res-1');
		// The save after the build lost, and its fetch failed; this one lost too, then merged.
		expect(server.puts).toEqual(['none-match *', 'none-match *', '"2"']);
		expect(Object.keys((await stored(server)).entries).sort()).toEqual(['a', 'b']);
	});

	it('does not trust a snapshot or a save answered without a revision', async () => {
		const server = sharedServer({
			revision: 2,
			bytes: await sealed((c) => (c.entries.a = entry('Alpha')))
		});
		server.noEtag = true;
		await orch.initMailIndex(pages([mkEmail('b', 'Bravo')]), {
			index: 'mail:res-1',
			source: source()
		});
		await settle(60);

		expect(await orch.search('mail:res-1', 'alpha')).toEqual([]);
		expect(console.warn).toHaveBeenCalledWith(
			'[search] shared search snapshot not saved; retrying later:',
			expect.objectContaining({ message: expect.stringMatching(/revision/) })
		);
	});

	it('keeps changes for the next save when a save fails', async () => {
		const server = sharedServer();
		await orch.initMailIndex(pages([mkEmail('a', 'Alpha')]), {
			index: 'mail:res-1',
			source: source()
		});
		await settle(60);
		server.putStatus = 500;
		addMail('b', 'Bravo');
		await orch.saveSharedSnapshot('mail:res-1');
		expect(console.warn).toHaveBeenCalledWith(
			'[search] shared search snapshot not saved; retrying later:',
			expect.objectContaining({ message: expect.stringMatching(/HTTP 500/) })
		);

		server.putStatus = 0;
		await orch.saveSharedSnapshot('mail:res-1');
		expect(Object.keys((await stored(server)).entries).sort()).toEqual(['a', 'b']);
	});

	it('saves as the first snapshot again when the stored one disappeared', async () => {
		const server = sharedServer({
			revision: 4,
			bytes: await sealed((c) => (c.entries.a = entry('Alpha')))
		});
		await orch.initMailIndex(pages([mkEmail('a', 'Alpha')]), {
			index: 'mail:res-1',
			source: source()
		});
		await settle(60);
		server.revision = 5; // someone saved, so ours is stale…
		server.onPut = async () => {
			server.onPut = null;
			server.bytes = null; // …and then the mailbox's snapshot was deleted
		};
		addMail('b', 'Bravo');
		await orch.saveSharedSnapshot('mail:res-1');

		expect(server.puts).toEqual(['"4"', 'none-match *']);
		expect(Object.keys((await stored(server)).entries).sort()).toEqual(['a', 'b']);
	});

	it('gives up for now after losing every attempt, and tries again later', async () => {
		const server = sharedServer();
		await orch.initMailIndex(pages([mkEmail('a', 'Alpha')]), {
			index: 'mail:res-1',
			source: source()
		});
		await settle(60);
		server.bytes = await sealed((c) => (c.entries.z = entry('Zulu')));
		server.alwaysStale = true;
		addMail('b', 'Bravo');
		await orch.saveSharedSnapshot('mail:res-1');

		expect(server.puts).toHaveLength(1 + 3);
		expect(console.warn).toHaveBeenCalledWith(
			'[search] shared search snapshot kept losing to other saves; retrying later'
		);
		// What the others saved was merged in along the way.
		expect((await orch.search('mail:res-1', 'zulu')).map((hit) => hit.id)).toEqual(['z']);
	});

	it('stops a save whose index was dropped while it ran', async () => {
		const server = sharedServer();
		await orch.initMailIndex(pages([mkEmail('a', 'Alpha')]), {
			index: 'mail:res-1',
			source: source()
		});
		await settle(60);
		const saved = server.revision;
		server.onPut = async () => {
			server.onPut = null;
			orch.dropMailIndex('mail:res-1');
		};
		server.alwaysStale = true;
		addMail('b', 'Bravo');
		await orch.saveSharedSnapshot('mail:res-1');

		expect(server.puts).toHaveLength(2);
		expect(server.revision).toBe(saved + 1);
	});

	it('saves shared snapshots on the timer and when the page is hidden', async () => {
		vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
		const listeners: Record<string, () => void> = {};
		vi.stubGlobal('window', {
			addEventListener: (ev: string, fn: () => void) => (listeners[ev] = fn)
		});
		vi.stubGlobal('document', { visibilityState: 'hidden' });
		const server = sharedServer();
		await orch.initMailIndex(pages([mkEmail('a', 'Alpha')]), {
			index: 'mail:res-1',
			source: source()
		});
		await settle(60);
		const before = server.puts.length;

		addMail('b', 'Bravo');
		vi.advanceTimersByTime(5 * 60 * 1000);
		await settle(60);
		expect(server.puts.length).toBe(before + 1);

		addMail('c', 'Charlie');
		listeners.beforeunload();
		await settle(60);
		expect(server.puts.length).toBe(before + 2);
		expect(Object.keys((await stored(server)).entries).sort()).toEqual(['a', 'b', 'c']);
	});

	it('rebuilds a shared index from the feed, keeping what it knows was deleted', async () => {
		const server = sharedServer({
			revision: 1,
			bytes: await sealed((c) => {
				c.entries.a = entry('Alpha');
				c.tombstones.gone = Date.now();
			})
		});
		await orch.initMailIndex(pages([mkEmail('a', 'Alpha')]), {
			index: 'mail:res-1',
			source: source()
		});
		await settle(60);

		await orch.rebuildMailIndex(
			pages([mkEmail('a', 'Alpha'), mkEmail('gone', 'Ghost'), mkEmail('n', 'November')]),
			{
				index: 'mail:res-1',
				source: source()
			}
		);
		await settle(60);

		expect(await orch.search('mail:res-1', 'ghost')).toEqual([]);
		const after = await stored(server);
		expect(Object.keys(after.entries).sort()).toEqual(['a', 'n']);
		expect(after.tombstones.gone).toBeGreaterThan(0);
	});

	it('treats a mailbox without a versioned keyring as in-memory only', async () => {
		noStoredBlob();
		await orch.rebuildMailIndex(pages([mkEmail('s1', 'Plain')]), {
			index: 'mail:res-9',
			source: { account: 'res-9', keys: async () => [] }
		});
		await orch.saveSharedSnapshot('mail:res-9');
		expect(uploads()).toEqual([]);
		expect((await orch.search('mail:res-9', 'plain')).map((hit) => hit.id)).toEqual(['s1']);
	});

	it('ignores empty updates and records deletions only for shared mailboxes', async () => {
		noStoredBlob();
		await orch.initMailIndex(pages([mkEmail('e1', 'Own mail')]));
		await settle();
		orch.indexMailEntries('mail', []);
		orch.removeMail('mail', []);
		orch.removeMail('mail', ['e1']);
		orch.dropMailIndex('mail:never-opened');
		await settle();
		expect(await orch.search('mail', 'own')).toEqual([]);
	});

	it('reports the mailbox on screen and lets a listener stop listening', () => {
		const heard: string[] = [];
		const stop = orch.searchState.onStateChange(() => heard.push(orch.searchState.index));
		orch.setActiveMailIndex('mail:res-1');
		stop();
		orch.setActiveMailIndex('mail');
		expect(heard).toEqual(['mail:res-1']);
		expect(orch.searchState.index).toBe('mail');
	});
});

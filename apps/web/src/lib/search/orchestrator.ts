import { translate as faralTranslate } from '@faral/i18n';
// Search orchestrator — main-thread lifecycle, Worker comms, snapshot timers.

import { authFetch } from '$lib/api/client.js';
import { API_URL } from '$lib/config.js';
import { encryptIndexBlob, decryptIndexBlob } from './crypto.js';
import { reconcileIndex } from './reconcile.js';
import {
	emailToSearchEntry,
	OWN_MAILBOX,
	type MailIndexEntry,
	type MailSource
} from './extract.js';
import {
	docOf,
	emptySnapshot,
	entryFromIndex,
	liveDocs,
	mergeInto,
	openSnapshot,
	pruneTombstones,
	putEntry,
	putTombstone,
	sealSnapshot,
	type SnapshotContent
} from './shared-snapshot.js';
import { docToSearchDoc } from './extract-docs.js';
import { driveItemToSearchDoc } from './extract-drive.js';
import type { Email, FaralDocument, DriveItem } from '$lib/api/types.js';
import { accountOfMailIndex } from './protocol.js';
import type {
	IndexName,
	MailIndexName,
	WorkerInMessage,
	WorkerOutMessage,
	SnapshotDataMessage,
	SearchDoc
} from './protocol.js';

/** Index progress, for development only: a release build logs nothing about the reader's mail. */
function debug(message: string): void {
	if (import.meta.env.DEV) console.debug(message);
}

const BASE = API_URL ? `${API_URL}/api` : '/api';
const SNAPSHOT_INTERVAL = 5 * 60 * 1000; // 5 minutes

type SearchHit = { id: string; score: number; match: Record<string, string[]> };

// Pending search requests waiting for Worker response
const pendingSearches = new Map<string, (hits: SearchHit[]) => void>();

// Pending getDoc requests waiting for Worker response
const pendingGetDocs = new Map<string, (doc: Partial<SearchDoc> | null) => void>();

// Pending filterMissing requests waiting for Worker response
const pendingFilterMissing = new Map<string, (missing: string[]) => void>();

// Pending snapshot responses
const pendingSnapshots = new Map<IndexName, () => void>();

let worker: Worker | null = null;
let snapshotTimer: ReturnType<typeof setInterval> | null = null;
const activeIndexes = new Set<IndexName>();

// --- Observable state for UI ---

/**
 * One mail index per mailbox (`mail`, `mail:<resourceId>`). Each has its own progress, and a
 * generation that changes whenever the index is reset: work that finishes under an older
 * generation (a build from before a switch, a logout or a rebuild) is dropped.
 */
interface MailIndexState {
	ready: boolean;
	indexing: boolean;
	indexedCount: number;
	indexTotal: number;
	/** Why search is unavailable for this mailbox, or null. */
	error: string | null;
	generation: number;
}

const mailStates = new Map<MailIndexName, MailIndexState>();
let generationCounter = 0;
let activeMailIndex: MailIndexName = 'mail';
const stateListeners = new Set<() => void>();

function activeState(): MailIndexState | undefined {
	return mailStates.get(activeMailIndex);
}

/** Search state of the mailbox on screen, for the progress bar and the search box. */
export const searchState = {
	get index(): MailIndexName {
		return activeMailIndex;
	},
	get ready() {
		return activeState()?.ready ?? false;
	},
	get indexing() {
		return activeState()?.indexing ?? false;
	},
	get indexedCount() {
		return activeState()?.indexedCount ?? 0;
	},
	get indexTotal() {
		return activeState()?.indexTotal ?? 0;
	},
	get error() {
		return activeState()?.error ?? null;
	},
	/** Listen for changes; returns a function that stops listening. Several listeners may coexist. */
	onStateChange(cb: () => void): () => void {
		stateListeners.add(cb);
		return () => stateListeners.delete(cb);
	}
};

/** Point `searchState` at the mailbox now on screen. */
export function setActiveMailIndex(name: MailIndexName) {
	activeMailIndex = name;
	notifyUI();
}

/** Whether a mail index exists (built, building, or failed) in this session. */
export function hasMailIndex(name: MailIndexName): boolean {
	return mailStates.has(name);
}

function notifyUI() {
	for (const listener of stateListeners) listener();
}

/** Start a fresh generation for an index and return its state. */
function resetMailState(name: MailIndexName): MailIndexState {
	const state: MailIndexState = {
		ready: false,
		indexing: true,
		indexedCount: 0,
		indexTotal: 0,
		error: null,
		generation: ++generationCounter
	};
	mailStates.set(name, state);
	notifyUI();
	return state;
}

function isCurrent(name: MailIndexName, generation: number): boolean {
	return mailStates.get(name)?.generation === generation;
}

/** Only the user's own mail index is saved to the server; other mailboxes stay in memory. */
function isPersisted(index: IndexName): boolean {
	// undefined: not a mail index (docs, drive, chat). null: the user's own mailbox.
	const account = accountOfMailIndex(index);
	return account === undefined || account === null;
}

// --- Shared snapshots: one per shared mailbox, shared by its members (shared-snapshot.ts) ---

interface SharedSnapshotState {
	resourceId: string;
	source: MailSource;
	/** Every email this member knows the mailbox to hold, and every deletion it knows of. */
	content: SnapshotContent;
	/** The server revision `content` was last read or saved as; null when none was seen. */
	revision: number | null;
	/** Changed since the last save. */
	dirty: boolean;
	/** The server refused the size; local search keeps working, saving stops. */
	disabled: boolean;
	/** The save in progress, so saves of one mailbox never overlap. */
	saving: Promise<void> | null;
}

const sharedStates = new Map<MailIndexName, SharedSnapshotState>();

/** Saves that lose to another member's are merged and retried this many times in a row. */
const SHARED_SAVE_ATTEMPTS = 3;

function sharedSnapshotPath(resourceId: string): string {
	return `${BASE}/search/shared-mailboxes/${encodeURIComponent(resourceId)}/snapshot`;
}

function parseRevision(etag: string | null): number | null {
	const match = /^"(\d+)"$/.exec(etag?.trim() ?? '');
	return match ? Number(match[1]) : null;
}

type RemoteSnapshot = { status: 'none' } | { status: 'found'; revision: number; bytes: Uint8Array };

async function fetchSharedSnapshot(resourceId: string): Promise<RemoteSnapshot> {
	const res = await authFetch(sharedSnapshotPath(resourceId));
	if (res.status === 404) return { status: 'none' };
	if (!res.ok) throw new Error(`shared snapshot fetch failed: HTTP ${res.status}`);
	const revision = parseRevision(res.headers.get('ETag'));
	if (revision === null) throw new Error('shared snapshot without a revision');
	return { status: 'found', revision, bytes: new Uint8Array(await res.arrayBuffer()) };
}

type SaveResult =
	{ status: 'saved'; revision: number } | { status: 'stale' } | { status: 'too-large' };

async function putSharedSnapshot(
	resourceId: string,
	bytes: Uint8Array,
	revision: number | null
): Promise<SaveResult> {
	const headers: Record<string, string> = { 'Content-Type': 'application/octet-stream' };
	if (revision === null) headers['If-None-Match'] = '*';
	else headers['If-Match'] = `"${revision}"`;
	const res = await authFetch(sharedSnapshotPath(resourceId), {
		method: 'PUT',
		headers,
		body: bytes as BodyInit
	});
	if (res.status === 412) return { status: 'stale' };
	if (res.status === 413) return { status: 'too-large' };
	if (!res.ok) throw new Error(`shared snapshot save failed: HTTP ${res.status}`);
	const saved = parseRevision(res.headers.get('ETag'));
	if (saved === null) throw new Error('shared snapshot saved without a revision');
	return { status: 'saved', revision: saved };
}

/** Open a snapshot another member wrote, or null when this member cannot: it is replaced. */
async function openRemoteSnapshot(
	shared: SharedSnapshotState,
	bytes: Uint8Array
): Promise<SnapshotContent | null> {
	try {
		return await openSnapshot(bytes, shared.resourceId, await shared.source.keyring!());
	} catch (err) {
		console.warn('[search] shared search snapshot unreadable; it will be replaced:', err);
		return null;
	}
}

function sharedStateFor(name: MailIndexName, source: MailSource): SharedSnapshotState | null {
	const resourceId = accountOfMailIndex(name);
	if (!resourceId || !source.keyring) return null;
	let shared = sharedStates.get(name);
	if (!shared) {
		shared = {
			resourceId,
			source,
			content: emptySnapshot(resourceId),
			revision: null,
			dirty: false,
			disabled: false,
			saving: null
		};
		sharedStates.set(name, shared);
	}
	return shared;
}

/** The feed as the shared snapshot sees it: no drafts, nothing it knows was deleted. */
function sharedPages(
	pages: AsyncIterable<{ emails: Email[]; total: number }>,
	shared: SharedSnapshotState
): AsyncIterable<{ emails: Email[]; total: number }> {
	return (async function* () {
		for await (const page of pages) {
			yield {
				emails: page.emails.filter(
					(e) => !e.keywords?.$draft && !(e.id in shared.content.tombstones)
				),
				total: page.total
			};
		}
	})();
}

/**
 * Save a shared mailbox's snapshot if it changed. Compare-and-swap: a save that loses to another
 * member's fetches theirs, merges it in (updating the local index), and tries again.
 */
export function saveSharedSnapshot(name: MailIndexName): Promise<void> {
	const shared = sharedStates.get(name);
	if (!shared || shared.disabled) return Promise.resolve();
	const run = (shared.saving ?? Promise.resolve())
		.then(() => saveSharedSnapshotNow(name, shared))
		.catch((err) => {
			console.warn('[search] shared search snapshot not saved; retrying later:', err);
		});
	shared.saving = run;
	return run;
}

async function saveSharedSnapshotNow(
	name: MailIndexName,
	shared: SharedSnapshotState
): Promise<void> {
	const stillOpen = () => sharedStates.get(name) === shared;
	for (let attempt = 0; attempt < SHARED_SAVE_ATTEMPTS; attempt++) {
		if (!shared.dirty || shared.disabled || !stillOpen()) return;
		pruneTombstones(shared.content);
		// Wrapped to the newest key version this member holds: after a removal rotates the
		// key, the removed member cannot read anything saved from here on.
		const [newest] = await shared.source.keyring!();
		// Cleared before the seal so that a change made while it runs is seen afterwards. Set
		// again when the seal or the upload fails: otherwise the next save would find nothing
		// to do and these changes would never be saved.
		shared.dirty = false;
		let result: SaveResult;
		try {
			const bytes = await sealSnapshot(shared.content, shared.resourceId, newest);
			result = await putSharedSnapshot(shared.resourceId, bytes, shared.revision);
		} catch (err) {
			shared.dirty = true;
			throw err;
		}
		if (!stillOpen()) return;
		if (result.status === 'saved') {
			shared.revision = result.revision;
			continue; // saves again only if something changed meanwhile
		}
		if (result.status === 'too-large') {
			shared.disabled = true;
			console.warn(
				'[search] shared search snapshot too large to save; search keeps working locally'
			);
			return;
		}
		// Another member saved first. Take their snapshot into ours, then save the union.
		shared.dirty = true;
		const remote = await fetchSharedSnapshot(shared.resourceId);
		if (!stillOpen()) return;
		if (remote.status === 'none') {
			shared.revision = null;
			continue;
		}
		shared.revision = remote.revision;
		const theirs = await openRemoteSnapshot(shared, remote.bytes);
		if (theirs && stillOpen()) {
			const { changed, removed } = mergeInto(shared.content, theirs);
			if (removed.length > 0) postToWorker({ type: 'remove', index: name, ids: removed });
			if (changed.length > 0) {
				postToWorker({
					type: 'index',
					index: name,
					docs: changed.map((id) => docOf(id, shared.content.entries[id]))
				});
			}
		}
	}
	if (shared.dirty)
		console.warn('[search] shared search snapshot kept losing to other saves; retrying later');
}

/**
 * Index emails into a mail index. For a shared mailbox each one is also recorded in the shared
 * snapshot, unless it was deleted or a better entry is already held.
 */
export function indexMailEntries(name: MailIndexName, entries: MailIndexEntry[]) {
	if (entries.length === 0) return;
	const shared = sharedStates.get(name);
	const docs = [];
	for (const entry of entries) {
		if (!shared) {
			docs.push(entry.doc);
			continue;
		}
		if (putEntry(shared.content, entry.doc.id, entryFromIndex(entry))) {
			docs.push(docOf(entry.doc.id, shared.content.entries[entry.doc.id]));
			shared.dirty = true;
		}
	}
	if (docs.length > 0) postToWorker({ type: 'index', index: name, docs });
}

/** Remove emails from a mail index; for a shared mailbox, record the deletion for everyone. */
export function removeMail(name: MailIndexName, ids: string[]) {
	if (ids.length === 0) return;
	postToWorker({ type: 'remove', index: name, ids });
	const shared = sharedStates.get(name);
	if (!shared) return;
	for (const id of ids) {
		if (putTombstone(shared.content, id)) shared.dirty = true;
	}
}

// --- Worker management ---

function getWorker(): Worker {
	if (!worker) {
		worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
		worker.onmessage = handleWorkerMessage;
		worker.onerror = (e) => console.error('[search] Worker error:', e);
	}
	return worker;
}

function postToWorker(msg: WorkerInMessage) {
	getWorker().postMessage(msg);
}

function handleWorkerMessage(e: MessageEvent<WorkerOutMessage>) {
	const msg = e.data;

	switch (msg.type) {
		case 'searchResult': {
			const resolve = pendingSearches.get(msg.requestId);
			if (resolve) {
				pendingSearches.delete(msg.requestId);
				resolve(msg.hits);
			}
			break;
		}

		case 'getDocResult': {
			const resolve = pendingGetDocs.get(msg.requestId);
			if (resolve) {
				pendingGetDocs.delete(msg.requestId);
				resolve(msg.doc);
			}
			break;
		}

		case 'filterMissingResult': {
			const resolve = pendingFilterMissing.get(msg.requestId);
			if (resolve) {
				pendingFilterMissing.delete(msg.requestId);
				resolve(msg.missing);
			}
			break;
		}

		case 'snapshotData': {
			handleSnapshotData(msg);
			break;
		}

		case 'ready': {
			const state = mailStates.get(msg.index as MailIndexName);
			if (state) {
				state.ready = true;
				state.indexing = false;
				state.indexedCount = msg.docCount;
				notifyUI();
			}
			debug(`[search] ${msg.index} index ready — ${msg.docCount} docs`);
			break;
		}

		case 'progress': {
			const state = mailStates.get(msg.index as MailIndexName);
			if (state) {
				state.indexedCount = msg.docCount;
				notifyUI();
			}
			break;
		}

		case 'error': {
			console.error(`[search] Worker error in ${msg.source}: ${msg.message}`);
			break;
		}
	}
}

// --- Blob upload/download ---

async function fetchIndexBlob(indexName: IndexName): Promise<ArrayBuffer | null> {
	try {
		const res = await authFetch(`${BASE}/search/indexes/${indexName}`);
		if (res.status === 404) return null;
		if (!res.ok) return null;
		return await res.arrayBuffer();
	} catch {
		return null;
	}
}

async function uploadIndexBlob(indexName: IndexName, blob: ArrayBuffer): Promise<void> {
	const res = await authFetch(`${BASE}/search/indexes/${indexName}`, {
		method: 'PUT',
		headers: { 'Content-Type': 'application/octet-stream' },
		body: blob
	});
	if (!res.ok) throw new Error(`index upload failed: HTTP ${res.status}`);
}

async function handleSnapshotData(msg: SnapshotDataMessage) {
	try {
		const encrypted = await encryptIndexBlob(msg.serialized, msg.cursor);
		await uploadIndexBlob(msg.index, encrypted);
		debug(`[search] ${msg.index} snapshot saved — ${msg.docCount} docs`);
	} catch (err) {
		console.error('[search] snapshot upload failed:', err);
		// The Worker marked the index clean when it produced this snapshot.
		// Mark it dirty again so the next timer tick or page-hide flush
		// retries, instead of keeping the stale stored snapshot until the
		// index happens to change. Skipped after destroy (no Worker).
		worker?.postMessage({ type: 'markDirty', index: msg.index } satisfies WorkerInMessage);
	}

	const resolve = pendingSnapshots.get(msg.index);
	if (resolve) {
		pendingSnapshots.delete(msg.index);
		resolve();
	}
}

// --- Public API ---

export interface MailIndexOptions {
	/** Which mailbox's index: `mail` (default) or `mail:<resourceId>`. */
	index?: MailIndexName;
	/** The account and keys the mail is read with. Defaults to the user's own mailbox. */
	source?: MailSource;
}

/**
 * Initialize a mail search index. Called after vault unlock.
 *
 * The user's own index (`mail`) hydrates from its stored snapshot and falls back to a full
 * build. A shared mailbox's index loads the snapshot its members share, catches up, and saves
 * its additions back for the others.
 */
export async function initMailIndex(
	emailPages: AsyncIterable<{ emails: Email[]; total: number }>,
	options: MailIndexOptions = {}
) {
	const name = options.index ?? 'mail';
	const source = options.source ?? OWN_MAILBOX;
	const { generation } = resetMailState(name);

	if (name !== 'mail' && source.keyring) {
		await initSharedMailIndex(name, emailPages, source, generation);
		return;
	}

	if (name === 'mail') {
		// Try hydrating from stored blob
		const encrypted = await fetchIndexBlob('mail');
		if (!isCurrent(name, generation)) return;
		if (encrypted) {
			try {
				const parsed = await decryptIndexBlob(encrypted);
				if (parsed && isCurrent(name, generation)) {
					postToWorker({
						type: 'hydrate',
						index: 'mail',
						serialized: parsed.serialized,
						cursor: parsed.cursor
					});
					activeIndexes.add('mail');
					startSnapshotTimer();
					startShutdownHooks();
					// The 'ready' message from the Worker will set ready = true.
					// The Worker processes messages FIFO, so any filterMissing posted
					// now is answered against the hydrated index. Catch up on mail that
					// arrived since the snapshot — without re-decrypting the whole
					// mailbox — then persist. Runs in the background.
					void reconcileMailIndex(name, emailPages, source, generation);
					return;
				}
			} catch (err) {
				console.warn('[search] Failed to hydrate from stored blob, doing full build:', err);
			}
		}
	}

	// Full initial build — page through all emails, decrypt PGP bodies
	await fullBuildMail(name, emailPages, source, generation);
}

/**
 * A shared mailbox's index: load the members' shared snapshot (searchable at once), then catch
 * up from the feed. Without a readable snapshot, build from the feed. Either way, what this
 * member adds is saved back for the others.
 */
async function initSharedMailIndex(
	name: MailIndexName,
	emailPages: AsyncIterable<{ emails: Email[]; total: number }>,
	source: MailSource,
	generation: number
) {
	sharedStates.delete(name);
	const shared = sharedStateFor(name, source)!;
	try {
		const remote = await fetchSharedSnapshot(shared.resourceId);
		if (remote.status === 'found') {
			shared.revision = remote.revision;
			const theirs = await openRemoteSnapshot(shared, remote.bytes);
			if (theirs) shared.content = theirs;
			else shared.dirty = true; // replace what this member cannot read
		}
	} catch (err) {
		console.warn('[search] shared search snapshot not loaded; building locally:', err);
	}
	if (!isCurrent(name, generation) || sharedStates.get(name) !== shared) return;
	ensureSnapshotTimer();

	const docs = liveDocs(shared.content);
	if (docs.length > 0) {
		postToWorker({ type: 'index', index: name, docs });
		const state = mailStates.get(name)!;
		state.ready = true;
		state.indexing = false;
		state.indexedCount = docs.length;
		notifyUI();
		void reconcileMailIndex(name, sharedPages(emailPages, shared), source, generation);
		return;
	}
	await fullBuildMail(name, sharedPages(emailPages, shared), source, generation);
}

/**
 * Page through every email, decrypt, index, and (for the user's own index) snapshot. Shared
 * by the initial-build fallback in initMailIndex and the manual rebuildMailIndex.
 *
 * A feed error that ends the walk (an account mismatch) empties the index and records why
 * search is unavailable, rather than leaving a partial index that looks complete.
 */
async function fullBuildMail(
	name: MailIndexName,
	emailPages: AsyncIterable<{ emails: Email[]; total: number }>,
	source: MailSource,
	generation: number
) {
	debug(`[search] Starting full index build for ${name}...`);
	let built = 0;

	try {
		for await (const page of emailPages) {
			if (!isCurrent(name, generation)) return;
			const state = mailStates.get(name)!;
			if (page.total > 0 && page.total !== state.indexTotal) {
				state.indexTotal = page.total;
				notifyUI();
			}

			// Decrypt each email and build search docs (sequential to avoid hammering)
			const entries: MailIndexEntry[] = [];
			for (const email of page.emails) {
				entries.push(await emailToSearchEntry(email, source));
			}

			if (!isCurrent(name, generation)) return;
			if (entries.length > 0) {
				indexMailEntries(name, entries);
				built += entries.length;
				state.indexedCount = built;
				notifyUI();
			}
		}
	} catch (err) {
		if (isCurrent(name, generation)) {
			postToWorker({ type: 'destroy', index: name });
			const state = mailStates.get(name)!;
			state.indexing = false;
			state.ready = false;
			state.indexedCount = 0;
			state.error = err instanceof Error ? err.message : faralTranslate('helper.329450c127558c58');
			notifyUI();
		}
		throw err;
	}

	if (!isCurrent(name, generation)) return;
	const state = mailStates.get(name)!;
	state.ready = true;
	state.indexing = false;
	state.indexedCount = built;
	notifyUI();
	debug(`[search] Full index build complete for ${name} — ${built} docs`);

	if (name === 'mail') {
		// Trigger initial snapshot to persist
		activeIndexes.add('mail');
		requestSnapshot('mail');
		startSnapshotTimer();
		startShutdownHooks();
	} else {
		void saveSharedSnapshot(name);
	}
}

/**
 * Force a clean rebuild of a mail index, ignoring any stored snapshot.
 * Drops the in-memory index first so a partial/stale index is fully replaced,
 * then (for the user's own index) overwrites the persisted blob at the end.
 * Triggered by the manual "Rebuild" action in settings.
 */
export async function rebuildMailIndex(
	emailPages: AsyncIterable<{ emails: Email[]; total: number }>,
	options: MailIndexOptions = {}
) {
	const name = options.index ?? 'mail';
	const source = options.source ?? OWN_MAILBOX;
	getWorker();
	postToWorker({ type: 'destroy', index: name });
	activeIndexes.delete(name);
	const { generation } = resetMailState(name);
	debug(`[search] Manual reindex — rebuilding ${name} from scratch...`);
	// A shared mailbox re-extracts every entry but keeps what it knows was deleted, and saves
	// over the shared snapshot (merging with any newer one) when done.
	const shared = name !== 'mail' ? sharedStateFor(name, source) : null;
	if (shared) {
		shared.content = { ...emptySnapshot(shared.resourceId), tombstones: shared.content.tombstones };
		shared.dirty = true;
	}
	await fullBuildMail(
		name,
		shared ? sharedPages(emailPages, shared) : emailPages,
		source,
		generation
	);
}

/**
 * Forget a mailbox's index: the user lost access to it, or the vault locked. Its documents
 * leave the Worker and any work still running for it is dropped when it finishes.
 */
export function dropMailIndex(name: MailIndexName) {
	sharedStates.delete(name);
	if (!mailStates.delete(name)) return;
	activeIndexes.delete(name);
	worker?.postMessage({ type: 'destroy', index: name } satisfies WorkerInMessage);
	notifyUI();
}

/** Every mail index other than the user's own, e.g. to drop them all when the vault locks. */
export function otherMailIndexes(): MailIndexName[] {
	return [...mailStates.keys()].filter((name) => name !== 'mail');
}

/**
 * Catch a hydrated mail index up to the live mailbox. Pages newest-first,
 * indexes only the emails the index is missing, and snapshots when done.
 * Errors are swallowed — a failed catch-up must not break search entirely.
 */
async function reconcileMailIndex(
	name: MailIndexName,
	emailPages: AsyncIterable<{ emails: Email[]; total: number }>,
	source: MailSource,
	generation: number
) {
	try {
		const added = await reconcileIndex<Email, MailIndexEntry>({
			pages: (async function* () {
				for await (const page of emailPages) {
					if (!isCurrent(name, generation)) return;
					yield { items: page.emails, total: page.total };
				}
			})(),
			getId: (email) => email.id,
			filterMissing: (ids) => filterMissing(name, ids),
			toDoc: (email) => emailToSearchEntry(email, source),
			index: (entries) => {
				if (isCurrent(name, generation)) indexMailEntries(name, entries);
			},
			snapshot: () => requestSnapshot(name)
		});
		// indexedCount is not bumped here: every indexed batch makes the Worker
		// report its authoritative document count ('progress'). Adding `added`
		// on top double-counted whenever that report landed first, which it
		// does as soon as the catch-up spans more than one page.
		if (added > 0) {
			debug(`[search] ${name} catch-up indexed ${added} new email(s)`);
		}
	} catch (err) {
		console.warn('[search] mail catch-up failed:', err);
	}
}

/**
 * Initialize the docs search index.
 * Fetches all documents, decrypts content, and indexes.
 */
export async function initDocsIndex(fetchAllDocs: () => Promise<FaralDocument[]>) {
	getWorker(); // ensure Worker is running

	const encrypted = await fetchIndexBlob('docs');
	if (encrypted) {
		try {
			const parsed = await decryptIndexBlob(encrypted);
			if (parsed) {
				postToWorker({
					type: 'hydrate',
					index: 'docs',
					serialized: parsed.serialized,
					cursor: parsed.cursor
				});
				activeIndexes.add('docs');
				ensureSnapshotTimer();
				return;
			}
		} catch (err) {
			console.warn('[search] Failed to hydrate docs index:', err);
		}
	}

	debug('[search] Building docs index...');
	const allDocs = await fetchAllDocs();
	const docs = [];
	for (const doc of allDocs) {
		docs.push(await docToSearchDoc(doc));
	}
	if (docs.length > 0) {
		postToWorker({ type: 'index', index: 'docs', docs });
	}
	activeIndexes.add('docs');
	ensureSnapshotTimer();
	requestSnapshot('docs');
	debug(`[search] Docs index built — ${docs.length} documents`);
}

/**
 * Initialize the drive search index.
 * Indexes filenames from all drive items (files + folders).
 */
export async function initDriveIndex(fetchAllItems: () => Promise<DriveItem[]>) {
	getWorker(); // ensure Worker is running

	const encrypted = await fetchIndexBlob('drive');
	if (encrypted) {
		try {
			const parsed = await decryptIndexBlob(encrypted);
			if (parsed) {
				postToWorker({
					type: 'hydrate',
					index: 'drive',
					serialized: parsed.serialized,
					cursor: parsed.cursor
				});
				activeIndexes.add('drive');
				ensureSnapshotTimer();
				return;
			}
		} catch (err) {
			console.warn('[search] Failed to hydrate drive index:', err);
		}
	}

	debug('[search] Building drive index...');
	const allItems = await fetchAllItems();
	const docs = allItems.filter((item) => !item.is_folder).map(driveItemToSearchDoc);
	if (docs.length > 0) {
		postToWorker({ type: 'index', index: 'drive', docs });
	}
	activeIndexes.add('drive');
	ensureSnapshotTimer();
	requestSnapshot('drive');
	debug(`[search] Drive index built — ${docs.length} files`);
}

/**
 * Look up one indexed document by id. Returns whatever the index has
 * `storeFields` for — may be a partial doc when the index was built
 * before storeFields was widened. Null when the id isn't in the index
 * at all. Used by Amal's read_email / find_emails tools to read
 * indexed body text without re-fetching + re-decrypting mail.
 */
export function getDoc(index: IndexName, id: string): Promise<Partial<SearchDoc> | null> {
	return new Promise((resolve) => {
		const requestId = crypto.randomUUID();
		pendingGetDocs.set(requestId, resolve);
		postToWorker({ type: 'getDoc', index, id, requestId });
		setTimeout(() => {
			if (pendingGetDocs.has(requestId)) {
				pendingGetDocs.delete(requestId);
				resolve(null);
			}
		}, 5000);
	});
}

/**
 * Ask the Worker which of the given ids are NOT already in the index.
 * Used by the post-hydrate catch-up. Resolves to [] on timeout so a
 * stalled Worker can't wedge reconciliation.
 */
function filterMissing(index: IndexName, ids: string[]): Promise<string[]> {
	return new Promise((resolve) => {
		const requestId = crypto.randomUUID();
		pendingFilterMissing.set(requestId, resolve);
		postToWorker({ type: 'filterMissing', index, ids, requestId });

		setTimeout(() => {
			if (pendingFilterMissing.has(requestId)) {
				pendingFilterMissing.delete(requestId);
				resolve([]);
			}
		}, 5000);
	});
}

/**
 * Search the mail index. Returns hits sorted by relevance.
 */
export function search(index: IndexName, query: string, limit = 50): Promise<SearchHit[]> {
	return new Promise((resolve) => {
		const requestId = crypto.randomUUID();
		pendingSearches.set(requestId, resolve);
		postToWorker({ type: 'search', index, query, requestId, limit });

		// Timeout after 5s to avoid dangling promises
		setTimeout(() => {
			if (pendingSearches.has(requestId)) {
				pendingSearches.delete(requestId);
				resolve([]);
			}
		}, 5000);
	});
}

/**
 * Index new documents (e.g., from a mail.delivered delta).
 */
export function indexDocs(index: IndexName, docs: SearchDoc[]) {
	if (docs.length === 0) return;
	postToWorker({ type: 'index', index, docs });
}

/**
 * Remove documents from the index (e.g., from a mail.deleted delta).
 */
export function removeDocs(index: IndexName, ids: string[]) {
	if (ids.length === 0) return;
	postToWorker({ type: 'remove', index, ids });
}

/**
 * Request a snapshot (persistence to Garage).
 */
export function requestSnapshot(index: IndexName): Promise<void> {
	// Another mailbox's index is saved as its members' shared snapshot, if it has one.
	if (!isPersisted(index)) {
		return sharedStates.has(index as MailIndexName)
			? saveSharedSnapshot(index as MailIndexName)
			: Promise.resolve();
	}
	return new Promise((resolve) => {
		pendingSnapshots.set(index, resolve);
		postToWorker({ type: 'snapshot', index });

		// If the Worker reports not dirty, we won't get a snapshotData response.
		// Resolve after a short timeout to avoid dangling.
		setTimeout(() => {
			if (pendingSnapshots.has(index)) {
				pendingSnapshots.delete(index);
				resolve();
			}
		}, 2000);
	});
}

/**
 * Destroy an index and stop timers. Called on logout.
 */
export function destroy() {
	if (snapshotTimer) {
		clearInterval(snapshotTimer);
		snapshotTimer = null;
	}
	if (worker) {
		for (const idx of activeIndexes) {
			postToWorker({ type: 'destroy', index: idx });
		}
		worker.terminate();
		worker = null;
	}
	activeIndexes.clear();
	mailStates.clear();
	sharedStates.clear();
	activeMailIndex = 'mail';
	// Settle every in-flight request with its empty answer. Their timeouts
	// only resolve entries still in the maps, so clearing without resolving
	// would leave callers (e.g. an Amal tool awaiting a search) hanging forever.
	for (const resolve of pendingSearches.values()) resolve([]);
	pendingSearches.clear();
	for (const resolve of pendingGetDocs.values()) resolve(null);
	pendingGetDocs.clear();
	for (const resolve of pendingFilterMissing.values()) resolve([]);
	pendingFilterMissing.clear();
	for (const resolve of pendingSnapshots.values()) resolve();
	pendingSnapshots.clear();
	notifyUI();
}

// --- Timers & shutdown hooks ---

function ensureSnapshotTimer() {
	if (snapshotTimer) return;
	snapshotTimer = setInterval(() => {
		for (const idx of activeIndexes) {
			postToWorker({ type: 'snapshot', index: idx });
		}
		for (const name of sharedStates.keys()) void saveSharedSnapshot(name);
	}, SNAPSHOT_INTERVAL);
	startShutdownHooks();
}

// Keep back-compat alias for mail init
function startSnapshotTimer() {
	ensureSnapshotTimer();
}

let shutdownHooksInstalled = false;
function startShutdownHooks() {
	if (typeof window === 'undefined' || shutdownHooksInstalled) return;
	shutdownHooksInstalled = true;

	const flush = () => {
		if (!worker) return;
		for (const idx of activeIndexes) {
			postToWorker({ type: 'snapshot', index: idx });
		}
		for (const name of sharedStates.keys()) void saveSharedSnapshot(name);
	};

	window.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'hidden') flush();
	});
	window.addEventListener('beforeunload', flush);
}

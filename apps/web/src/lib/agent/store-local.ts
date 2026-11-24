// Local persistence for Amal conversations.
//
// Encrypted blobs land here first, then propagate to the server via the
// sync layer (slice 4). On panel mount, this is what we read to render
// the conversation list while the server fetch is in flight.
//
// Schema:
//
//   faral_amal v1
//   ├── conversations  keyPath=id
//   │   { id, blob: ArrayBuffer, createdAt: ISO, updatedAt: ISO }
//   └── meta            keyPath=id
//       { id: 'active', conversationId: string | null }
//       { id: 'index',  entries: IndexEntry[] }
//
// The blob stored here is the output of encryptConversation() — opaque
// bytes. Decryption happens at read time via the crypto module.
//
// Cross-tab: writes broadcast on `faral:amal` so peer tabs can refresh.
// Cross-device sync goes through the server, not this channel.

const DB_NAME = 'faral_amal';
const DB_VERSION = 1;
const STORE_CONVOS = 'conversations';
const STORE_META = 'meta';
const BROADCAST_CHANNEL = 'faral:amal';

export interface IndexEntry {
	id: string;
	createdAt: string;
	updatedAt: string;
}

export interface ConversationBlob {
	id: string;
	blob: ArrayBuffer;
	createdAt: string;
	updatedAt: string;
}

export interface BroadcastMessage {
	kind: 'updated' | 'deleted' | 'active-changed';
	conversationId?: string;
}

let dbPromise: Promise<IDBDatabase> | null = null;
let openedName = '';

// Who the cache belongs to. Each account has a database of its own: two accounts that use one
// browser never read, list, upload or wipe each other's conversations.
let ownerOf: () => string = () => '';

/** Name the account the cache is for (its sign-in address). Called once, by the store. */
export function setLocalOwner(owner: () => string): void {
	ownerOf = owner;
}

function dbName(): string {
	const owner = ownerOf().trim().toLowerCase();
	return owner ? `${DB_NAME}:${owner}` : DB_NAME;
}

function openDB(): Promise<IDBDatabase> {
	const name = dbName();
	if (dbPromise && openedName === name) return dbPromise;
	if (dbPromise) void dbPromise.then((db) => db.close()).catch(() => {});
	openedName = name;
	// The one database that earlier versions shared between accounts. What it holds cannot
	// be given to an account, so it is removed; each account gets its history from the server.
	if (name !== DB_NAME) {
		try {
			indexedDB.deleteDatabase(DB_NAME);
		} catch {
			// Nothing to remove.
		}
	}
	dbPromise = new Promise((resolve, reject) => {
		const req = indexedDB.open(name, DB_VERSION);
		req.onupgradeneeded = () => {
			const db = req.result;
			if (!db.objectStoreNames.contains(STORE_CONVOS)) {
				db.createObjectStore(STORE_CONVOS, { keyPath: 'id' });
			}
			if (!db.objectStoreNames.contains(STORE_META)) {
				db.createObjectStore(STORE_META, { keyPath: 'id' });
			}
		};
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
	return dbPromise;
}

function tx<T>(
	store: string,
	mode: IDBTransactionMode,
	fn: (s: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
	return openDB().then(
		(db) =>
			new Promise<T>((resolve, reject) => {
				const transaction = db.transaction(store, mode);
				const objectStore = transaction.objectStore(store);
				const req = fn(objectStore);
				req.onsuccess = () => resolve(req.result);
				req.onerror = () => reject(req.error);
			})
	);
}

// --- BroadcastChannel: best-effort cross-tab notify ---

let bc: BroadcastChannel | null = null;
function getBroadcast(): BroadcastChannel | null {
	if (typeof BroadcastChannel === 'undefined') return null;
	if (!bc) bc = new BroadcastChannel(BROADCAST_CHANNEL);
	return bc;
}

function broadcast(msg: BroadcastMessage): void {
	getBroadcast()?.postMessage(msg);
}

/**
 * Subscribe to cross-tab change notifications. Returns an unsubscribe fn.
 * Use this to refresh the active conversation / index in tabs that
 * didn't write. No-op when BroadcastChannel is unavailable (older Safari,
 * SSR).
 */
export function subscribeBroadcast(handler: (msg: BroadcastMessage) => void): () => void {
	const channel = getBroadcast();
	if (!channel) return () => {};
	const listener = (ev: MessageEvent<BroadcastMessage>) => handler(ev.data);
	channel.addEventListener('message', listener);
	return () => channel.removeEventListener('message', listener);
}

// --- Conversations ---

/** Insert or replace a conversation blob. Triggers a `updated` broadcast. */
export async function putConversation(record: ConversationBlob): Promise<void> {
	await tx(STORE_CONVOS, 'readwrite', (s) => s.put(record));
	broadcast({ kind: 'updated', conversationId: record.id });
}

/** Read a conversation blob by id. Returns null if missing. */
export async function getConversation(id: string): Promise<ConversationBlob | null> {
	const result = await tx<ConversationBlob | undefined>(STORE_CONVOS, 'readonly', (s) => s.get(id));
	return result ?? null;
}

/** Remove a conversation blob. Triggers a `deleted` broadcast. */
export async function deleteConversation(id: string): Promise<void> {
	await tx(STORE_CONVOS, 'readwrite', (s) => s.delete(id));
	broadcast({ kind: 'deleted', conversationId: id });
}

/** List every conversation blob. Used by sync to push local-newer entries. */
export async function listAllConversations(): Promise<ConversationBlob[]> {
	const result = await tx<ConversationBlob[]>(STORE_CONVOS, 'readonly', (s) => s.getAll());
	return result ?? [];
}

// --- Meta: active conversation id + index ---

interface ActiveRow {
	id: 'active';
	conversationId: string | null;
}

interface IndexRow {
	id: 'index';
	entries: IndexEntry[];
}

export async function getActiveConversationId(): Promise<string | null> {
	const row = await tx<ActiveRow | undefined>(STORE_META, 'readonly', (s) => s.get('active'));
	return row?.conversationId ?? null;
}

export async function setActiveConversationId(conversationId: string | null): Promise<void> {
	const row: ActiveRow = { id: 'active', conversationId };
	await tx(STORE_META, 'readwrite', (s) => s.put(row));
	broadcast({ kind: 'active-changed', conversationId: conversationId ?? undefined });
}

/**
 * Read the cached index. Sync-layer mirror of the server's index.json —
 * not used for source-of-truth listing; that's `listAllConversations()`
 * cross-referenced by id. The index is a fast-path cache for offline
 * panels and the initial render before sync completes.
 */
export async function listIndex(): Promise<IndexEntry[]> {
	const row = await tx<IndexRow | undefined>(STORE_META, 'readonly', (s) => s.get('index'));
	return row?.entries ?? [];
}

export async function setIndex(entries: IndexEntry[]): Promise<void> {
	const row: IndexRow = { id: 'index', entries };
	await tx(STORE_META, 'readwrite', (s) => s.put(row));
}

/**
 * Wipe everything. Used on logout. Doesn't broadcast — the listener
 * shouldn't try to repopulate from a wiped store.
 */
export async function clearAll(): Promise<void> {
	const db = await openDB();
	await new Promise<void>((resolve, reject) => {
		const transaction = db.transaction([STORE_CONVOS, STORE_META], 'readwrite');
		transaction.objectStore(STORE_CONVOS).clear();
		transaction.objectStore(STORE_META).clear();
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error);
	});
}

// Test-only: reset the cached connection so each test gets a fresh handle.
export function _resetForTests(): void {
	if (bc) {
		bc.close();
		bc = null;
	}
	if (dbPromise) void dbPromise.then((db) => db.close()).catch(() => {});
	dbPromise = null;
	openedName = '';
	ownerOf = () => '';
}

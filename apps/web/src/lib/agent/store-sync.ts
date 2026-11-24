// Sync layer for Amal conversations.
//
// Responsibilities:
//   - On panel mount: fetch server index, compare to local, pull anything
//     server-newer, push anything local-newer.
//   - During use: schedule debounced pushes after each local write so the
//     hot loop ('user types → encrypt → write local → notify UI') stays
//     fast and the network round-trip happens in the background.
//   - On pagehide / tab close: best-effort flush of any pending push.
//   - On delete: propagate the DELETE to the server.
//
// The local IndexedDB store is authoritative for the active session.
// Server is durable backup + cross-device source. Conflict resolution is
// last-write-wins by `updatedAt` — explicitly documented, no merge.

import { authFetch } from '$lib/api/client.js';
import {
	listAllConversations,
	setIndex,
	getConversation,
	putConversation,
	type ConversationBlob,
	type IndexEntry
} from './store-local.js';

/** Debounce window for schedulePush — long enough to coalesce a flurry
 *  of token-by-token writes, short enough that the user perceives the
 *  push as immediate after they stop typing. */
const PUSH_DEBOUNCE_MS = 250;

/** Retry schedule for transient push failures. Capped at 30s — past
 *  that we trust pagehide to flush, and the next user action will retry
 *  anyway. */
const RETRY_DELAYS_MS = [250, 1_000, 4_000, 15_000, 30_000];

/** API client — kept private to this module since it's only used here.
 *  authFetch routes through doFetch → globalThis.fetch, so test seams that
 *  stub `globalThis.fetch` still intercept these calls; we get Bearer-token
 *  auth for free. */
const ENDPOINT = '/api/agent/conversations';

async function apiListIndex(): Promise<IndexEntry[]> {
	const resp = await authFetch(`${ENDPOINT}/`, {
		method: 'GET',
		credentials: 'include'
	});
	if (!resp.ok) throw new SyncError(`list index: ${resp.status}`, resp.status);
	return resp.json();
}

async function apiGet(id: string): Promise<ArrayBuffer> {
	const resp = await authFetch(`${ENDPOINT}/${encodeURIComponent(id)}`, {
		method: 'GET',
		credentials: 'include'
	});
	if (!resp.ok) throw new SyncError(`get ${id}: ${resp.status}`, resp.status);
	return resp.arrayBuffer();
}

async function apiPut(record: ConversationBlob): Promise<void> {
	const url =
		`${ENDPOINT}/${encodeURIComponent(record.id)}?` +
		`createdAt=${encodeURIComponent(record.createdAt)}&` +
		`updatedAt=${encodeURIComponent(record.updatedAt)}`;
	const resp = await authFetch(url, {
		method: 'PUT',
		credentials: 'include',
		headers: { 'Content-Type': 'application/octet-stream' },
		body: record.blob
	});
	if (!resp.ok) throw new SyncError(`put ${record.id}: ${resp.status}`, resp.status);
}

async function apiDelete(id: string): Promise<void> {
	const resp = await authFetch(`${ENDPOINT}/${encodeURIComponent(id)}`, {
		method: 'DELETE',
		credentials: 'include'
	});
	// 404 = already gone; treat as success so a re-delete after a partial
	// failure converges.
	if (!resp.ok && resp.status !== 404) {
		throw new SyncError(`delete ${id}: ${resp.status}`, resp.status);
	}
}

export class SyncError extends Error {
	constructor(
		message: string,
		public readonly status: number
	) {
		super(message);
		this.name = 'SyncError';
	}
}

// --- Push scheduler ---

/** Pending pushes keyed by conversation id. Each entry holds the
 *  setTimeout handle so subsequent calls can cancel the previous timer
 *  (debounce) and the in-flight promise so flush() can await them. */
const pendingTimers = new Map<string, ReturnType<typeof setTimeout>>();
const inFlight = new Map<string, Promise<void>>();

/**
 * Schedule a push for the given conversation. Coalesces rapid-fire calls
 * into a single network round-trip after PUSH_DEBOUNCE_MS of quiet. The
 * push itself reads the encrypted blob from IndexedDB at fire time, so
 * a later schedulePush() that overwrote local IndexedDB will be picked
 * up automatically (we always send the latest local copy).
 */
export function schedulePush(conversationId: string): void {
	clearTimeout(pendingTimers.get(conversationId));
	const timer = setTimeout(() => {
		pendingTimers.delete(conversationId);
		const promise = pushWithRetry(conversationId).finally(() => {
			inFlight.delete(conversationId);
		});
		inFlight.set(conversationId, promise);
	}, PUSH_DEBOUNCE_MS);
	pendingTimers.set(conversationId, timer);
}

async function pushWithRetry(conversationId: string): Promise<void> {
	for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt++) {
		const record = await getConversation(conversationId);
		if (!record) return; // Local copy gone — nothing to push.
		try {
			await apiPut(record);
			return;
		} catch (err) {
			if (!isRetryable(err) || attempt === RETRY_DELAYS_MS.length) throw err;
			await sleep(RETRY_DELAYS_MS[attempt]);
		}
	}
}

function isRetryable(err: unknown): boolean {
	// Network errors → retry. 5xx → retry. 4xx (other than 429) → give up.
	if (err instanceof SyncError) {
		return err.status === 0 || err.status === 429 || err.status >= 500;
	}
	// Plain fetch rejection (offline, DNS failure) → retry.
	return true;
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

// --- Pagehide flush ---

/** Force any pending debounced push to run immediately and return a
 *  promise that resolves once everything in flight settles. Use from
 *  the pagehide / visibilitychange listener. */
export async function flushPending(): Promise<void> {
	// Drain timers first — any timer still pending becomes an immediate push.
	const ids = Array.from(pendingTimers.keys());
	for (const id of ids) {
		clearTimeout(pendingTimers.get(id));
		pendingTimers.delete(id);
		const promise = pushWithRetry(id).finally(() => inFlight.delete(id));
		inFlight.set(id, promise);
	}
	// Wait for everything in flight (including the ones we just kicked off).
	await Promise.allSettled(Array.from(inFlight.values()));
}

// --- Delete ---

/** Propagate a delete to the server. Local IndexedDB is wiped by the
 *  caller before this fires. */
export async function deleteRemote(conversationId: string): Promise<void> {
	// Cancel any pending push for this id — we're throwing the local copy away.
	clearTimeout(pendingTimers.get(conversationId));
	pendingTimers.delete(conversationId);
	await apiDelete(conversationId);
}

// --- Mount-time reconciliation ---

export interface SyncResult {
	pulled: number;
	pushed: number;
	errors: number;
}

/**
 * Compare local and server indexes, pull server-newer/missing, push
 * local-newer/missing. Last-write-wins on shared ids by updatedAt.
 *
 * Returns counts for telemetry / dev logs. Errors during individual
 * pull/push attempts are counted but not thrown — partial sync is
 * better than no sync.
 */
export async function syncOnMount(): Promise<SyncResult> {
	const out: SyncResult = { pulled: 0, pushed: 0, errors: 0 };

	let serverIndex: IndexEntry[];
	try {
		serverIndex = await apiListIndex();
	} catch (err) {
		// Can't talk to the server — leave local alone. Caller renders
		// from the cached index.
		out.errors++;
		return out;
	}

	const localBlobs = await listAllConversations();
	const localById = new Map<string, ConversationBlob>(localBlobs.map((b) => [b.id, b]));
	const serverById = new Map<string, IndexEntry>(serverIndex.map((e) => [e.id, e]));

	// Decide direction per id.
	for (const entry of serverIndex) {
		const local = localById.get(entry.id);
		const serverUpdated = Date.parse(entry.updatedAt);
		const localUpdated = local ? Date.parse(local.updatedAt) : 0;
		if (!local || serverUpdated > localUpdated) {
			try {
				const blob = await apiGet(entry.id);
				await putConversation({
					id: entry.id,
					blob,
					createdAt: entry.createdAt,
					updatedAt: entry.updatedAt
				});
				out.pulled++;
			} catch {
				out.errors++;
			}
		}
	}

	for (const local of localBlobs) {
		const server = serverById.get(local.id);
		const serverUpdated = server ? Date.parse(server.updatedAt) : 0;
		const localUpdated = Date.parse(local.updatedAt);
		if (!server || localUpdated > serverUpdated) {
			try {
				await apiPut(local);
				out.pushed++;
			} catch {
				out.errors++;
			}
		}
	}

	// Refresh cached index so the next render uses the merged state.
	const merged = await listAllConversations();
	await setIndex(merged.map((b) => ({ id: b.id, createdAt: b.createdAt, updatedAt: b.updatedAt })));

	return out;
}

// --- Test helpers ---

/** Reset all module state. Tests should call between scenarios. */
export function _resetForTests(): void {
	for (const t of pendingTimers.values()) clearTimeout(t);
	pendingTimers.clear();
	inFlight.clear();
}

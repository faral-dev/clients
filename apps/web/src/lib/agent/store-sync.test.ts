import { describe, it, expect, beforeEach, vi } from 'vitest';
import 'fake-indexeddb/auto';

import {
	_resetForTests as resetLocal,
	clearAll,
	listIndex,
	listAllConversations,
	putConversation,
	type ConversationBlob
} from './store-local.js';
import {
	_resetForTests as resetSync,
	flushPending,
	schedulePush,
	syncOnMount,
	deleteRemote
} from './store-sync.js';

// --- Fetch stub ---

interface FakeRequest {
	url: string;
	method: string;
	body?: unknown;
}

interface FakeResponse {
	ok: boolean;
	status: number;
	body?: unknown;
}

let recorded: FakeRequest[] = [];
let routes: Array<(req: FakeRequest) => FakeResponse | null> = [];

function installFetch() {
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init?: RequestInit): Promise<Response> => {
			const req: FakeRequest = {
				url,
				method: (init?.method ?? 'GET').toUpperCase(),
				body: init?.body
			};
			recorded.push(req);
			for (const route of routes) {
				const r = route(req);
				if (r === null) continue;
				if (!r.ok) {
					return new Response(JSON.stringify({ error: 'fake' }), { status: r.status });
				}
				if (r.body instanceof ArrayBuffer) {
					return new Response(r.body, { status: r.status });
				}
				return new Response(r.body == null ? '' : JSON.stringify(r.body), {
					status: r.status,
					headers: { 'Content-Type': 'application/json' }
				});
			}
			return new Response('', { status: 404 });
		})
	);
}

function makeBlob(
	id: string,
	updatedAt: string,
	createdAt = '2026-04-01T00:00:00Z'
): ConversationBlob {
	return {
		id,
		blob: new TextEncoder().encode(`payload-${id}-${updatedAt}`).buffer as ArrayBuffer,
		createdAt,
		updatedAt
	};
}

beforeEach(async () => {
	resetLocal();
	resetSync();
	await clearAll();
	recorded = [];
	routes = [];
	installFetch();
});

// --- syncOnMount ---

describe('syncOnMount', () => {
	it('is a no-op when both sides are empty', async () => {
		routes = [
			(r) => (r.url.endsWith('/conversations/') ? { ok: true, status: 200, body: [] } : null)
		];

		const result = await syncOnMount();
		expect(result).toEqual({ pulled: 0, pushed: 0, errors: 0 });
	});

	it('pulls server entries that are missing locally', async () => {
		const serverBlob = new TextEncoder().encode('from-server').buffer;
		routes = [
			(r) =>
				r.url.endsWith('/conversations/') && r.method === 'GET'
					? {
							ok: true,
							status: 200,
							body: [
								{ id: 'c1', createdAt: '2026-04-01T00:00:00Z', updatedAt: '2026-04-29T10:00:00Z' }
							]
						}
					: null,
			(r) =>
				r.method === 'GET' && r.url.endsWith('/conversations/c1')
					? { ok: true, status: 200, body: serverBlob }
					: null
		];

		const result = await syncOnMount();
		expect(result.pulled).toBe(1);
		expect(result.pushed).toBe(0);

		const all = await listAllConversations();
		expect(all).toHaveLength(1);
		expect(all[0].id).toBe('c1');
		expect(new Uint8Array(all[0].blob)).toEqual(new Uint8Array(serverBlob));
	});

	it('pushes local entries that are missing on server', async () => {
		await putConversation(makeBlob('c1', '2026-04-29T10:00:00Z'));

		routes = [
			(r) =>
				r.url.endsWith('/conversations/') && r.method === 'GET'
					? { ok: true, status: 200, body: [] }
					: null,
			(r) =>
				r.method === 'PUT' && r.url.includes('/conversations/c1')
					? { ok: true, status: 200, body: { status: 'ok' } }
					: null
		];

		const result = await syncOnMount();
		expect(result.pushed).toBe(1);
		expect(result.pulled).toBe(0);

		const puts = recorded.filter((r) => r.method === 'PUT');
		expect(puts).toHaveLength(1);
		expect(puts[0].url).toContain('createdAt=');
		expect(puts[0].url).toContain('updatedAt=');
	});

	it('uses last-write-wins on shared IDs', async () => {
		// Local is older. Server should win.
		await putConversation(makeBlob('c1', '2026-04-29T09:00:00Z'));
		const serverBlob = new TextEncoder().encode('newer-from-server').buffer;
		routes = [
			(r) =>
				r.url.endsWith('/conversations/') && r.method === 'GET'
					? {
							ok: true,
							status: 200,
							body: [
								{ id: 'c1', createdAt: '2026-04-01T00:00:00Z', updatedAt: '2026-04-29T11:00:00Z' }
							]
						}
					: null,
			(r) =>
				r.method === 'GET' && r.url.endsWith('/conversations/c1')
					? { ok: true, status: 200, body: serverBlob }
					: null
		];

		const result = await syncOnMount();
		expect(result.pulled).toBe(1);
		expect(result.pushed).toBe(0);
		const all = await listAllConversations();
		expect(new Uint8Array(all[0].blob)).toEqual(new Uint8Array(serverBlob));
	});

	it('pushes when local is newer than server', async () => {
		await putConversation(makeBlob('c1', '2026-04-29T11:00:00Z'));
		routes = [
			(r) =>
				r.url.endsWith('/conversations/') && r.method === 'GET'
					? {
							ok: true,
							status: 200,
							body: [
								{ id: 'c1', createdAt: '2026-04-01T00:00:00Z', updatedAt: '2026-04-29T09:00:00Z' }
							]
						}
					: null,
			(r) =>
				r.method === 'PUT' && r.url.includes('/conversations/c1')
					? { ok: true, status: 200, body: { status: 'ok' } }
					: null
		];

		const result = await syncOnMount();
		expect(result.pushed).toBe(1);
		expect(result.pulled).toBe(0);
	});

	it('refreshes the local index after merge', async () => {
		await putConversation(makeBlob('c1', '2026-04-29T11:00:00Z'));
		routes = [
			(r) =>
				r.url.endsWith('/conversations/') && r.method === 'GET'
					? { ok: true, status: 200, body: [] }
					: null,
			(r) =>
				r.method === 'PUT' && r.url.includes('/conversations/c1')
					? { ok: true, status: 200, body: { status: 'ok' } }
					: null
		];
		await syncOnMount();
		const idx = await listIndex();
		expect(idx).toHaveLength(1);
		expect(idx[0].id).toBe('c1');
	});

	it('counts errors and continues when individual fetches fail', async () => {
		routes = [
			(r) =>
				r.url.endsWith('/conversations/') && r.method === 'GET'
					? {
							ok: true,
							status: 200,
							body: [
								{ id: 'c1', createdAt: '2026-04-01T00:00:00Z', updatedAt: '2026-04-29T10:00:00Z' }
							]
						}
					: null,
			(r) =>
				r.method === 'GET' && r.url.endsWith('/conversations/c1')
					? { ok: false, status: 500 }
					: null
		];
		const result = await syncOnMount();
		expect(result.pulled).toBe(0);
		expect(result.errors).toBe(1);
	});

	it('counts a failed push and keeps the local copy', async () => {
		await putConversation(makeBlob('c1', '2026-04-29T10:00:00Z'));
		routes = [
			(r) =>
				r.url.endsWith('/conversations/') && r.method === 'GET'
					? { ok: true, status: 200, body: [] }
					: null,
			(r) => (r.method === 'PUT' ? { ok: false, status: 503 } : null)
		];
		const result = await syncOnMount();
		expect(result).toEqual({ pulled: 0, pushed: 0, errors: 1 });
		expect((await listAllConversations()).map((b) => b.id)).toEqual(['c1']);
		expect((await listIndex()).map((e) => e.id)).toEqual(['c1']);
	});

	it('returns a single error when the index call itself fails', async () => {
		routes = [(r) => (r.url.endsWith('/conversations/') ? { ok: false, status: 500 } : null)];
		const result = await syncOnMount();
		expect(result).toEqual({ pulled: 0, pushed: 0, errors: 1 });
	});
});

// --- schedulePush ---

describe('schedulePush', () => {
	it('debounces rapid calls into a single PUT', async () => {
		await putConversation(makeBlob('c1', '2026-04-29T10:00:00Z'));
		routes = [
			(r) => (r.method === 'PUT' ? { ok: true, status: 200, body: { status: 'ok' } } : null)
		];

		schedulePush('c1');
		schedulePush('c1');
		schedulePush('c1');
		await flushPending();

		const puts = recorded.filter((r) => r.method === 'PUT');
		expect(puts).toHaveLength(1);
	});

	it('sends the latest local blob (read at fire time)', async () => {
		await putConversation(makeBlob('c1', '2026-04-29T10:00:00Z'));
		routes = [
			(r) => (r.method === 'PUT' ? { ok: true, status: 200, body: { status: 'ok' } } : null)
		];

		schedulePush('c1');
		// User keeps typing — a later put with newer updatedAt lands before
		// the debounce fires. The push should send the new copy.
		await putConversation(makeBlob('c1', '2026-04-29T10:00:30Z'));
		await flushPending();

		const puts = recorded.filter((r) => r.method === 'PUT');
		expect(puts).toHaveLength(1);
		expect(puts[0].url).toContain('updatedAt=2026-04-29T10%3A00%3A30Z');
	});

	it('retries a push that failed with a server error or rate limit', async () => {
		await putConversation(makeBlob('c1', '2026-04-29T10:00:00Z'));
		const statuses = [503, 429, 200];
		routes = [
			(r) => {
				if (r.method !== 'PUT') return null;
				const status = statuses.shift()!;
				return status === 200
					? { ok: true, status, body: { status: 'ok' } }
					: { ok: false, status };
			}
		];

		schedulePush('c1');
		await flushPending(); // two backoff waits (250 ms + 1 s), then success

		expect(recorded.filter((r) => r.method === 'PUT')).toHaveLength(3);
		expect(statuses).toEqual([]);
	});

	it('retries after a network failure', async () => {
		await putConversation(makeBlob('c1', '2026-04-29T10:00:00Z'));
		let calls = 0;
		const base = globalThis.fetch;
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init?: RequestInit) => {
				if (calls++ === 0) throw new TypeError('Failed to fetch');
				return base(url, init);
			})
		);
		routes = [
			(r) => (r.method === 'PUT' ? { ok: true, status: 200, body: { status: 'ok' } } : null)
		];

		schedulePush('c1');
		await flushPending();

		expect(calls).toBe(2);
		expect(recorded.filter((r) => r.method === 'PUT')).toHaveLength(1);
	});

	it('gives up at once on a client error (nothing to gain from retrying)', async () => {
		await putConversation(makeBlob('c1', '2026-04-29T10:00:00Z'));
		routes = [(r) => (r.method === 'PUT' ? { ok: false, status: 413 } : null)];

		schedulePush('c1');
		await flushPending();

		expect(recorded.filter((r) => r.method === 'PUT')).toHaveLength(1);
	});

	it('skips push when local copy is gone before the timer fires', async () => {
		await putConversation(makeBlob('c1', '2026-04-29T10:00:00Z'));
		routes = [
			(r) => (r.method === 'PUT' ? { ok: true, status: 200, body: { status: 'ok' } } : null)
		];

		schedulePush('c1');
		// Wipe local before the debounce expires.
		await clearAll();
		await flushPending();

		const puts = recorded.filter((r) => r.method === 'PUT');
		expect(puts).toHaveLength(0);
	});
});

// --- deleteRemote ---

describe('deleteRemote', () => {
	it('issues a DELETE', async () => {
		routes = [(r) => (r.method === 'DELETE' ? { ok: true, status: 200 } : null)];
		await deleteRemote('c1');
		const deletes = recorded.filter((r) => r.method === 'DELETE');
		expect(deletes).toHaveLength(1);
		expect(deletes[0].url).toContain('/conversations/c1');
	});

	it('treats 404 as success (already gone)', async () => {
		routes = [(r) => (r.method === 'DELETE' ? { ok: false, status: 404 } : null)];
		await expect(deleteRemote('c1')).resolves.toBeUndefined();
	});

	it('reports any other failure', async () => {
		routes = [(r) => (r.method === 'DELETE' ? { ok: false, status: 500 } : null)];
		await expect(deleteRemote('c1')).rejects.toThrow('delete c1: 500');
	});

	it('cancels a pending push for the same id', async () => {
		await putConversation(makeBlob('c1', '2026-04-29T10:00:00Z'));
		routes = [
			(r) => (r.method === 'PUT' ? { ok: true, status: 200, body: { status: 'ok' } } : null),
			(r) => (r.method === 'DELETE' ? { ok: true, status: 200 } : null)
		];

		schedulePush('c1');
		await deleteRemote('c1');
		await flushPending();

		const puts = recorded.filter((r) => r.method === 'PUT');
		expect(puts).toHaveLength(0);
	});
});

// --- flushPending ---

describe('flushPending', () => {
	it('resolves without work when nothing is pending', async () => {
		await expect(flushPending()).resolves.toBeUndefined();
		expect(recorded).toHaveLength(0);
	});

	it('forces pending timers to fire and waits for completion', async () => {
		await putConversation(makeBlob('c1', '2026-04-29T10:00:00Z'));
		await putConversation(makeBlob('c2', '2026-04-29T10:00:00Z'));
		routes = [
			(r) => (r.method === 'PUT' ? { ok: true, status: 200, body: { status: 'ok' } } : null)
		];

		schedulePush('c1');
		schedulePush('c2');
		await flushPending();

		const puts = recorded.filter((r) => r.method === 'PUT');
		expect(puts).toHaveLength(2);
	});
});

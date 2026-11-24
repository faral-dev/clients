import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MailSearchDoc, WorkerInMessage, WorkerOutMessage } from './protocol.js';

// The worker runs MiniSearch off the main thread and only ever sees plaintext the main
// thread hands it. These tests load the real module with a stand-in `self` and drive its
// message handler the way the orchestrator does.

interface WorkerScope {
	onmessage: ((e: { data: WorkerInMessage }) => void) | null;
	postMessage: ReturnType<typeof vi.fn>;
}

let scope: WorkerScope;

async function loadWorker(): Promise<(msg: WorkerInMessage) => WorkerOutMessage[]> {
	vi.resetModules();
	scope = { onmessage: null, postMessage: vi.fn() };
	(globalThis as unknown as { self: WorkerScope }).self = scope;
	await import('./worker.js');
	return (msg) => {
		scope.postMessage.mockClear();
		scope.onmessage!({ data: msg });
		return scope.postMessage.mock.calls.map((c) => c[0] as WorkerOutMessage);
	};
}

function mail(id: string, subject: string, body = '', from = 'Bob bob@example.com'): MailSearchDoc {
	return { id, subject, from, to: 'Alice alice@example.com', body };
}

let send: Awaited<ReturnType<typeof loadWorker>>;

beforeEach(async () => {
	send = await loadWorker();
});

function search(query: string, limit?: number) {
	const [out] = send({ type: 'search', index: 'mail', query, requestId: 'r', limit });
	expect(out.type).toBe('searchResult');
	return (out as Extract<WorkerOutMessage, { type: 'searchResult' }>).hits;
}

describe('indexing and search', () => {
	it('reports progress and finds documents by subject, sender and body', () => {
		const out = send({
			type: 'index',
			index: 'mail',
			docs: [
				mail('e1', 'Quarterly budget', 'numbers for Q3'),
				mail('e2', 'Lunch on Friday', 'tacos?', 'Carol carol@example.com')
			]
		});
		expect(out).toEqual([{ type: 'progress', index: 'mail', docCount: 2 }]);

		expect(search('budget').map((h) => h.id)).toEqual(['e1']);
		expect(search('carol').map((h) => h.id)).toEqual(['e2']);
		expect(search('tacos').map((h) => h.id)).toEqual(['e2']);
		// Prefix matching, as the search box relies on it while typing.
		expect(search('quart').map((h) => h.id)).toEqual(['e1']);
		// Terms are ANDed.
		expect(search('budget tacos')).toEqual([]);
	});

	it('replaces a re-indexed document instead of duplicating it', () => {
		send({ type: 'index', index: 'mail', docs: [mail('e1', 'Old subject')] });
		const out = send({ type: 'index', index: 'mail', docs: [mail('e1', 'Renamed thread')] });

		expect(out).toEqual([{ type: 'progress', index: 'mail', docCount: 1 }]);
		expect(search('renamed').map((h) => h.id)).toEqual(['e1']);
		expect(search('old')).toEqual([]);
	});

	it('caps the number of hits at the requested limit', () => {
		const docs = Array.from({ length: 60 }, (_, i) => mail(`e${i}`, `invoice ${i}`));
		send({ type: 'index', index: 'mail', docs });

		expect(search('invoice')).toHaveLength(50);
		expect(search('invoice', 5)).toHaveLength(5);
	});

	it('answers a search on an index that does not exist with no hits', () => {
		const out = send({ type: 'search', index: 'docs', query: 'x', requestId: 'r-1' });
		expect(out).toEqual([{ type: 'searchResult', requestId: 'r-1', hits: [] }]);
	});

	it('keeps indexes apart', () => {
		send({ type: 'index', index: 'mail', docs: [mail('e1', 'roadmap')] });
		send({ type: 'index', index: 'docs', docs: [{ id: 'd1', title: 'roadmap', content: '' }] });

		const [docs] = send({ type: 'search', index: 'docs', query: 'roadmap', requestId: 'r' });
		expect(
			(docs as Extract<WorkerOutMessage, { type: 'searchResult' }>).hits.map((h) => h.id)
		).toEqual(['d1']);
	});

	it('reports a failing index batch as an error message', () => {
		const out = send({
			type: 'index',
			index: 'mail',
			docs: [{ subject: 'no id' } as unknown as MailSearchDoc]
		});
		expect(out).toHaveLength(1);
		expect(out[0]).toMatchObject({ type: 'error', source: 'index' });
	});
});

describe('remove', () => {
	it('removes documents and ignores unknown ids', () => {
		send({ type: 'index', index: 'mail', docs: [mail('e1', 'alpha'), mail('e2', 'alpha beta')] });
		expect(send({ type: 'remove', index: 'mail', ids: ['e1', 'nope'] })).toEqual([]);

		expect(search('alpha').map((h) => h.id)).toEqual(['e2']);
	});

	it('is a no-op on an index that does not exist', () => {
		expect(send({ type: 'remove', index: 'chat', ids: ['x'] })).toEqual([]);
	});
});

describe('snapshot and hydrate', () => {
	it('only snapshots an index that changed since the last snapshot', () => {
		expect(send({ type: 'snapshot', index: 'mail' })).toEqual([]); // no index yet

		send({ type: 'index', index: 'mail', docs: [mail('e1', 'alpha')] });
		const [snap] = send({ type: 'snapshot', index: 'mail' });
		expect(snap).toMatchObject({ type: 'snapshotData', index: 'mail', docCount: 1, cursor: '' });

		expect(send({ type: 'snapshot', index: 'mail' })).toEqual([]); // clean now

		send({ type: 'remove', index: 'mail', ids: ['e1'] });
		expect(send({ type: 'snapshot', index: 'mail' })).toHaveLength(1); // a removal dirties it
	});

	it('snapshots again after markDirty (a failed upload), and ignores unknown indexes', () => {
		send({ type: 'index', index: 'mail', docs: [mail('e1', 'alpha')] });
		expect(send({ type: 'snapshot', index: 'mail' })).toHaveLength(1);
		expect(send({ type: 'snapshot', index: 'mail' })).toEqual([]);

		expect(send({ type: 'markDirty', index: 'mail' })).toEqual([]);
		const [again] = send({ type: 'snapshot', index: 'mail' });
		expect(again).toMatchObject({ type: 'snapshotData', index: 'mail', docCount: 1 });

		expect(send({ type: 'markDirty', index: 'drive' })).toEqual([]);
		expect(send({ type: 'snapshot', index: 'drive' })).toEqual([]);
	});

	it('restores a snapshot into a fresh worker with its documents and stored fields', async () => {
		send({
			type: 'index',
			index: 'mail',
			docs: [mail('e1', 'Contract renewal', 'please sign by Friday'), mail('e2', 'Lunch')]
		});
		const [snap] = send({ type: 'snapshot', index: 'mail' });
		const { serialized } = snap as Extract<WorkerOutMessage, { type: 'snapshotData' }>;

		send = await loadWorker(); // a new page load
		const out = send({ type: 'hydrate', index: 'mail', serialized, cursor: 'state-9' });
		expect(out).toEqual([{ type: 'ready', index: 'mail', docCount: 2 }]);

		expect(search('contract').map((h) => h.id)).toEqual(['e1']);
		const [doc] = send({ type: 'getDoc', index: 'mail', id: 'e1', requestId: 'g' });
		expect(doc).toEqual({
			type: 'getDocResult',
			requestId: 'g',
			doc: {
				id: 'e1',
				subject: 'Contract renewal',
				from: 'Bob bob@example.com',
				body: 'please sign by Friday'
			}
		});

		// A hydrated index is clean until something changes; the cursor rides along.
		expect(send({ type: 'snapshot', index: 'mail' })).toEqual([]);
		send({ type: 'index', index: 'mail', docs: [mail('e3', 'new')] });
		const [next] = send({ type: 'snapshot', index: 'mail' });
		expect(next).toMatchObject({ cursor: 'state-9', docCount: 3 });
	});

	it('reports an unreadable snapshot as an error and leaves the index empty', () => {
		const out = send({ type: 'hydrate', index: 'mail', serialized: '{not json', cursor: '' });
		expect(out).toHaveLength(1);
		expect(out[0]).toMatchObject({ type: 'error', source: 'hydrate' });
		expect(search('anything')).toEqual([]);
	});
});

describe('getDoc and filterMissing', () => {
	it('returns null for an unknown id or index', () => {
		send({ type: 'index', index: 'mail', docs: [mail('e1', 'x')] });
		expect(send({ type: 'getDoc', index: 'mail', id: 'nope', requestId: 'a' })).toEqual([
			{ type: 'getDocResult', requestId: 'a', doc: null }
		]);
		expect(send({ type: 'getDoc', index: 'drive', id: 'e1', requestId: 'b' })).toEqual([
			{ type: 'getDocResult', requestId: 'b', doc: null }
		]);
	});

	it('only stores the fields the schema lists (drive keeps just the id)', () => {
		send({
			type: 'index',
			index: 'drive',
			docs: [{ id: 'f1', name: 'salaries.xlsx', content: '' }]
		});
		const [out] = send({ type: 'getDoc', index: 'drive', id: 'f1', requestId: 'g' });
		expect(out).toEqual({ type: 'getDocResult', requestId: 'g', doc: { id: 'f1' } });
	});

	it('reports which candidate ids the index does not hold yet', () => {
		send({ type: 'index', index: 'mail', docs: [mail('e1', 'x'), mail('e2', 'y')] });
		expect(
			send({ type: 'filterMissing', index: 'mail', ids: ['e1', 'e3', 'e2', 'e4'], requestId: 'f' })
		).toEqual([{ type: 'filterMissingResult', requestId: 'f', missing: ['e3', 'e4'] }]);
	});

	it('treats every id as missing when the index does not exist', () => {
		expect(send({ type: 'filterMissing', index: 'mail', ids: ['a', 'b'], requestId: 'f' })).toEqual(
			[{ type: 'filterMissingResult', requestId: 'f', missing: ['a', 'b'] }]
		);
	});
});

describe('destroy', () => {
	it('drops the index so nothing from the previous session can be found', () => {
		send({ type: 'index', index: 'mail', docs: [mail('e1', 'secret plans')] });
		expect(send({ type: 'destroy', index: 'mail' })).toEqual([]);

		expect(search('secret')).toEqual([]);
		expect(send({ type: 'snapshot', index: 'mail' })).toEqual([]);
		expect(send({ type: 'filterMissing', index: 'mail', ids: ['e1'], requestId: 'f' })).toEqual([
			{ type: 'filterMissingResult', requestId: 'f', missing: ['e1'] }
		]);
	});
});

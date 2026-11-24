import { describe, it, expect, vi } from 'vitest';
import { reconcileIndex, type ReconcilePage } from './reconcile.js';

interface Item {
	id: string;
}

// Build an async iterable of newest-first pages from a flat list.
async function* pagesOf(items: Item[], pageSize: number): AsyncIterable<ReconcilePage<Item>> {
	for (let i = 0; i < items.length; i += pageSize) {
		const slice = items.slice(i, i + pageSize);
		yield { items: slice, total: items.length };
	}
}

function harness(opts: { items: Item[]; known: Set<string>; pageSize?: number }) {
	const indexed: string[] = [];
	const decrypted: string[] = [];
	const filterMissing = vi.fn(async (ids: string[]) => ids.filter((id) => !opts.known.has(id)));
	const toDoc = vi.fn(async (item: Item) => {
		decrypted.push(item.id);
		return { id: item.id };
	});
	const index = vi.fn((docs: { id: string }[]) => {
		for (const d of docs) indexed.push(d.id);
	});
	const snapshot = vi.fn();

	const run = () =>
		reconcileIndex<Item, { id: string }>({
			pages: pagesOf(opts.items, opts.pageSize ?? 2),
			getId: (i) => i.id,
			filterMissing,
			toDoc,
			index,
			snapshot
		});

	return { run, filterMissing, toDoc, index, snapshot, indexed, decrypted };
}

describe('reconcileIndex', () => {
	it('skips an empty page without treating it as fully indexed', async () => {
		async function* pages(): AsyncIterable<ReconcilePage<Item>> {
			yield { items: [], total: 1 };
			yield { items: [{ id: 'a' }], total: 1 };
		}
		const filterMissing = vi.fn(async (ids: string[]) => ids);
		const index = vi.fn();
		const added = await reconcileIndex<Item, { id: string }>({
			pages: pages(),
			getId: (i) => i.id,
			filterMissing,
			toDoc: async (i) => ({ id: i.id }),
			index,
			snapshot: vi.fn()
		});
		expect(added).toBe(1);
		expect(filterMissing).toHaveBeenCalledOnce();
		expect(index).toHaveBeenCalledWith([{ id: 'a' }]);
	});

	it('indexes only the docs the index is missing', async () => {
		const items = [{ id: 'c' }, { id: 'b' }, { id: 'a' }]; // newest-first
		const h = harness({ items, known: new Set(['b', 'a']), pageSize: 3 });

		const added = await h.run();

		expect(added).toBe(1);
		expect(h.indexed).toEqual(['c']);
		// Only the missing doc is decrypted/built — never the already-known ones.
		expect(h.decrypted).toEqual(['c']);
		expect(h.snapshot).toHaveBeenCalledOnce();
	});

	it('stops early once a whole page is already covered', async () => {
		// Newest-first: page1=[e,d] both new, page2=[c,b] fully covered → stop.
		// page3=[a] must never be fetched/checked.
		const items = [{ id: 'e' }, { id: 'd' }, { id: 'c' }, { id: 'b' }, { id: 'a' }];
		const h = harness({ items, known: new Set(['c', 'b', 'a']), pageSize: 2 });

		const added = await h.run();

		expect(added).toBe(2);
		expect(h.indexed).toEqual(['e', 'd']);
		// filterMissing called for page1 and page2 only — page3 skipped by early stop.
		expect(h.filterMissing).toHaveBeenCalledTimes(2);
	});

	it('does not snapshot when nothing was missing', async () => {
		const items = [{ id: 'b' }, { id: 'a' }];
		const h = harness({ items, known: new Set(['b', 'a']), pageSize: 2 });

		const added = await h.run();

		expect(added).toBe(0);
		expect(h.indexed).toEqual([]);
		expect(h.snapshot).not.toHaveBeenCalled();
	});

	it('indexes everything when the index is empty', async () => {
		const items = [{ id: 'c' }, { id: 'b' }, { id: 'a' }];
		const h = harness({ items, known: new Set(), pageSize: 2 });

		const added = await h.run();

		expect(added).toBe(3);
		expect(h.indexed).toEqual(['c', 'b', 'a']);
		expect(h.snapshot).toHaveBeenCalledOnce();
	});

	it('handles a partially-covered page without stopping early', async () => {
		// page1=[d,c] where c is known, d missing → index d, keep going.
		// page2=[b,a] both missing → index both.
		const items = [{ id: 'd' }, { id: 'c' }, { id: 'b' }, { id: 'a' }];
		const h = harness({ items, known: new Set(['c']), pageSize: 2 });

		const added = await h.run();

		expect(added).toBe(3);
		expect(h.indexed).toEqual(['d', 'b', 'a']);
		expect(h.filterMissing).toHaveBeenCalledTimes(2);
	});

	it('skips empty pages without calling filterMissing', async () => {
		const h = harness({ items: [], known: new Set(), pageSize: 2 });
		const added = await h.run();
		expect(added).toBe(0);
		expect(h.filterMissing).not.toHaveBeenCalled();
		expect(h.snapshot).not.toHaveBeenCalled();
	});
});

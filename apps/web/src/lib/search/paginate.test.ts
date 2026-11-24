import { describe, it, expect, vi } from 'vitest';
import { paginateAll, type Page } from './paginate.js';

// Build a fetchPage backed by a flat array. `total` is whatever the fake
// server reports — deliberately decoupled from the real length so we can
// prove the pager does NOT depend on it.
function fakeServer(items: number[], reportedTotal: number) {
	return vi.fn(async (position: number, limit: number): Promise<Page<number>> => ({
		items: items.slice(position, position + limit),
		total: reportedTotal
	}));
}

async function collect(gen: AsyncGenerator<Page<number>>): Promise<number[]> {
	const out: number[] = [];
	for await (const page of gen) out.push(...page.items);
	return out;
}

describe('paginateAll', () => {
	it('pages through every item even when the server reports total=0', async () => {
		// This is the exact regression: EmailQueryAll returned total=0, so the
		// old `position < total` loop stopped after the first page.
		const items = Array.from({ length: 130 }, (_, i) => i);
		const fetchPage = fakeServer(items, 0);

		const all = await collect(paginateAll({ fetchPage, pageSize: 50 }));

		expect(all).toEqual(items);
		// 50, 50, 30 (short page stops it) — three calls.
		expect(fetchPage).toHaveBeenCalledTimes(3);
	});

	it('ignores an inaccurate (too-small) reported total', async () => {
		const items = Array.from({ length: 75 }, (_, i) => i);
		const fetchPage = fakeServer(items, 10); // lies: claims only 10

		const all = await collect(paginateAll({ fetchPage, pageSize: 50 }));

		expect(all).toEqual(items);
	});

	it('makes one extra empty fetch when length is an exact multiple of pageSize', async () => {
		const items = Array.from({ length: 100 }, (_, i) => i);
		const fetchPage = fakeServer(items, 0);

		const all = await collect(paginateAll({ fetchPage, pageSize: 50 }));

		expect(all).toEqual(items);
		// 50, 50, then an empty page (length 0 < 50) terminates.
		expect(fetchPage).toHaveBeenCalledTimes(3);
	});

	it('handles a single short page', async () => {
		const items = [1, 2, 3];
		const fetchPage = fakeServer(items, 0);

		const all = await collect(paginateAll({ fetchPage, pageSize: 50 }));

		expect(all).toEqual(items);
		expect(fetchPage).toHaveBeenCalledTimes(1);
	});

	it('handles an empty collection', async () => {
		const fetchPage = fakeServer([], 0);

		const all = await collect(paginateAll({ fetchPage, pageSize: 50 }));

		expect(all).toEqual([]);
		expect(fetchPage).toHaveBeenCalledTimes(1);
	});

	it('advances position by the number of items actually returned', async () => {
		const items = Array.from({ length: 120 }, (_, i) => i);
		const fetchPage = fakeServer(items, 0);

		await collect(paginateAll({ fetchPage, pageSize: 50 }));

		expect(fetchPage.mock.calls.map((c) => c[0])).toEqual([0, 50, 100]);
	});
});

const noSleep = async () => {};

describe('paginateAll resilience', () => {
	it('retries a transient page failure and then succeeds', async () => {
		const items = Array.from({ length: 30 }, (_, i) => i);
		let calls = 0;
		const fetchPage = vi.fn(async (position: number, limit: number): Promise<Page<number>> => {
			calls++;
			if (calls === 1) throw new Error('502');
			return { items: items.slice(position, position + limit), total: 0 };
		});

		const all = await collect(paginateAll({ fetchPage, pageSize: 50, sleep: noSleep }));

		expect(all).toEqual(items);
		expect(fetchPage).toHaveBeenCalledTimes(2); // 1 fail + 1 success
	});

	it('skips a page that fails all retries and continues with the rest', async () => {
		const items = Array.from({ length: 120 }, (_, i) => i);
		const skipped: number[] = [];
		const fetchPage = vi.fn(async (position: number, limit: number): Promise<Page<number>> => {
			if (position === 50) throw new Error('persistent 502');
			return { items: items.slice(position, position + limit), total: 0 };
		});

		const all = await collect(
			paginateAll({
				fetchPage,
				pageSize: 50,
				maxRetries: 2,
				sleep: noSleep,
				onSkip: (position) => skipped.push(position)
			})
		);

		// Window [50,100) is lost; [0,50) and [100,120) survive — best-effort.
		expect(all).toEqual([...items.slice(0, 50), ...items.slice(100)]);
		expect(skipped).toEqual([50]);
	});

	it('gives up after maxConsecutiveFailures rather than looping forever', async () => {
		const fetchPage = vi.fn(async (): Promise<Page<number>> => {
			throw new Error('backend down');
		});

		const all = await collect(
			paginateAll({
				fetchPage,
				pageSize: 50,
				maxRetries: 1,
				maxConsecutiveFailures: 3,
				sleep: noSleep
			})
		);

		expect(all).toEqual([]);
		// 3 pages attempted, each (1 + maxRetries) = 2 calls → 6 total.
		expect(fetchPage).toHaveBeenCalledTimes(6);
	});

	it('rethrows a fatal error at once, without retrying or skipping', async () => {
		class Fatal extends Error {}
		const fetchPage = vi.fn(async (): Promise<Page<number>> => {
			throw new Fatal('wrong account');
		});
		const onSkip = vi.fn();

		await expect(
			collect(
				paginateAll({
					fetchPage,
					pageSize: 50,
					maxRetries: 3,
					onSkip,
					isFatal: (err) => err instanceof Fatal,
					sleep: noSleep
				})
			)
		).rejects.toBeInstanceOf(Fatal);
		expect(fetchPage).toHaveBeenCalledTimes(1);
		expect(onSkip).not.toHaveBeenCalled();
	});

	it('resets the consecutive-failure counter after a success', async () => {
		const items = Array.from({ length: 200 }, (_, i) => i);
		const fetchPage = vi.fn(async (position: number, limit: number): Promise<Page<number>> => {
			// Fail every other window but never enough in a row to bail.
			if (position === 50 || position === 150) throw new Error('flaky');
			return { items: items.slice(position, position + limit), total: 0 };
		});

		const all = await collect(
			paginateAll({
				fetchPage,
				pageSize: 50,
				maxRetries: 1,
				maxConsecutiveFailures: 2,
				sleep: noSleep
			})
		);

		// Skips [50,100) and [150,200); keeps the rest.
		expect(all).toEqual([...items.slice(0, 50), ...items.slice(100, 150)]);
	});
});

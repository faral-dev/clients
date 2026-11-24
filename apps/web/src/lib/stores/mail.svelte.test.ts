import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '$lib/api/types.js';

// Run as if in the browser so persistence (depth restore) is exercised.
vi.mock('$app/env', () => ({ browser: true }));

// Minimal browser globals: with browser=true, config.ts reads window.__CONFIG__
// at import time (transitively pulled in via the api client chain).
Object.defineProperty(globalThis, 'window', {
	writable: true,
	value: { __CONFIG__: {}, addEventListener() {}, removeEventListener() {}, location: { href: '' } }
});

// localStorage mock (Map-backed) — survives vi.resetModules() so a "refresh" in
// a test can read what a prior module instance wrote.
const store = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
	writable: true,
	value: {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => store.set(k, v),
		removeItem: (k: string) => store.delete(k),
		clear: () => store.clear()
	}
});

// Shared api mocks we reconfigure per test.
const h = vi.hoisted(() => ({ queryEmails: vi.fn(), getMailboxes: vi.fn() }));

vi.mock('$lib/api/mail.js', () => ({ queryEmails: h.queryEmails, getMailboxes: h.getMailboxes }));
vi.mock('$lib/stores/realtime.svelte.js', () => ({
	realtime: { onReconnect: vi.fn(), connected: false }
}));
vi.mock('$lib/stores/ui.svelte.js', () => ({
	ui: {
		clearThreadSelection: vi.fn(),
		clearExpandedThreads: vi.fn(),
		isThreadExpanded: () => false,
		expandedThreadIds: new Set(),
		fullyExpandedThreadIds: new Set()
	}
}));
vi.mock('$lib/stores/auth.svelte.js', () => ({ auth: {} }));
vi.mock('$lib/stores/toast.svelte.js', () => ({
	toast: { show: vi.fn(), error: vi.fn(), success: vi.fn() }
}));
vi.mock('$lib/search/orchestrator.js', () => ({}));

function mkEmail(id: string): Email {
	return { id, threadId: `t-${id}`, receivedAt: '2026-01-01T00:00:00Z' } as unknown as Email;
}

function mkEmails(prefix: string, n: number): Email[] {
	return Array.from({ length: n }, (_, i) => mkEmail(`${prefix}-${i}`));
}

/** Serve queryEmails(position, limit) out of a flat fixture array (server reports total=0, like the real backend). */
function serveFrom(emails: Email[]) {
	h.queryEmails.mockImplementation(async (_mailboxId?: string, position = 0, limit = 50) => ({
		emails: emails.slice(position, position + limit),
		total: 0,
		position,
		threadCounts: {}
	}));
}

async function freshStore() {
	vi.resetModules();
	h.queryEmails.mockReset();
	h.getMailboxes.mockReset();
	const mod = await import('./mail.svelte.js');
	return mod.mail;
}

describe('mail store — list pagination / infinite scroll', () => {
	beforeEach(() => {
		store.clear();
		h.queryEmails.mockReset();
		h.getMailboxes.mockReset();
	});

	it('loads the first page and flags more when a full page comes back', async () => {
		const mail = await freshStore();
		serveFrom(mkEmails('a', 130));

		await mail.selectMailbox('mb1');

		expect(mail.emails.length).toBe(50);
		expect(mail.hasMoreEmails).toBe(true);
		expect(h.queryEmails).toHaveBeenCalledTimes(1);
		expect(h.queryEmails).toHaveBeenLastCalledWith('mb1', 0, 50);
	});

	it('stops paging and clears hasMore on a short first page', async () => {
		const mail = await freshStore();
		serveFrom(mkEmails('a', 30));

		await mail.selectMailbox('mb1');

		expect(mail.emails.length).toBe(30);
		expect(mail.hasMoreEmails).toBe(false);
		expect(h.queryEmails).toHaveBeenCalledTimes(1);
	});

	it('loadMoreEmails appends the next page', async () => {
		const mail = await freshStore();
		serveFrom(mkEmails('a', 80));

		await mail.selectMailbox('mb1');
		expect(mail.emails.length).toBe(50);

		await mail.loadMoreEmails();

		expect(mail.emails.length).toBe(80);
		expect(mail.hasMoreEmails).toBe(false); // 30 < 50 → end reached
		expect(h.queryEmails).toHaveBeenLastCalledWith('mb1', 50, 50);
	});

	it('loadMoreEmails is a no-op when the mailbox is fully loaded', async () => {
		const mail = await freshStore();
		serveFrom(mkEmails('a', 20));

		await mail.selectMailbox('mb1');
		expect(mail.hasMoreEmails).toBe(false);
		h.queryEmails.mockClear();

		await mail.loadMoreEmails();

		expect(h.queryEmails).not.toHaveBeenCalled();
		expect(mail.emails.length).toBe(20);
	});

	it('loadMoreEmails dedupes ids that overlap the previous page', async () => {
		const mail = await freshStore();
		const page0 = mkEmails('a', 50);
		// New mail shifted positions: page 1 repeats the last id of page 0, then 10 fresh.
		const page1 = [page0[49], ...mkEmails('b', 10)];
		h.queryEmails.mockImplementation(async (_mb?: string, position = 0) =>
			position === 0
				? { emails: page0, total: 0, position, threadCounts: {} }
				: { emails: page1, total: 0, position, threadCounts: {} }
		);

		await mail.selectMailbox('mb1');
		await mail.loadMoreEmails();

		const ids = mail.emails.map((e) => e.id);
		expect(new Set(ids).size).toBe(ids.length); // no duplicates
		expect(mail.emails.length).toBe(60); // 50 + 10 fresh (the repeat dropped)
	});

	it('a silent reload preserves the loaded depth instead of snapping back to one page', async () => {
		const mail = await freshStore();
		serveFrom(mkEmails('a', 130));

		await mail.selectMailbox('mb1'); // page 0 → 50
		await mail.loadMoreEmails(); // page 1 → 100
		expect(mail.emails.length).toBe(100);

		h.queryEmails.mockClear();
		await mail.loadEmailsWithOptions({ silent: true });

		expect(mail.emails.length).toBe(100); // depth preserved
		expect(mail.hasMoreEmails).toBe(true);
		// Refetched the two loaded pages from the top, not just one page.
		expect(h.queryEmails.mock.calls.map((c) => c[1])).toEqual([0, 50]);
	});

	it('drops a stale loadMore append when the mailbox switches mid-fetch', async () => {
		const mail = await freshStore();
		const mb1 = mkEmails('a', 80);
		const mb2 = mkEmails('z', 40);

		let releaseLoadMore: (v: {
			emails: Email[];
			total: number;
			position: number;
			threadCounts: Record<string, number>;
		}) => void;
		const pending = new Promise<{
			emails: Email[];
			total: number;
			position: number;
			threadCounts: Record<string, number>;
		}>((resolve) => (releaseLoadMore = resolve));

		h.queryEmails.mockImplementation(async (mailboxId?: string, position = 0, limit = 50) => {
			if (mailboxId === 'mb1' && position === 50) return pending; // loadMore for mb1 hangs
			const src = mailboxId === 'mb2' ? mb2 : mb1;
			return {
				emails: src.slice(position, position + limit),
				total: 0,
				position,
				threadCounts: {}
			};
		});

		await mail.selectMailbox('mb1'); // 50 loaded, hasMore true
		const more = mail.loadMoreEmails(); // starts, awaits the hung page-1 fetch
		await mail.selectMailbox('mb2'); // switches mailbox → bumps load seq, loads mb2

		releaseLoadMore!({ emails: mb1.slice(50, 100), total: 0, position: 50, threadCounts: {} });
		await more;

		// The stale mb1 page must NOT have been appended onto mb2's list.
		expect(mail.emails.every((e) => e.id.startsWith('z-'))).toBe(true);
		expect(mail.emails.length).toBe(40);
	});

	it('persists loaded depth and restores it on a mount-style reload', async () => {
		// Session 1: scroll to 100, which should persist the depth + active mailbox.
		let mail = await freshStore();
		serveFrom(mkEmails('a', 130));
		await mail.selectMailbox('mb1');
		await mail.loadMoreEmails();
		expect(mail.emails.length).toBe(100);
		expect(store.get('faral:mailLoadedCount')).toBe('100');
		expect(store.get('faral:mailboxId')).toBe('mb1');

		// Session 2 (refresh): new module instance, same localStorage, mount sequence.
		mail = await freshStore();
		serveFrom(mkEmails('a', 130));
		h.getMailboxes.mockResolvedValue([{ id: 'mb1', role: 'inbox', name: 'Inbox' }]);
		await mail.loadMailboxes();
		await mail.loadEmails();

		expect(mail.emails.length).toBe(100); // depth restored, not snapped back to 50
		expect(mail.hasMoreEmails).toBe(true);
		expect(h.queryEmails.mock.calls.map((c) => c[1])).toEqual([0, 50]); // two pages refetched
	});

	it('a mailbox switch resets depth to one page and clears the persisted count', async () => {
		const mail = await freshStore();
		serveFrom(mkEmails('a', 130));
		await mail.selectMailbox('mb1');
		await mail.loadMoreEmails();
		expect(store.get('faral:mailLoadedCount')).toBe('100');

		await mail.selectMailbox('mb2'); // switch → single page, regardless of prior depth

		expect(mail.emails.length).toBe(50);
		expect(store.has('faral:mailLoadedCount')).toBe(false); // cleared (<= one page)
	});
});

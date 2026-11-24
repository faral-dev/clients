// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/env', () => ({ browser: true }));

// Map-backed localStorage (Node's own global would shadow jsdom's). `broken` simulates storage
// that throws, as in private browsing or with site data blocked.
const storage = new Map<string, string>();
let broken = false;
Object.defineProperty(globalThis, 'localStorage', {
	writable: true,
	value: {
		getItem: (k: string) => {
			if (broken) throw new Error('SecurityError');
			return storage.get(k) ?? null;
		},
		setItem: (k: string, v: string) => {
			if (broken) throw new Error('QuotaExceededError');
			storage.set(k, v);
		},
		removeItem: (k: string) => storage.delete(k),
		clear: () => storage.clear()
	}
});

async function freshUI() {
	vi.resetModules();
	return (await import('./ui.svelte.js')).ui;
}

describe('ui store: sidebar', () => {
	beforeEach(() => {
		localStorage.clear();
		broken = false;
	});

	it('starts expanded on a first visit', async () => {
		const ui = await freshUI();
		expect(ui.sidebarCollapsed).toBe(false);
	});

	it('remembers a collapsed sidebar across a refresh', async () => {
		const ui = await freshUI();
		ui.toggleSidebar();
		expect(ui.sidebarCollapsed).toBe(true);
		expect(localStorage.getItem('faral:sidebarCollapsed')).toBe('1');

		const afterRefresh = await freshUI();
		expect(afterRefresh.sidebarCollapsed).toBe(true);

		afterRefresh.toggleSidebar();
		expect(localStorage.getItem('faral:sidebarCollapsed')).toBe('0');
		expect((await freshUI()).sidebarCollapsed).toBe(false);
	});

	it('treats anything but "1" as expanded', async () => {
		localStorage.setItem('faral:sidebarCollapsed', 'true');
		expect((await freshUI()).sidebarCollapsed).toBe(false);
	});

	it('works when storage is unavailable (private mode, blocked site data)', async () => {
		broken = true;
		const ui = await freshUI();
		expect(ui.sidebarCollapsed).toBe(false);
		ui.toggleSidebar();
		expect(ui.sidebarCollapsed).toBe(true);
	});
});

describe('ui store: mobile menu and focus', () => {
	it('opens, toggles and closes the mobile menu', async () => {
		const ui = await freshUI();
		expect(ui.mobileMenuOpen).toBe(false);
		ui.toggleMobileMenu();
		expect(ui.mobileMenuOpen).toBe(true);
		ui.closeMobileMenu();
		expect(ui.mobileMenuOpen).toBe(false);
	});

	it('tracks the focused row, starting with none', async () => {
		const ui = await freshUI();
		expect(ui.focusedEmailIndex).toBe(-1);
		ui.focusedEmailIndex = 4;
		expect(ui.focusedEmailIndex).toBe(4);
	});
});

describe('ui store: thread selection', () => {
	it('toggles single threads and remembers the anchor', async () => {
		const ui = await freshUI();
		ui.toggleThreadSelection('t1');
		ui.toggleThreadSelection('t2');
		expect(ui.selectionCount).toBe(2);
		expect(ui.isThreadSelected('t1')).toBe(true);
		expect(ui.lastSelectedThreadId).toBe('t2');

		ui.toggleThreadSelection('t1');
		expect(ui.isThreadSelected('t1')).toBe(false);
		expect(ui.selectionCount).toBe(1);
		expect(ui.lastSelectedThreadId).toBe('t1');
	});

	it('shift-click selects the range between the anchor and the target, in either direction', async () => {
		const ui = await freshUI();
		const list = ['a', 'b', 'c', 'd', 'e'];
		ui.toggleThreadSelection('d');
		ui.rangeSelectThreads(list, 'b');
		expect([...ui.selectedThreadIds].sort()).toEqual(['b', 'c', 'd']);
		expect(ui.lastSelectedThreadId).toBe('b');

		ui.rangeSelectThreads(list, 'e');
		expect([...ui.selectedThreadIds].sort()).toEqual(['b', 'c', 'd', 'e']);
	});

	it('shift-click without an anchor, or with one that is no longer listed, selects just the target', async () => {
		const ui = await freshUI();
		ui.rangeSelectThreads(['a', 'b', 'c'], 'b');
		expect([...ui.selectedThreadIds]).toEqual(['b']);

		ui.toggleThreadSelection('gone'); // anchor not in the list below
		ui.clearThreadSelection();
		ui.toggleThreadSelection('gone');
		ui.rangeSelectThreads(['a', 'b', 'c'], 'c');
		expect([...ui.selectedThreadIds].sort()).toEqual(['c', 'gone']);
	});

	it('selects all and clears, dropping the anchor', async () => {
		const ui = await freshUI();
		ui.toggleThreadSelection('x');
		ui.selectAllThreads(['a', 'b', 'c']);
		expect(ui.selectionCount).toBe(3);
		expect(ui.isThreadSelected('x')).toBe(false);
		expect(ui.lastSelectedThreadId).toBeNull();
		ui.clearThreadSelection();
		expect(ui.selectionCount).toBe(0);
	});
});

describe('ui store: thread expansion', () => {
	it('expands, fully expands and collapses, resetting "show more" on collapse', async () => {
		const ui = await freshUI();
		ui.toggleThreadExpansion('t');
		expect(ui.isThreadExpanded('t')).toBe(true);
		ui.fullyExpandThread('t');
		expect(ui.fullyExpandedThreadIds.has('t')).toBe(true);

		ui.toggleThreadExpansion('t');
		expect(ui.isThreadExpanded('t')).toBe(false);
		expect(ui.fullyExpandedThreadIds.has('t')).toBe(false);
	});

	it('collapseThread only acts on an expanded thread', async () => {
		const ui = await freshUI();
		ui.collapseThread('never-open');
		expect(ui.expandedThreadIds.size).toBe(0);

		ui.toggleThreadExpansion('t');
		ui.toggleThreadExpansion('u');
		ui.fullyExpandThread('t');
		ui.collapseThread('t');
		expect([...ui.expandedThreadIds]).toEqual(['u']);
		expect(ui.fullyExpandedThreadIds.has('t')).toBe(false);

		ui.collapseThread('u');
		expect(ui.expandedThreadIds.size).toBe(0);
	});

	it('clears every expansion at once', async () => {
		const ui = await freshUI();
		ui.toggleThreadExpansion('a');
		ui.fullyExpandThread('a');
		ui.clearExpandedThreads();
		expect(ui.expandedThreadIds.size).toBe(0);
		expect(ui.fullyExpandedThreadIds.size).toBe(0);
	});
});

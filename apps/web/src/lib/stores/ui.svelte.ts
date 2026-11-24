import { browser } from '$app/env';

const STORAGE_KEY_SIDEBAR = 'faral:sidebarCollapsed';

function readSidebarCollapsed(): boolean {
	if (!browser) return false;
	try {
		return localStorage.getItem(STORAGE_KEY_SIDEBAR) === '1';
	} catch {
		return false;
	}
}

let sidebarCollapsed = $state(readSidebarCollapsed());
let mobileMenuOpen = $state(false);
let focusedIndex = $state(-1);
let selectedThreadIds = $state<Set<string>>(new Set());
let lastSelectedThreadId = $state<string | null>(null);
let expandedThreadIds = $state<Set<string>>(new Set());
let fullyExpandedThreadIds = $state<Set<string>>(new Set());

export const ui = {
	get sidebarCollapsed() {
		return sidebarCollapsed;
	},
	get mobileMenuOpen() {
		return mobileMenuOpen;
	},
	get focusedEmailIndex() {
		return focusedIndex;
	},
	set focusedEmailIndex(value: number) {
		focusedIndex = value;
	},
	get selectedThreadIds() {
		return selectedThreadIds;
	},
	get selectionCount() {
		return selectedThreadIds.size;
	},
	get lastSelectedThreadId() {
		return lastSelectedThreadId;
	},

	toggleSidebar() {
		sidebarCollapsed = !sidebarCollapsed;
		if (browser) {
			try {
				localStorage.setItem(STORAGE_KEY_SIDEBAR, sidebarCollapsed ? '1' : '0');
			} catch {
				/* quota exceeded */
			}
		}
	},

	toggleMobileMenu() {
		mobileMenuOpen = !mobileMenuOpen;
	},

	closeMobileMenu() {
		mobileMenuOpen = false;
	},

	toggleThreadSelection(threadId: string) {
		const next = new Set(selectedThreadIds);
		if (next.has(threadId)) {
			next.delete(threadId);
		} else {
			next.add(threadId);
		}
		selectedThreadIds = next;
		lastSelectedThreadId = threadId;
	},

	/** Shift+click range select: select all threads between last selected and target. */
	rangeSelectThreads(threadIds: string[], targetThreadId: string) {
		if (!lastSelectedThreadId) {
			this.toggleThreadSelection(targetThreadId);
			return;
		}
		const lastIdx = threadIds.indexOf(lastSelectedThreadId);
		const targetIdx = threadIds.indexOf(targetThreadId);
		if (lastIdx === -1 || targetIdx === -1) {
			this.toggleThreadSelection(targetThreadId);
			return;
		}
		const start = Math.min(lastIdx, targetIdx);
		const end = Math.max(lastIdx, targetIdx);
		const next = new Set(selectedThreadIds);
		for (let i = start; i <= end; i++) {
			next.add(threadIds[i]);
		}
		selectedThreadIds = next;
		lastSelectedThreadId = targetThreadId;
	},

	selectAllThreads(threadIds: string[]) {
		selectedThreadIds = new Set(threadIds);
		lastSelectedThreadId = null;
	},

	clearThreadSelection() {
		selectedThreadIds = new Set();
		lastSelectedThreadId = null;
	},

	isThreadSelected(threadId: string) {
		return selectedThreadIds.has(threadId);
	},

	get expandedThreadIds() {
		return expandedThreadIds;
	},

	get fullyExpandedThreadIds() {
		return fullyExpandedThreadIds;
	},

	isThreadExpanded(threadId: string) {
		return expandedThreadIds.has(threadId);
	},

	fullyExpandThread(threadId: string) {
		const next = new Set(fullyExpandedThreadIds);
		next.add(threadId);
		fullyExpandedThreadIds = next;
	},

	toggleThreadExpansion(threadId: string) {
		const next = new Set(expandedThreadIds);
		if (next.has(threadId)) {
			next.delete(threadId);
			// Also reset fully-expanded state on collapse
			if (fullyExpandedThreadIds.has(threadId)) {
				const nextFull = new Set(fullyExpandedThreadIds);
				nextFull.delete(threadId);
				fullyExpandedThreadIds = nextFull;
			}
		} else {
			next.add(threadId);
		}
		expandedThreadIds = next;
	},

	collapseThread(threadId: string) {
		if (!expandedThreadIds.has(threadId)) return;
		const next = new Set(expandedThreadIds);
		next.delete(threadId);
		expandedThreadIds = next;
		// Also reset fully-expanded state
		if (fullyExpandedThreadIds.has(threadId)) {
			const nextFull = new Set(fullyExpandedThreadIds);
			nextFull.delete(threadId);
			fullyExpandedThreadIds = nextFull;
		}
	},

	clearExpandedThreads() {
		expandedThreadIds = new Set();
		fullyExpandedThreadIds = new Set();
	}
};

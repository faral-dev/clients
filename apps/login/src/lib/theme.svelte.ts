import { browser } from '$app/env';

export type ResolvedTheme = 'light' | 'dark';

// Shared with the web app and the FOUC script in app.html. The web app also writes
// 'system' here; login resolves that against the OS preference rather than ignoring it.
const STORAGE_KEY = 'faral-theme';

function systemPrefersDark(): boolean {
	return browser && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

/** The stored choice, resolving an absent or 'system' value against the OS preference. */
function readStoredTheme(): ResolvedTheme {
	if (!browser) return 'dark';
	let saved: string | null = null;
	try {
		saved = localStorage.getItem(STORAGE_KEY);
	} catch {
		// storage unavailable (private mode, blocked cookies) — fall back to the OS
	}
	if (saved === 'light' || saved === 'dark') return saved;
	return systemPrefersDark() ? 'dark' : 'light';
}

function apply(value: ResolvedTheme) {
	if (!browser) return;
	document.documentElement.setAttribute('data-theme', value);
}

let current = $state<ResolvedTheme>('dark');

export const theme = {
	get current(): ResolvedTheme {
		return current;
	},

	get isDark(): boolean {
		return current === 'dark';
	},

	/**
	 * Resolve the stored preference and apply it. Call once on mount. The FOUC script in
	 * app.html has already set the attribute, so this only syncs component state — it will
	 * not repaint.
	 */
	init() {
		current = readStoredTheme();
		apply(current);
	},

	set(value: ResolvedTheme) {
		current = value;
		apply(value);
		try {
			localStorage.setItem(STORAGE_KEY, value);
		} catch {
			// storage unavailable — the choice applies for this page view only
		}
	},

	toggle() {
		theme.set(current === 'dark' ? 'light' : 'dark');
	}
};

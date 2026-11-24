// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/env', () => ({ browser: true }));

// Map-backed localStorage (Node's own global would shadow jsdom's).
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

// jsdom has no matchMedia: a controllable "prefers-color-scheme: dark" query.
let systemDark = false;
let schemeListener: ((e: { matches: boolean }) => void) | null = null;
Object.defineProperty(window, 'matchMedia', {
	writable: true,
	value: (query: string) => ({
		matches: query.includes('dark') ? systemDark : false,
		addEventListener: (_: string, cb: (e: { matches: boolean }) => void) => {
			schemeListener = cb;
		}
	})
});

async function freshPreferences() {
	vi.resetModules();
	return (await import('./preferences.svelte.js')).preferences;
}

const html = () => document.documentElement;

describe('preferences store', () => {
	beforeEach(() => {
		storage.clear();
		broken = false;
		systemDark = false;
		schemeListener = null;
		html().removeAttribute('data-theme');
		html().removeAttribute('data-density');
	});

	it('defaults to the system theme, default density and the right-hand reading pane', async () => {
		const prefs = await freshPreferences();
		expect(prefs.theme).toBe('system');
		expect(prefs.density).toBe('default');
		expect(prefs.layoutMode).toBe('right');
		expect(prefs.resolvedTheme).toBe('light');
		expect(html().getAttribute('data-theme')).toBe('light');
		expect(html().getAttribute('data-density')).toBe('default');
	});

	it('follows the OS colour scheme while set to system, live', async () => {
		systemDark = true;
		const prefs = await freshPreferences();
		expect(prefs.resolvedTheme).toBe('dark');
		expect(html().getAttribute('data-theme')).toBe('dark');

		schemeListener!({ matches: false });
		expect(prefs.resolvedTheme).toBe('light');
		expect(html().getAttribute('data-theme')).toBe('light');
	});

	it('an explicit theme overrides the OS', async () => {
		systemDark = true;
		const prefs = await freshPreferences();
		prefs.setTheme('light');
		expect(prefs.resolvedTheme).toBe('light');
		expect(html().getAttribute('data-theme')).toBe('light');
	});

	it('restores every choice after a refresh', async () => {
		const prefs = await freshPreferences();
		prefs.setTheme('dark');
		prefs.setDensity('compact');
		prefs.setLayoutMode('bottom');
		expect(html().getAttribute('data-density')).toBe('compact');

		html().removeAttribute('data-theme');
		html().removeAttribute('data-density');
		const reloaded = await freshPreferences();
		expect(reloaded.theme).toBe('dark');
		expect(reloaded.density).toBe('compact');
		expect(reloaded.layoutMode).toBe('bottom');
		expect(html().getAttribute('data-theme')).toBe('dark');
		expect(html().getAttribute('data-density')).toBe('compact');
	});

	it('ignores stored values it does not know instead of applying them', async () => {
		storage.set('faral-theme', 'purple');
		storage.set('faral-density', 'huge');
		storage.set('faral-layout', 'left');
		const prefs = await freshPreferences();
		expect(prefs.theme).toBe('system');
		expect(prefs.density).toBe('default');
		expect(prefs.layoutMode).toBe('right');
		expect(html().getAttribute('data-theme')).toBe('light');
		expect(html().getAttribute('data-density')).toBe('default');
	});

	it('still loads and applies changes when storage is unavailable', async () => {
		broken = true;
		const prefs = await freshPreferences();
		expect(prefs.theme).toBe('system');
		prefs.setTheme('dark');
		prefs.setDensity('comfortable');
		prefs.setLayoutMode('off');
		expect(prefs.theme).toBe('dark');
		expect(prefs.layoutMode).toBe('off');
		expect(html().getAttribute('data-theme')).toBe('dark');
		expect(html().getAttribute('data-density')).toBe('comfortable');
	});

	it('cycles light → dark → system → light', async () => {
		const prefs = await freshPreferences();
		prefs.setTheme('light');
		prefs.cycleTheme();
		expect(prefs.theme).toBe('dark');
		prefs.cycleTheme();
		expect(prefs.theme).toBe('system');
		prefs.cycleTheme();
		expect(prefs.theme).toBe('light');
		expect(storage.get('faral-theme')).toBe('light');
	});
});

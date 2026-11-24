import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/env', () => ({ browser: true }));

// Map-backed localStorage. The behaviour under test is that a chosen theme survives a
// reload, so the store has to be observable rather than stubbed away.
const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
	writable: true,
	value: {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => storage.set(k, v),
		removeItem: (k: string) => storage.delete(k),
		clear: () => storage.clear()
	}
});

let prefersDark = false;
Object.defineProperty(globalThis, 'window', {
	writable: true,
	value: {
		matchMedia: (q: string) => ({ matches: q.includes('dark') && prefersDark })
	}
});

const attributes = new Map<string, string>();
Object.defineProperty(globalThis, 'document', {
	writable: true,
	value: {
		documentElement: {
			setAttribute: (k: string, v: string) => attributes.set(k, v),
			getAttribute: (k: string) => attributes.get(k) ?? null
		}
	}
});

async function freshTheme() {
	vi.resetModules();
	return (await import('./theme.svelte.js')).theme;
}

describe('theme', () => {
	beforeEach(() => {
		storage.clear();
		attributes.clear();
		prefersDark = false;
	});

	it('falls back to the OS preference when nothing is stored', async () => {
		prefersDark = true;
		const theme = await freshTheme();
		theme.init();
		expect(theme.current).toBe('dark');
		expect(attributes.get('data-theme')).toBe('dark');
	});

	it('prefers an explicit stored choice over the OS preference', async () => {
		prefersDark = true;
		storage.set('faral-theme', 'light');
		const theme = await freshTheme();
		theme.init();
		expect(theme.current).toBe('light');
		expect(attributes.get('data-theme')).toBe('light');
	});

	// The web app writes 'system' to the same key. Login has no system option of its own, so
	// it has to resolve that value rather than treat it as an unknown string.
	it("resolves the web app's 'system' value against the OS preference", async () => {
		storage.set('faral-theme', 'system');
		prefersDark = true;
		const theme = await freshTheme();
		theme.init();
		expect(theme.current).toBe('dark');
	});

	it('toggling applies the new theme and persists it for the next page load', async () => {
		const theme = await freshTheme();
		theme.init();
		expect(theme.current).toBe('light');

		theme.toggle();
		expect(theme.current).toBe('dark');
		expect(theme.isDark).toBe(true);
		expect(attributes.get('data-theme')).toBe('dark');
		expect(storage.get('faral-theme')).toBe('dark');

		// A reload reads the stored value back.
		const reloaded = await freshTheme();
		reloaded.init();
		expect(reloaded.current).toBe('dark');
	});

	it('still applies a theme when storage is unavailable', async () => {
		const theme = await freshTheme();
		const blocked = () => {
			throw new Error('storage disabled');
		};
		Object.defineProperty(globalThis, 'localStorage', {
			writable: true,
			value: { getItem: blocked, setItem: blocked, removeItem: blocked, clear: blocked }
		});

		expect(() => theme.init()).not.toThrow();
		expect(attributes.get('data-theme')).toBe('light');

		expect(() => theme.set('dark')).not.toThrow();
		expect(theme.current).toBe('dark');
		expect(attributes.get('data-theme')).toBe('dark');

		// Restore for the remaining tests.
		Object.defineProperty(globalThis, 'localStorage', {
			writable: true,
			value: {
				getItem: (k: string) => storage.get(k) ?? null,
				setItem: (k: string, v: string) => storage.set(k, v),
				removeItem: (k: string) => storage.delete(k),
				clear: () => storage.clear()
			}
		});
	});
});

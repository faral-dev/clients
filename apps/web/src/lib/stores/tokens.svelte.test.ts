// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

// In the browser the session and KMS tokens live in sessionStorage: they survive a reload of
// the tab and are gone when it closes. A child window opened by the app gets a copy of the
// opener's sessionStorage from the browser. Tokens are never read from the URL.

async function load() {
	vi.resetModules();
	return (await import('./tokens.svelte.js')).tokens;
}

beforeEach(() => {
	sessionStorage.clear();
	window.history.replaceState(null, '', '/');
});

describe('tokens', () => {
	it('start empty and restore what the tab stored', async () => {
		const tokens = await load();
		expect(tokens.initialized).toBe(true);
		expect(tokens.sessionToken).toBeNull();

		tokens.setSession('sess-1');
		tokens.setKMS('kms-access', 'kms-refresh');
		const reloaded = await load();
		expect(reloaded.sessionToken).toBe('sess-1');
		expect(reloaded.kmsAccessToken).toBe('kms-access');
		expect(reloaded.kmsRefreshToken).toBe('kms-refresh');
	});

	it('update the KMS access token alone', async () => {
		const tokens = await load();
		tokens.setKMS('a1', 'r1');
		tokens.updateKMSAccess('a2');
		expect(tokens.kmsAccessToken).toBe('a2');
		expect(tokens.kmsRefreshToken).toBe('r1');
		expect(sessionStorage.getItem('kms-access-token')).toBe('a2');
	});

	it('are wiped from memory and storage on clear', async () => {
		const tokens = await load();
		tokens.setSession('sess-1');
		tokens.setKMS('a', 'r');
		tokens.clear();
		expect([tokens.sessionToken, tokens.kmsAccessToken, tokens.kmsRefreshToken]).toEqual([
			null,
			null,
			null
		]);
		expect(sessionStorage.length).toBe(0);
		expect((await load()).sessionToken).toBeNull();
	});

	it("are never taken from the URL, so a link cannot sign a tab into its maker's account", async () => {
		const payload = encodeURIComponent(JSON.stringify({ s: 'attacker-sess', ka: 'a', kr: 'r' }));
		window.history.replaceState(null, '', `/mail?__tokens=${payload}`);

		const tokens = await load();
		expect(tokens.sessionToken).toBeNull();
		expect(tokens.kmsAccessToken).toBeNull();
		expect(sessionStorage.getItem('session-token')).toBeNull();
	});
});

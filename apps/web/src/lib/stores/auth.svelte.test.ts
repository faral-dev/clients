// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Who is signed in, decided on load: an existing session token, or a one-time auth code the
// OIDC callback put in the URL. A session the server no longer accepts is dropped, and the
// vault is unlocked through the login broker when this tab has no key yet.

const h = vi.hoisted(() => ({
	getSession: vi.fn(),
	exchangeAuthCode: vi.fn(),
	logout: vi.fn(),
	vault: { ensureReady: vi.fn(), unlockFromLogin: vi.fn(), lock: vi.fn() },
	agent: { wipeLocal: vi.fn() }
}));

vi.mock('$lib/api/auth.js', () => ({
	getSession: h.getSession,
	exchangeAuthCode: h.exchangeAuthCode,
	logout: h.logout
}));
vi.mock('$lib/vault/vault.svelte.js', () => ({ vault: h.vault }));
vi.mock('$lib/stores/agent.svelte.js', () => ({ agentStore: h.agent }));

async function load() {
	vi.resetModules();
	const { auth } = await import('./auth.svelte.js');
	const { tokens } = await import('./tokens.svelte.js');
	return { auth, tokens };
}

const alice = { email: 'zq1-alba@faralmail.com', name: 'Alice', tenantType: 'organization' };

beforeEach(() => {
	sessionStorage.clear();
	window.history.replaceState(null, '', '/');
	for (const fn of [
		h.getSession,
		h.exchangeAuthCode,
		h.logout,
		h.vault.ensureReady,
		h.vault.unlockFromLogin
	])
		fn.mockReset();
	h.vault.ensureReady.mockResolvedValue(true);
	globalThis.fetch = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
});

describe('checkSession', () => {
	it('is signed out without a token, and never asks the server', async () => {
		const { auth } = await load();
		await auth.checkSession();
		expect(auth.isAuthenticated).toBe(false);
		expect(auth.loading).toBe(false);
		expect(h.getSession).not.toHaveBeenCalled();
	});

	it('redeems the one-time code from the URL and removes it', async () => {
		window.history.replaceState(null, '', '/?auth_code=code-1');
		h.exchangeAuthCode.mockResolvedValue({ session_token: 'sess-1', expires_in: 3600 });
		h.getSession.mockResolvedValue(alice);

		const { auth, tokens } = await load();
		await auth.checkSession();

		expect(h.exchangeAuthCode).toHaveBeenCalledWith('code-1');
		expect(tokens.sessionToken).toBe('sess-1');
		expect(window.location.search, 'the code is not left in the address bar').toBe('');
		expect(auth.user).toEqual(alice);
		expect(auth.isOrganization).toBe(true);
		expect(auth.vaultReady).toBe(true);
	});

	it('stays signed out when the code was already used', async () => {
		window.history.replaceState(null, '', '/?auth_code=used');
		h.exchangeAuthCode.mockRejectedValue(new Error('401'));
		const { auth } = await load();
		await auth.checkSession();
		expect(auth.isAuthenticated).toBe(false);
		expect(h.getSession).not.toHaveBeenCalled();
	});

	it('unlocks the vault through the login broker when this tab has no key', async () => {
		sessionStorage.setItem('session-token', 'sess-1');
		h.getSession.mockResolvedValue(alice);
		h.vault.ensureReady.mockResolvedValue(false);
		const { auth } = await load();
		await auth.checkSession();
		expect(h.vault.unlockFromLogin).toHaveBeenCalledTimes(1);
		expect(auth.isAuthenticated).toBe(true);
	});

	it('drops a session the server refuses', async () => {
		sessionStorage.setItem('session-token', 'revoked');
		h.getSession.mockRejectedValue(new Error('401'));
		const { auth, tokens } = await load();
		await auth.checkSession();
		expect(auth.user).toBeNull();
		expect(tokens.sessionToken).toBeNull();
		expect(sessionStorage.getItem('session-token')).toBeNull();
	});
});

describe('logout', () => {
	it('clears the server-side vault blob, signs out and forgets the tokens', async () => {
		sessionStorage.setItem('session-token', 'sess-1');
		h.getSession.mockResolvedValue(alice);
		const { auth, tokens } = await load();
		await auth.checkSession();

		await auth.logout();

		expect(globalThis.fetch).toHaveBeenCalledWith(
			'/api/vault/session-blob',
			expect.objectContaining({
				method: 'DELETE',
				headers: { Authorization: 'Bearer sess-1' }
			})
		);
		expect(h.logout).toHaveBeenCalled();
		expect(auth.user).toBeNull();
		expect(tokens.sessionToken).toBeNull();
	});

	it('forgets the tokens even when the server cannot be reached', async () => {
		sessionStorage.setItem('session-token', 'sess-1');
		globalThis.fetch = vi.fn().mockRejectedValue(new Error('offline'));
		h.logout.mockRejectedValue(new Error('offline'));
		const { auth, tokens } = await load();
		await expect(auth.logout()).rejects.toThrow('offline');
		expect(tokens.sessionToken).toBeNull();
	});
});

// Signing out always ends on the sign-in page, whatever the server said: a tab that is signed
// out and still showing the app is of no use.
describe('signOut', () => {
	function watchNavigation() {
		const location = { href: '' };
		vi.stubGlobal('location', location);
		Object.defineProperty(window, 'location', {
			value: location,
			configurable: true,
			writable: true
		});
		return location;
	}

	it('locks the keys, signs out and goes to the sign-in page', async () => {
		sessionStorage.setItem('session-token', 'sess-1');
		h.getSession.mockResolvedValue(alice);
		h.vault.lock.mockReset().mockResolvedValue(undefined);
		const { auth, tokens } = await load();
		await auth.checkSession();
		const location = watchNavigation();

		await auth.signOut();

		expect(h.vault.lock).toHaveBeenCalled();
		expect(h.agent.wipeLocal).toHaveBeenCalled();
		expect(h.logout).toHaveBeenCalled();
		expect(tokens.sessionToken).toBeNull();
		expect(location.href).toBe('/api/auth/oidc/login');
	});

	it('still goes to the sign-in page when the server refuses or the keys cannot be locked', async () => {
		sessionStorage.setItem('session-token', 'sess-1');
		h.logout.mockRejectedValue(new Error('401'));
		h.vault.lock.mockReset().mockRejectedValue(new Error('broken'));
		h.agent.wipeLocal.mockReset().mockRejectedValue(new Error('storage blocked'));
		const { auth, tokens } = await load();
		const location = watchNavigation();

		await expect(auth.signOut()).resolves.toBeUndefined();
		expect(tokens.sessionToken).toBeNull();
		expect(location.href).toBe('/api/auth/oidc/login');
	});
});

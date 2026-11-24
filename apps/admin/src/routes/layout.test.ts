// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';

// The layout decides whether the portal renders at all. Administration needs a session issued to
// the admin portal: anything else signs in again once, and a second miss is a configuration
// problem the portal explains rather than redirecting forever.

const h = vi.hoisted(() => ({ reauthenticate: vi.fn(), unlock: vi.fn(async () => true) }));
vi.mock('$lib/api.js', () => ({ reauthenticate: h.reauthenticate }));
vi.mock('$lib/crypto/vault.svelte.js', () => ({
	vault: { unlockFromLogin: h.unlock, lock: vi.fn() }
}));
vi.mock('$app/state', () => ({ page: { url: new URL('https://admin.acme.test/') } }));

import Layout from './+layout.svelte';

let component: ReturnType<typeof mount> | undefined;

function serveSession(portal: string | undefined) {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({
				email: 'owner@acme.test',
				role: 'org_owner',
				tenantType: 'organization',
				portal
			})
		}))
	);
}

beforeEach(() => {
	vi.clearAllMocks();
	sessionStorage.clear();
	sessionStorage.setItem('faral_admin_session', 'token');
	window.matchMedia ??= ((query: string) => ({
		matches: false,
		media: query,
		addEventListener() {},
		removeEventListener() {}
	})) as unknown as typeof window.matchMedia;
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
});

function render() {
	component = mount(Layout, { target: document.body, props: { children: (() => {}) as never } });
}

it('opens the portal for an admin-portal session', async () => {
	serveSession('admin');
	render();
	await vi.waitFor(() =>
		expect(document.querySelector('nav[aria-label="Organization administration"]')).not.toBeNull()
	);
	expect(h.reauthenticate).not.toHaveBeenCalled();
	expect(h.unlock).toHaveBeenCalledWith('token');
	expect(document.querySelector('[role="alert"]')).toBeNull();
});

it('signs in again for a session issued to another app, without unlocking anything', async () => {
	serveSession('app');
	render();
	await vi.waitFor(() => expect(h.reauthenticate).toHaveBeenCalledTimes(1));
	expect(h.unlock).not.toHaveBeenCalled();
	expect(document.querySelector('nav')).toBeNull();
});

it('explains a mismatch instead of signing in a second time', async () => {
	serveSession('app');
	sessionStorage.setItem('faral_admin_portal_retry', '1');
	render();
	await vi.waitFor(() =>
		expect(document.querySelector('[role="alert"]')?.textContent).toContain(
			"Can't open the admin portal"
		)
	);
	expect(document.body.textContent).toContain('VAULT_ADMIN_URL');
	expect(h.reauthenticate).not.toHaveBeenCalled();
	expect(h.unlock).not.toHaveBeenCalled();
	expect(
		[...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Sign out')
	).toBe(true);
});

// The portal holds the account's keys in memory only and asks the login page for them at
// every load. When the login page has none to give, the password sign-in makes them anew.
it('signs in with the password once when the keys cannot be fetched, then opens with its own prompt', async () => {
	serveSession('admin');
	h.unlock.mockResolvedValue(false);
	render();
	await vi.waitFor(() => expect(h.reauthenticate).toHaveBeenCalledWith(true));
	expect(document.querySelector('nav')).toBeNull();

	// Back from that sign-in and still no keys: no second sign-in, the portal opens.
	if (component) await unmount(component);
	h.reauthenticate.mockClear();
	render();
	await vi.waitFor(() =>
		expect(document.querySelector('nav[aria-label="Organization administration"]')).not.toBeNull()
	);
	expect(h.reauthenticate).not.toHaveBeenCalled();
	h.unlock.mockResolvedValue(true);
});

// Who the portal is for. The server refuses every admin request of anybody else; the portal
// says so instead of showing empty pages.
function serveAccount(role: string, tenantType: string) {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({ email: 'someone@acme.test', role, tenantType, portal: 'admin' })
		}))
	);
}

function renderWithPage() {
	const marker = (() => {}) as never;
	const rendered = vi.fn();
	component = mount(Layout, {
		target: document.body,
		props: {
			children: ((...args: unknown[]) => {
				rendered();
				return (marker as (...a: unknown[]) => unknown)(...args);
			}) as never
		}
	});
	return rendered;
}

it('stops a member without an admin role, with its own message and no pages behind it', async () => {
	serveAccount('org_member', 'organization');
	const rendered = renderWithPage();
	await vi.waitFor(() =>
		expect(document.querySelector('[role="alert"]')?.textContent).toContain(
			'For owners and administrators'
		)
	);
	expect(document.body.textContent).toContain('Ask an owner if you need access.');
	expect(document.body.textContent).not.toContain('Family and Business plans');
	// Nothing of the account is asked for, and no page is drawn that would ask the server.
	expect(h.unlock).not.toHaveBeenCalled();
	expect(rendered).not.toHaveBeenCalled();
	expect(h.reauthenticate).not.toHaveBeenCalled();
	const buttons = [...document.querySelectorAll('[role="alert"] button')].map((b) =>
		b.textContent?.trim()
	);
	expect(buttons).toEqual(['Sign out']);
});

it('still stops a personal account with the message about plans', async () => {
	serveAccount('org_owner', 'personal');
	render();
	await vi.waitFor(() => expect(document.body.textContent).toContain('Family and Business plans'));
	expect(document.body.textContent).not.toContain('For owners and administrators');
	expect(h.unlock).not.toHaveBeenCalled();
});

it('opens the portal for an administrator as for an owner', async () => {
	serveAccount('org_admin', 'organization');
	const rendered = renderWithPage();
	await vi.waitFor(() => expect(rendered).toHaveBeenCalled());
	expect(document.body.textContent).not.toContain('For owners and administrators');
	expect(document.body.textContent).not.toContain('Family and Business plans');
	expect(h.unlock).toHaveBeenCalledWith('token');
});

function serveSessionAndConfig(
	portal: string | undefined,
	config: () => Promise<unknown> | unknown
) {
	const session = {
		email: 'owner@acme.test',
		role: 'org_owner',
		tenantType: 'organization',
		portal
	};
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => {
			if (String(url).includes('/api/auth/config')) {
				const value = await config();
				return value;
			}
			return { ok: true, status: 200, json: async () => session };
		})
	);
}

it('shows the Applications link when the server enables it', async () => {
	serveSessionAndConfig('admin', () => ({
		ok: true,
		status: 200,
		json: async () => ({ appRegistrationsEnabled: true })
	}));
	render();
	await vi.waitFor(() => expect(document.querySelector('a[href="/applications"]')).not.toBeNull());
});

it('hides the Applications link when the server disables it or does not say', async () => {
	for (const config of [
		() => ({ ok: true, status: 200, json: async () => ({ appRegistrationsEnabled: false }) }),
		() => ({ ok: true, status: 200, json: async () => ({}) }),
		() => ({ ok: false, status: 500, json: async () => ({}) })
	]) {
		if (component) await unmount(component);
		serveSessionAndConfig('admin', config);
		render();
		await vi.waitFor(() =>
			expect(document.querySelector('nav[aria-label="Organization administration"]')).not.toBeNull()
		);
		expect(document.querySelector('a[href="/applications"]')).toBeNull();
	}
});

// A stop is not an overlay over a working portal: no page is mounted behind it, so none of its
// requests are sent and nothing behind it can take the keyboard focus.
it.each([
	['a personal account', { role: 'user', tenantType: 'personal' }, 'Family and Business plans'],
	['a member without an admin role', { role: 'org_member', tenantType: 'organization' }, null]
] as const)('mounts no page behind the stop for %s', async (_name, who, text) => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => ({
			ok: true,
			status: 200,
			json: async () => ({ email: 'someone@acme.test', portal: 'admin', ...who })
		}))
	);
	const child = vi.fn();
	component = mount(Layout, { target: document.body, props: { children: child as never } });
	await vi.waitFor(() =>
		expect(
			[...document.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Sign out')
		).toBe(true)
	);
	await new Promise((r) => setTimeout(r, 20));
	if (text) expect(document.body.textContent).toContain(text);
	expect(child).not.toHaveBeenCalled();
});

it('mounts the page for an administrator', async () => {
	serveSession('admin');
	const child = vi.fn();
	component = mount(Layout, { target: document.body, props: { children: child as never } });
	await vi.waitFor(() => expect(child).toHaveBeenCalled());
});

// A sign-in code in the address is single-use. It leaves the address bar and the history
// whether it was used or not, so that a copied link or a referrer cannot carry it.
it('removes a sign-in code from the address even when a session already exists', async () => {
	serveSession('admin');
	const fetched = globalThis.fetch as ReturnType<typeof vi.fn>;
	window.history.replaceState({}, '', '/members?auth_code=secret-code&tab=2');
	render();
	await vi.waitFor(() => expect(window.location.search).toBe('?tab=2'));
	expect(window.location.pathname).toBe('/members');
	// The session in this tab was kept: the code was not exchanged.
	expect(fetched.mock.calls.some((c) => String(c[0]).includes('token-exchange'))).toBe(false);
	window.history.replaceState({}, '', '/');
});

// ---- getting and losing a session ----

// jsdom has no popover API, and the account menu closes its panel before it signs out.
HTMLElement.prototype.hidePopover ??= function () {};

/** Answers by path; a missing path is a 404. Returns the calls for the asserts. */
function serve(
	routes: Record<string, () => { ok: boolean; status?: number; json?: () => Promise<unknown> }>
) {
	const calls: { path: string; method: string; authorization?: string; body?: string }[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string, init?: RequestInit) => {
			const path = String(input);
			calls.push({
				path,
				method: init?.method ?? 'GET',
				authorization: (init?.headers as Record<string, string> | undefined)?.Authorization,
				body: typeof init?.body === 'string' ? init.body : undefined
			});
			const route = routes[path];
			if (!route) return { ok: false, status: 404, json: async () => ({}) };
			return { status: 200, json: async () => ({}), ...route() };
		})
	);
	return calls;
}

const adminSession = () => ({
	ok: true,
	json: async () => ({
		email: 'owner@acme.test',
		role: 'org_owner',
		tenantType: 'organization',
		portal: 'admin'
	})
});

it('trades the code from sign-in for a session, and takes the code out of the address', async () => {
	sessionStorage.clear();
	window.history.replaceState({}, '', '/members?auth_code=one-time&tab=all');
	const calls = serve({
		'/api/auth/token-exchange': () => ({
			ok: true,
			json: async () => ({ session_token: 'fresh' })
		}),
		'/api/auth/config': () => ({ ok: true, json: async () => ({ appRegistrationsEnabled: true }) }),
		'/api/auth/session': adminSession
	});
	render();
	await vi.waitFor(() =>
		expect(document.querySelector('nav[aria-label="Organization administration"]')).not.toBeNull()
	);

	expect(calls[0]).toMatchObject({
		path: '/api/auth/token-exchange',
		method: 'POST',
		body: '{"code":"one-time"}'
	});
	expect(sessionStorage.getItem('faral_admin_session')).toBe('fresh');
	expect(calls.find((c) => c.path === '/api/auth/session')?.authorization).toBe('Bearer fresh');
	// The code is gone; the rest of the address stays.
	expect(window.location.pathname + window.location.search).toBe('/members?tab=all');
	// The server enabled the Applications page, so the portal links to it.
	expect(document.querySelector('nav a[href="/applications"]')).not.toBeNull();
	window.history.replaceState({}, '', '/');
});

it('takes the code out of the address when the exchange fails, and opens nothing', async () => {
	sessionStorage.clear();
	window.history.replaceState({}, '', '/?auth_code=refused');
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			throw new Error('offline');
		})
	);
	render();
	await vi.waitFor(() => expect(window.location.search).toBe(''));
	expect(sessionStorage.getItem('faral_admin_session')).toBeNull();
	expect(document.querySelector('nav')).toBeNull();
	expect(h.unlock).not.toHaveBeenCalled();
});

it('drops a session the server no longer accepts', async () => {
	const calls = serve({ '/api/auth/session': () => ({ ok: false, status: 401 }) });
	render();
	await vi.waitFor(() => expect(sessionStorage.getItem('faral_admin_session')).toBeNull());
	expect(
		calls.some((c) => c.path === '/api/auth/session' && c.authorization === 'Bearer token')
	).toBe(true);
	expect(document.querySelector('nav')).toBeNull();
	expect(h.unlock).not.toHaveBeenCalled();
});

it('drops the session when the server cannot be reached', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			throw new Error('offline');
		})
	);
	render();
	await vi.waitFor(() => expect(sessionStorage.getItem('faral_admin_session')).toBeNull());
	expect(document.querySelector('nav')).toBeNull();
});

// Sign-out has to revoke the session at the server with the bearer token, remove the keys
// kept for the hand-off, and forget the session here even when the server does not answer.
it('signs out at the server and forgets the session and the keys', async () => {
	const calls = serve({ '/api/auth/session': adminSession });
	render();
	await vi.waitFor(() =>
		expect(document.querySelector('nav[aria-label="Organization administration"]')).not.toBeNull()
	);
	const lock = (await import('$lib/crypto/vault.svelte.js')).vault.lock as ReturnType<typeof vi.fn>;
	lock.mockClear();

	const button = [...document.querySelectorAll('button')].find(
		(b) => b.textContent?.trim() === 'Sign out'
	)!;
	button.click();
	await vi.waitFor(() => expect(sessionStorage.getItem('faral_admin_session')).toBeNull());

	expect(calls).toContainEqual(
		expect.objectContaining({
			path: '/api/vault/session-blob',
			method: 'DELETE',
			authorization: 'Bearer token'
		})
	);
	expect(calls).toContainEqual(
		expect.objectContaining({
			path: '/api/auth/logout',
			method: 'POST',
			authorization: 'Bearer token'
		})
	);
	expect(lock).toHaveBeenCalled();
});

it('forgets the session on sign-out when the server does not answer', async () => {
	serve({ '/api/auth/session': adminSession });
	render();
	await vi.waitFor(() =>
		expect(document.querySelector('nav[aria-label="Organization administration"]')).not.toBeNull()
	);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			throw new Error('offline');
		})
	);
	[...document.querySelectorAll('button')]
		.find((b) => b.textContent?.trim() === 'Sign out')!
		.click();
	await vi.waitFor(() => expect(sessionStorage.getItem('faral_admin_session')).toBeNull());
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The admin portal's HTTP client: what every admin screen's request looks like on the wire, and
 * what happens when the session behind it is gone.
 */

type ApiModule = typeof import('./api.js');

let fetchMock: ReturnType<typeof vi.fn>;
let store: Map<string, string>;
let location: { origin: string; href: string };
let hrefWrites: string[];

function respond(status: number, body?: unknown, statusText = '') {
	return {
		ok: status >= 200 && status < 300,
		status,
		statusText,
		json: async () => {
			if (body === undefined) throw new SyntaxError('Unexpected end of JSON input');
			return body;
		}
	};
}

/** A fresh module: the "already redirecting" latch is per page load. */
async function load(): Promise<ApiModule> {
	vi.resetModules();
	return import('./api.js');
}

beforeEach(() => {
	fetchMock = vi.fn(async () => respond(200, {}));
	vi.stubGlobal('fetch', fetchMock);
	store = new Map();
	vi.stubGlobal('sessionStorage', {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => store.set(k, v),
		removeItem: (k: string) => store.delete(k)
	});
	hrefWrites = [];
	location = {
		origin: 'https://admin.acme.test',
		get href() {
			return hrefWrites.at(-1) ?? 'https://admin.acme.test/members';
		},
		set href(v: string) {
			hrefWrites.push(v);
		}
	};
	vi.stubGlobal('window', { location });
});
afterEach(() => vi.unstubAllGlobals());

function lastRequest(): { url: string; init: RequestInit & { headers: Record<string, string> } } {
	const [url, init] = fetchMock.mock.calls.at(-1)!;
	return { url, init };
}

describe('request', () => {
	it('sends the admin session as a bearer token, with cookies, as JSON', async () => {
		store.set('faral_admin_session', 'tok-123');
		const { admin } = await load();

		await admin.listMembers();

		const { url, init } = lastRequest();
		expect(url).toBe('/api/admin/members');
		expect(init.headers.Authorization).toBe('Bearer tok-123');
		expect(init.headers['Content-Type']).toBe('application/json');
		expect(init.credentials).toBe('include');
	});

	it('sends no Authorization header when there is no session token', async () => {
		const { admin } = await load();

		await admin.listMembers();

		expect(lastRequest().init.headers).not.toHaveProperty('Authorization');
	});

	it('returns the parsed body on success', async () => {
		fetchMock.mockResolvedValueOnce(respond(200, [{ user_id: 'u1' }]));
		const { admin } = await load();

		expect(await admin.listMembers()).toEqual([{ user_id: 'u1' }]);
	});

	it('surfaces the server error message', async () => {
		fetchMock.mockResolvedValueOnce(respond(409, { error: 'domain already exists' }, 'Conflict'));
		const { admin } = await load();

		await expect(admin.createDomain('acme.test')).rejects.toThrow('domain already exists');
	});

	// Some refusals say what to do next by a code (`rotation_required`); callers key on it.
	it('carries the status and the server code of a refusal', async () => {
		fetchMock.mockResolvedValueOnce(
			respond(
				409,
				{ error: 'Replace the key without them first.', code: 'rotation_required' },
				'Conflict'
			)
		);
		const { admin } = await load();
		await expect(admin.suspendMember('x')).rejects.toMatchObject({
			status: 409,
			code: 'rotation_required'
		});
		fetchMock.mockResolvedValueOnce(respond(409, { error: 'Something else' }, 'Conflict'));
		const err = await admin.suspendMember('x').catch((e) => e);
		expect(err.status).toBe(409);
		expect(err.code).toBeUndefined();
	});

	it('falls back to the status text when the error body is not JSON', async () => {
		fetchMock.mockResolvedValueOnce(respond(502, undefined, 'Bad Gateway'));
		const { admin } = await load();

		await expect(admin.getTenant()).rejects.toThrow('Bad Gateway');
		expect(hrefWrites).toEqual([]);
	});
});

describe('expired session', () => {
	it('drops the token and sends the administrator back through sign-in on a 401', async () => {
		store.set('faral_admin_session', 'stale');
		fetchMock.mockResolvedValueOnce(respond(401, { error: 'unauthorized' }));
		const { admin } = await load();

		await expect(admin.listMembers()).rejects.toThrow('unauthorized');

		expect(store.has('faral_admin_session')).toBe(false);
		expect(hrefWrites).toEqual([
			'/api/auth/oidc/login?origin=' + encodeURIComponent('https://admin.acme.test')
		]);
	});

	it('also re-authenticates when the server says the downstream token cannot be refreshed', async () => {
		fetchMock.mockResolvedValueOnce(
			respond(403, { error: 'sign in again', code: 'reauth_required' })
		);
		const { admin } = await load();

		await expect(admin.listMembers()).rejects.toThrow('sign in again');
		expect(hrefWrites).toHaveLength(1);
	});

	it('signs in again for a session that was not issued to the admin portal', async () => {
		store.set('faral_admin_session', 'mail-app-session');
		fetchMock.mockResolvedValueOnce(
			respond(403, {
				error: 'Sign in to the admin portal to do this.',
				code: 'admin_portal_required'
			})
		);
		const { admin } = await load();

		await expect(admin.listMembers()).rejects.toThrow('Sign in to the admin portal');
		expect(store.has('faral_admin_session')).toBe(false);
		expect(hrefWrites).toHaveLength(1);
	});

	it('does not sign an administrator out for a plain 403', async () => {
		// An admin refused an owner-only action is still signed in; logging them out would be wrong.
		store.set('faral_admin_session', 'tok');
		fetchMock.mockResolvedValueOnce(respond(403, { error: 'owner only' }));
		const { admin } = await load();

		await expect(admin.deleteMember('u1')).rejects.toThrow('owner only');
		expect(store.get('faral_admin_session')).toBe('tok');
		expect(hrefWrites).toEqual([]);
	});

	it('redirects once however many requests fail together', async () => {
		fetchMock.mockResolvedValue(respond(401, { error: 'unauthorized' }));
		const { admin } = await load();

		await Promise.allSettled([admin.listMembers(), admin.listInvites(), admin.getTenant()]);

		expect(hrefWrites).toHaveLength(1);
	});

	it('still redirects when sessionStorage is blocked', async () => {
		vi.stubGlobal('sessionStorage', {
			getItem: () => null,
			removeItem: () => {
				throw new DOMException('blocked', 'SecurityError');
			}
		});
		fetchMock.mockResolvedValueOnce(respond(401, {}));
		const { admin } = await load();

		await expect(admin.listMembers()).rejects.toThrow();
		expect(hrefWrites).toHaveLength(1);
	});
});

describe('admin endpoints', () => {
	type Case = [string, (a: ApiModule['admin']) => Promise<unknown>, string, string, unknown];
	const cases: Case[] = [
		['getTenant', (a) => a.getTenant(), 'GET', '/api/admin/tenant', undefined],
		['getMember', (a) => a.getMember('u1'), 'GET', '/api/admin/members/u1', undefined],
		[
			'updateMember',
			(a) => a.updateMember('u1', { role: 'org_admin' }),
			'PATCH',
			'/api/admin/members/u1',
			{ role: 'org_admin' }
		],
		[
			'suspendMember',
			(a) => a.suspendMember('u1'),
			'POST',
			'/api/admin/members/u1/suspend',
			undefined
		],
		[
			'reactivateMember',
			(a) => a.reactivateMember('u1'),
			'POST',
			'/api/admin/members/u1/reactivate',
			undefined
		],
		['deleteMember', (a) => a.deleteMember('u1'), 'DELETE', '/api/admin/members/u1', undefined],
		[
			'deleteMember purge',
			(a) => a.deleteMember('u1', true),
			'DELETE',
			'/api/admin/members/u1?purge=true',
			undefined
		],
		['listInvites', (a) => a.listInvites(), 'GET', '/api/admin/invites', undefined],
		[
			'createInvite',
			(a) => a.createInvite('org_member', 'new@example.test'),
			'POST',
			'/api/admin/invites',
			{ role: 'org_member', email: 'new@example.test' }
		],
		['revokeInvite', (a) => a.revokeInvite('i1'), 'DELETE', '/api/admin/invites/i1', undefined],
		['listDepartments', (a) => a.listDepartments(), 'GET', '/api/admin/departments', undefined],
		[
			'createDepartment',
			(a) => a.createDepartment('Sales', 'EMEA'),
			'POST',
			'/api/admin/departments',
			{ name: 'Sales', description: 'EMEA' }
		],
		[
			'updateDepartment',
			(a) => a.updateDepartment('d1', { name: 'Ops' }),
			'PATCH',
			'/api/admin/departments/d1',
			{ name: 'Ops' }
		],
		[
			'deleteDepartment',
			(a) => a.deleteDepartment('d1'),
			'DELETE',
			'/api/admin/departments/d1',
			undefined
		],
		['listDomains', (a) => a.listDomains(), 'GET', '/api/admin/domains', undefined],
		[
			'createDomain',
			(a) => a.createDomain('acme.test'),
			'POST',
			'/api/admin/domains',
			{ domain: 'acme.test' }
		],
		['getDomain', (a) => a.getDomain('dm1'), 'GET', '/api/admin/domains/dm1', undefined],
		[
			'verifyDomain',
			(a) => a.verifyDomain('dm1'),
			'POST',
			'/api/admin/domains/dm1/verify',
			undefined
		],
		[
			'activateDomain',
			(a) => a.activateDomain('dm1'),
			'POST',
			'/api/admin/domains/dm1/activate',
			undefined
		],
		['deleteDomain', (a) => a.deleteDomain('dm1'), 'DELETE', '/api/admin/domains/dm1', undefined]
	];

	it.each(cases)(
		'%s sends the right method, path and body',
		async (_name, call, method, url, body) => {
			const { admin } = await load();

			await call(admin);

			const { url: sentUrl, init } = lastRequest();
			expect(sentUrl).toBe(url);
			expect(init.method ?? 'GET').toBe(method);
			expect(init.body === undefined ? undefined : JSON.parse(init.body as string)).toEqual(body);
		}
	);
});

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const tokenState = vi.hoisted(() => ({ sessionToken: null as string | null, clear: vi.fn() }));
vi.mock('$lib/stores/tokens.svelte.js', () => ({
	tokens: {
		get sessionToken() {
			return tokenState.sessionToken;
		},
		clear: () => {
			tokenState.clear();
			tokenState.sessionToken = null;
		}
	}
}));
vi.mock('$lib/config.js', () => ({ API_URL: '' }));

import { api, APIError, authFetch, request } from './client';
import {
	ackNotification,
	getNotificationPreferences,
	updateNotificationPreferences
} from './notifications';

type Call = { url: string; init: RequestInit };
let calls: Call[] = [];
let responder: (call: Call) => Response;

function json(status: number, body: unknown, statusText = '') {
	return new Response(JSON.stringify(body), {
		status,
		statusText,
		headers: { 'Content-Type': 'application/json' }
	});
}

beforeEach(() => {
	calls = [];
	tokenState.sessionToken = null;
	tokenState.clear.mockReset();
	responder = () => json(200, { ok: true });
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: RequestInit) => {
			const call = { url: String(url), init };
			calls.push(call);
			return responder(call);
		})
	);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

const headersOf = (c: Call) => c.init.headers as Record<string, string>;

describe('request', () => {
	it('calls the relative /api path with JSON headers and returns the parsed body', async () => {
		responder = () => json(200, { id: 7 });
		await expect(request('/things')).resolves.toEqual({ id: 7 });
		expect(calls[0].url).toBe('/api/things');
		expect(headersOf(calls[0])['Content-Type']).toBe('application/json');
		expect(headersOf(calls[0]).Authorization).toBeUndefined();
	});

	// A write that answers 204 succeeded. It used to throw "Unexpected end of JSON input".
	it('returns nothing for an answer without a body', async () => {
		responder = () => new Response(null, { status: 204 });
		await expect(request('/keys/mail/publish', { method: 'POST' })).resolves.toBeUndefined();
		await expect(api.put('/kms/keys/mail/a@b.c/rollover', { x: 1 })).resolves.toBeUndefined();
	});

	it('sends the session token as a Bearer header', async () => {
		tokenState.sessionToken = 'sess-123';
		await request('/things');
		expect(headersOf(calls[0]).Authorization).toBe('Bearer sess-123');
	});

	it('keeps an Authorization header the caller set itself', async () => {
		tokenState.sessionToken = 'sess-123';
		await request('/things', { headers: { Authorization: 'Bearer mfa-token' } });
		expect(headersOf(calls[0]).Authorization).toBe('Bearer mfa-token');
	});

	it('turns an error response into an APIError carrying the server message', async () => {
		responder = () => json(403, { error: 'admin_required' }, 'Forbidden');
		const err = (await request('/admin/x').catch((e) => e)) as APIError;
		expect(err).toBeInstanceOf(APIError);
		expect(err.status).toBe(403);
		expect(err.message).toBe('admin_required');
		expect(err.name).toBe('APIError');
	});

	it('falls back to the status text when the error body is not JSON or has no error', async () => {
		responder = () =>
			new Response('<html>bad gateway</html>', { status: 502, statusText: 'Bad Gateway' });
		await expect(request('/x')).rejects.toMatchObject({ status: 502, message: 'Bad Gateway' });

		responder = () => json(500, { detail: 'nope' }, 'Internal Server Error');
		await expect(request('/x')).rejects.toMatchObject({
			status: 500,
			message: 'Internal Server Error'
		});
	});

	it('clears an expired session on 401 and sends the user to sign in again', async () => {
		const location = { href: 'http://localhost/mail' };
		Object.defineProperty(window, 'location', { configurable: true, value: location });
		tokenState.sessionToken = 'expired';
		responder = () => json(401, { error: 'unauthorized' });
		await expect(request('/mailboxes')).rejects.toMatchObject({ status: 401 });
		expect(tokenState.clear).toHaveBeenCalledTimes(1);
		expect(location.href).toBe('/api/auth/oidc/login');
	});

	it('does not clear the session for a 401 from an /auth/ endpoint or when signed out', async () => {
		tokenState.sessionToken = 'sess';
		responder = () => json(401, { error: 'bad code' });
		await expect(request('/auth/mfa/login/totp/verify')).rejects.toMatchObject({ status: 401 });
		expect(tokenState.clear).not.toHaveBeenCalled();

		tokenState.sessionToken = null;
		await expect(request('/mailboxes')).rejects.toMatchObject({ status: 401 });
		expect(tokenState.clear).not.toHaveBeenCalled();
	});
});

describe('api helpers', () => {
	it('use the right method and serialise the body', async () => {
		await api.get('/a');
		await api.post('/b', { x: 1 });
		await api.post('/b2');
		await api.put('/c', { y: 2 });
		await api.patch('/d', { z: 3 });
		await api.delete('/e');

		expect(calls.map((c) => [c.init.method ?? 'GET', c.url, c.init.body])).toEqual([
			['GET', '/api/a', undefined],
			['POST', '/api/b', '{"x":1}'],
			['POST', '/api/b2', undefined],
			['PUT', '/api/c', '{"y":2}'],
			['PATCH', '/api/d', '{"z":3}'],
			['DELETE', '/api/e', undefined]
		]);
	});
});

describe('authFetch', () => {
	it('adds the Bearer token to a raw fetch without forcing a JSON content type', async () => {
		tokenState.sessionToken = 'sess-9';
		await authFetch('/api/blobs/b1/file.pdf', { headers: { Accept: 'application/pdf' } });
		expect(calls[0].url).toBe('/api/blobs/b1/file.pdf');
		expect(headersOf(calls[0])).toEqual({
			Accept: 'application/pdf',
			Authorization: 'Bearer sess-9'
		});
	});

	it('sends no Authorization when signed out', async () => {
		await authFetch('/x');
		expect(headersOf(calls[0])).toEqual({});
	});
});

describe('notifications API', () => {
	it('reads and updates preferences and acknowledges notifications', async () => {
		await getNotificationPreferences();
		await updateNotificationPreferences({ hard_dnd: true });
		await ackNotification('n-1', 'read');
		expect(calls.map((c) => [c.init.method ?? 'GET', c.url, c.init.body])).toEqual([
			['GET', '/api/notifications/preferences', undefined],
			['PUT', '/api/notifications/preferences', '{"hard_dnd":true}'],
			['POST', '/api/notifications/ack', '{"notification_id":"n-1","action":"read"}']
		]);
	});
});

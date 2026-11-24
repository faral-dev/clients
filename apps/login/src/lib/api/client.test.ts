import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, authPost, request } from './client.js';

// The login app's requests to the API. A request that the server carried out must never be
// reported as failed because of the shape of its answer.

let responder: () => Response;
let calls: { url: string; init: RequestInit }[] = [];

beforeEach(() => {
	calls = [];
	responder = () => new Response(JSON.stringify({ ok: true }), { status: 200 });
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string, init: RequestInit) => {
			calls.push({ url: String(url), init });
			return responder();
		})
	);
});
afterEach(() => vi.unstubAllGlobals());

describe('request', () => {
	it('returns the parsed body, with cookies and a JSON content type', async () => {
		await expect(request('/auth/config')).resolves.toEqual({ ok: true });
		expect(calls[0].url).toBe('/api/auth/config');
		expect(calls[0].init.credentials).toBe('include');
		expect((calls[0].init.headers as Record<string, string>)['Content-Type']).toBe(
			'application/json'
		);
	});

	it('returns nothing for an answer without a body', async () => {
		responder = () => new Response(null, { status: 204 });
		await expect(api.post('/auth/something', { a: 1 })).resolves.toBeUndefined();
	});

	it('throws the server message and the status for an error answer', async () => {
		responder = () =>
			new Response(JSON.stringify({ error: 'invalid or expired vault token' }), { status: 401 });
		await expect(api.get('/auth/x')).rejects.toMatchObject({
			message: 'invalid or expired vault token',
			status: 401
		});
		// An error answer that is not JSON falls back to the status text.
		responder = () => new Response('<html>', { status: 502, statusText: 'Bad Gateway' });
		await expect(api.get('/auth/x')).rejects.toMatchObject({ message: 'Bad Gateway', status: 502 });
	});

	it('sends the body and a bearer token when given', async () => {
		await authPost('/vault/handoff', 'tok', { origin: 'https://app.example' });
		expect(calls[0].init.method).toBe('POST');
		expect(calls[0].init.body).toBe('{"origin":"https://app.example"}');
		expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
		await api.post('/auth/logout');
		expect(calls[1].init.body).toBeUndefined();
	});
});

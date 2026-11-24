import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, authPost, request } from './client.js';
import {
	getInvite,
	mfaLoginPasskeyBegin,
	mfaLoginPasskeyFinish,
	mfaLoginTOTPVerify,
	srpInit,
	srpRegister,
	srpVerify
} from './srp.js';

// The login app's wire contract with the gateway: which endpoint each step calls, what it
// sends, and that a refusal surfaces as an error carrying the server's message and status.

type Call = { url: string; init: RequestInit };

function stubFetch(status = 200, body: unknown = { ok: true }): Call[] {
	const calls: Call[] = [];
	globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
		calls.push({ url: String(url), init: init ?? {} });
		return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
			status,
			statusText: 'Refused'
		});
	}) as typeof fetch;
	return calls;
}

const sent = (c: Call) => JSON.parse(String(c.init.body));
const header = (c: Call, name: string) => (c.init.headers as Record<string, string>)[name];

afterEach(() => vi.restoreAllMocks());

describe('login API client', () => {
	it('sends JSON with credentials and parses the answer', async () => {
		const calls = stubFetch(200, { hello: 'world' });
		expect(await api.post('/x', { a: 1 })).toEqual({ hello: 'world' });
		expect(calls[0].url).toBe('/api/x');
		expect(calls[0].init).toMatchObject({ method: 'POST', credentials: 'include' });
		expect(header(calls[0], 'Content-Type')).toBe('application/json');
		expect(sent(calls[0])).toEqual({ a: 1 });

		await api.post('/no-body');
		expect(calls[1].init.body).toBeUndefined();
	});

	it("turns a refusal into an error with the server's message and status", async () => {
		stubFetch(403, { error: 'this account is not active' });
		const err: any = await request('/auth/srp/verify').catch((e: any) => e);
		expect(err.message).toBe('this account is not active');
		expect(err.status).toBe(403);
	});

	it('falls back to the status text when the error body is not JSON', async () => {
		stubFetch(502, '<html>bad gateway</html>');
		const err: any = await api.get('/x').catch((e: any) => e);
		expect(err.message).toBe('Refused');
		expect(err.status).toBe(502);
	});

	it('authenticates MFA steps with the MFA token, not a session', async () => {
		const calls = stubFetch();
		await authPost('/p', 'tok', { b: 2 });
		expect(header(calls[0], 'Authorization')).toBe('Bearer tok');
		expect(sent(calls[0])).toEqual({ b: 2 });
	});
});

describe('sign-in and registration calls', () => {
	it('runs the SRP handshake against init and verify', async () => {
		const calls = stubFetch();
		await srpInit('zq1-alba@faralmail.com', 'A-b64', 'lc-1');
		await srpVerify('sess-1', 'M1-b64');
		expect(calls.map((c) => c.url)).toEqual(['/api/auth/srp/init', '/api/auth/srp/verify']);
		expect(sent(calls[0])).toEqual({
			email: 'zq1-alba@faralmail.com',
			A: 'A-b64',
			login_challenge: 'lc-1'
		});
		expect(sent(calls[1])).toEqual({ session_id: 'sess-1', M1: 'M1-b64' });
	});

	it('completes MFA with the token from verify', async () => {
		const calls = stubFetch();
		await mfaLoginTOTPVerify('mfa-tok', '123456');
		await mfaLoginPasskeyBegin('mfa-tok');
		await mfaLoginPasskeyFinish('mfa-tok', { id: 'cred' });
		expect(calls.map((c) => c.url)).toEqual([
			'/api/auth/mfa/login/totp/verify',
			'/api/auth/mfa/login/passkey/begin',
			'/api/auth/mfa/login/passkey/finish'
		]);
		for (const c of calls) expect(header(c, 'Authorization')).toBe('Bearer mfa-tok');
		expect(sent(calls[0])).toEqual({ code: '123456' });
		expect(sent(calls[2])).toEqual({ id: 'cred' });
	});

	it('registers and reads invites by encoded token', async () => {
		const calls = stubFetch();
		await srpRegister({ name: 'N', invite_token: 't' } as any);
		await getInvite('a/b?c');
		expect(calls[0].url).toBe('/api/auth/srp/register');
		expect(sent(calls[0])).toEqual({ name: 'N', invite_token: 't' });
		expect(calls[1].url).toBe('/api/invite/a%2Fb%3Fc');
	});
});

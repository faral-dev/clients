// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://app.example.test/"}
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { webcrypto } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import {
	cacheLoginKey,
	isHandoffOrigin,
	isLoginOrigin,
	redeemVaultHandoff,
	requestVaultHandoff,
	serveVaultHandoff
} from './handoff.js';

beforeEach(() => {
	vi.stubGlobal('crypto', webcrypto);
	vi.stubGlobal('indexedDB', new IDBFactory());
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	document.body.innerHTML = '';
});
async function fixture(email = 'alice@example.test', expires = Date.now() + 60_000) {
	const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
		'encrypt',
		'decrypt'
	]);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const encrypted = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv },
		key,
		new TextEncoder().encode('master armor')
	);
	await cacheLoginKey(email, key, expires);
	return {
		email,
		iv: Buffer.from(iv).toString('base64'),
		wrapped_key: Buffer.from(encrypted).toString('base64')
	};
}
it('uses a non-extractable login-origin key across multiple handoffs', async () => {
	const blob = await fixture();
	const fetcher = vi.fn(async (_url: string, _init: { body: string }) => ({
		ok: true,
		json: async () => blob
	}));
	vi.stubGlobal('fetch', fetcher);
	expect(await redeemVaultHandoff('first', 'https://app.example.test')).toBe('master armor');
	expect(await redeemVaultHandoff('second', 'https://admin.example.test')).toBe('master armor');
	expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({
		ticket: 'second',
		origin: 'https://admin.example.test'
	});
});
it('refuses expired keys, another user and server denial', async () => {
	const blob = await fixture('alice@example.test', Date.now() - 1);
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => ({ ok: true, json: async () => blob }))
	);
	expect(await redeemVaultHandoff('ticket', 'https://app.example.test')).toBeNull();
	await fixture('bob@example.test');
	expect(await redeemVaultHandoff('ticket', 'https://app.example.test')).toBeNull();
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => ({ ok: false }))
	);
	expect(await redeemVaultHandoff('ticket', 'https://app.example.test')).toBeNull();
});
it('fails closed when ciphertext was replaced by a fresh sign-in', async () => {
	const blob = await fixture();
	await fixture();
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => ({ ok: true, json: async () => blob }))
	);
	expect(await redeemVaultHandoff('ticket', 'https://app.example.test')).toBeNull();
});
it('never caches an extractable wrapping key', async () => {
	const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, [
		'encrypt',
		'decrypt'
	]);
	await expect(cacheLoginKey('alice@example.test', key, Date.now() + 1000)).rejects.toThrow(
		'Invalid vault wrapping key'
	);
});
it('accepts replies only from the broker window, origin and matching nonce', async () => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => ({
			ok: true,
			json: async () => ({
				ticket: 'one-use',
				broker_url: 'https://login.example.test/vault-handoff'
			})
		}))
	);
	const result = requestVaultHandoff('session');
	await vi.waitFor(() => expect(document.querySelector('iframe')).not.toBeNull());
	const frame = document.querySelector('iframe')!;
	const send = vi.spyOn(frame.contentWindow!, 'postMessage');
	window.dispatchEvent(
		new MessageEvent('message', {
			origin: 'https://login.example.test',
			source: frame.contentWindow,
			data: { type: 'faral-vault-ready' }
		})
	);
	const message = send.mock.calls[0][0];
	expect(send.mock.calls[0][1]).toBe('https://login.example.test');
	let resolved = false;
	void result.then(() => (resolved = true));
	const reply = { type: 'faral-vault-result', nonce: message.nonce, armor: 'master armor' };
	for (const event of [
		{ origin: 'https://evil.test', source: frame.contentWindow, data: reply },
		{ origin: 'https://login.example.test', source: window, data: reply },
		{
			origin: 'https://login.example.test',
			source: frame.contentWindow,
			data: { ...reply, nonce: 'other' }
		}
	])
		window.dispatchEvent(new MessageEvent('message', event));
	await Promise.resolve();
	expect(resolved).toBe(false);
	window.dispatchEvent(
		new MessageEvent('message', {
			origin: 'https://login.example.test',
			source: frame.contentWindow,
			data: reply
		})
	);
	expect(await result).toBe('master armor');
	expect(document.querySelector('iframe')).toBeNull();
});
it('broker passes the actual parent origin to redemption and sends only to that origin', async () => {
	const blob = await fixture();
	const fetcher = vi.fn(async (_url: string, _init: { body: string }) => ({
		ok: true,
		json: async () => blob
	}));
	vi.stubGlobal('fetch', fetcher);
	const parent = { postMessage: vi.fn() };
	vi.spyOn(window, 'parent', 'get').mockReturnValue(parent as unknown as Window);
	const stop = serveVaultHandoff();
	window.dispatchEvent(
		new MessageEvent('message', {
			source: window,
			origin: 'https://evil.test',
			data: { type: 'faral-vault-request', ticket: 'ticket', nonce: 'nonce' }
		})
	);
	expect(fetcher).not.toHaveBeenCalled();
	window.dispatchEvent(
		new MessageEvent('message', {
			source: parent as unknown as Window,
			origin: 'https://admin.example.test',
			data: {
				type: 'faral-vault-request',
				ticket: 'ticket',
				nonce: 'nonce',
				origin: 'https://evil.test'
			}
		})
	);
	await vi.waitFor(() =>
		expect(parent.postMessage).toHaveBeenCalledWith(
			{ type: 'faral-vault-result', nonce: 'nonce', armor: 'master armor' },
			'https://admin.example.test'
		)
	);
	expect(JSON.parse(fetcher.mock.calls[0][1].body).origin).toBe('https://admin.example.test');
	stop();
});
it('sends no ticket to a login frame the server names outside this site', async () => {
	for (const broker_url of [
		'https://evil.test/vault-handoff',
		'https://example.test.evil.test/x',
		'http://login.example.test/vault-handoff',
		'javascript:alert(1)',
		'https://app.example.test/vault-handoff',
		'https://files.example.test/vault-handoff'
	]) {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({ ok: true, json: async () => ({ ticket: 'one-use', broker_url }) }))
		);
		const post = vi.spyOn(window, 'postMessage');
		expect(await requestVaultHandoff('session')).toBeNull();
		expect(document.querySelector('iframe')).toBeNull();
		expect(post).not.toHaveBeenCalled();
		post.mockRestore();
	}
});
it('broker answers no parent outside this site', async () => {
	const blob = await fixture();
	const fetcher = vi.fn(async (_url: string, _init: { body: string }) => ({
		ok: true,
		json: async () => blob
	}));
	vi.stubGlobal('fetch', fetcher);
	const parent = { postMessage: vi.fn() };
	vi.spyOn(window, 'parent', 'get').mockReturnValue(parent as unknown as Window);
	const stop = serveVaultHandoff();
	// The right window, but a page on another site: with the framing header missing, this is the only check.
	window.dispatchEvent(
		new MessageEvent('message', {
			source: parent as unknown as Window,
			origin: 'https://evil.test',
			data: { type: 'faral-vault-request', ticket: 'ticket', nonce: 'nonce' }
		})
	);
	await new Promise((r) => setTimeout(r, 20));
	expect(fetcher).not.toHaveBeenCalled();
	expect(parent.postMessage.mock.calls.every((c) => c[0]?.type === 'faral-vault-ready')).toBe(true);
	stop();
});
// The page hands its ticket to the login frame only. Not to another host of the same site
// either: the server names the address, and a host it picks could serve other content.
it('hands a ticket to the login origin of this site and to no other host', () => {
	for (const page of ['app.faral.io', 'admin.faral.io'])
		for (const ok of ['https://login.faral.io', 'https://login.faral.io/vault-handoff'])
			expect(isLoginOrigin(ok, page), ok).toBe(true);
	for (const bad of [
		'https://evil.test',
		'https://faral.io.evil.test',
		'http://login.faral.io',
		'javascript:alert(1)',
		'',
		'https://app.faral.io',
		'https://admin.faral.io',
		'https://files.faral.io',
		'https://login.faral.io:8443',
		'https://login.evil.faral.io',
		'https://faral.io'
	])
		expect(isLoginOrigin(bad, 'app.faral.io'), bad).toBe(false);
	expect(isLoginOrigin('https://login.faral.io', 'login.faral.io')).toBe(false);
	expect(isLoginOrigin('http://localhost:5175/vault-handoff', 'localhost')).toBe(true);
	expect(isLoginOrigin('https://evil.test', 'localhost')).toBe(false);
});
it('names the origins a handoff may use', () => {
	for (const ok of ['https://login.faral.io', 'https://admin.faral.io/x', 'https://app.faral.io'])
		expect(isHandoffOrigin(ok, 'login.faral.io') || isHandoffOrigin(ok, 'app.faral.io'), ok).toBe(
			true
		);
	for (const bad of [
		'https://evil.test',
		'https://faral.io.evil.test',
		'https://evilfaral.io',
		'http://login.faral.io',
		'javascript:alert(1)',
		'null',
		'',
		'https://app.faral.io'
	])
		expect(isHandoffOrigin(bad, 'app.faral.io'), bad).toBe(false);
	expect(isHandoffOrigin('http://localhost:5174', 'localhost')).toBe(true);
	expect(isHandoffOrigin('https://evil.test', 'localhost')).toBe(false);
	expect(isHandoffOrigin('https://login.faral.io', 'faral.io')).toBe(false);
});

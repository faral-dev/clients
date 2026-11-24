import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { webcrypto } from 'node:crypto';

// The secure-message portal page. A reply is encrypted only to a key that came out of a
// message the passphrase opened. The key the server names is never used: the server stores
// it, and a server that named another key could read every reply.

const h = vi.hoisted(() => ({
	getPortalMetadata: vi.fn(),
	getPortalMessages: vi.fn(),
	sendPortalReply: vi.fn()
}));
// The PGP library does not load in the test page. What matters here is WHICH key the page
// hands to it, so encryption is a stand-in that names its recipient key.
vi.mock('$lib/vault/openpgp.js', () => ({ readPublicKey: async (armor: string) => ({ armor }) }));
vi.mock('openpgp', () => ({
	createMessage: async ({ text }: { text: string }) => ({ text }),
	encrypt: async ({
		message,
		encryptionKeys
	}: {
		message: { text: string };
		encryptionKeys: { armor: string };
	}) => JSON.stringify({ to: encryptionKeys.armor, text: message.text })
}));
vi.mock('$lib/api/portal.js', () => h);
vi.mock('$app/state', () => ({
	page: { params: { token: 'tok' }, url: new URL('http://localhost/') }
}));

import Page from './+page.svelte';
import { encryptForPortal } from '$lib/vault/portal-crypto.js';
import { NO_REPLY_KEY, sealPortalBody } from '$lib/vault/portal-envelope.js';

const PASSPHRASE = 'correct horse battery';
const sender = { publicKey: 'SENDER-KEY' };
const servers = { publicKey: 'KEY-THE-SERVER-NAMES' };
let component: ReturnType<typeof mount> | undefined;

const button = (text: string) =>
	[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
async function settle(until: () => boolean) {
	await vi.waitFor(
		() => {
			flushSync();
			expect(until()).toBe(true);
		},
		{ timeout: 15000 }
	);
}

/** The portal as the server would hand it out, with one message from the sender. */
async function serve(plaintext: string) {
	const blob = await encryptForPortal(plaintext, PASSPHRASE);
	h.getPortalMetadata.mockResolvedValue({
		senderEmail: 'anna@faral.io',
		senderPublicKey: servers.publicKey,
		messageCount: 1,
		expiresAt: '2027-01-01T00:00:00Z',
		createdAt: '2026-11-18T10:00:00Z'
	});
	h.getPortalMessages.mockResolvedValue({
		keySalt: blob.salt,
		// The server names a key of its own.
		senderPublicKey: servers.publicKey,
		messages: [
			{
				id: 1,
				direction: 'outbound',
				subject: 'Contract',
				encryptedBlob: blob.ciphertext,
				keyIV: blob.iv,
				messageId: '<m1@faral.io>',
				threadId: 't1',
				createdAt: '2026-11-18T10:00:00Z'
			}
		]
	});
	h.sendPortalReply.mockResolvedValue({ messageId: '<r1@faral.io>', threadId: 't1' });
	component = mount(Page, { target: document.body });
	await unlock();
}

/** Type the passphrase and unlock, as the recipient does. */
async function unlock() {
	await settle(() => document.querySelector('#passphrase') !== null);
	const input = document.querySelector<HTMLInputElement>('#passphrase')!;
	input.value = PASSPHRASE;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
	button('Unlock Portal')!.click();
	await settle(() => document.body.textContent?.includes('Hello from Anna') ?? false);
}

beforeAll(async () => {
	if (!globalThis.crypto?.subtle) vi.stubGlobal('crypto', webcrypto);
	Element.prototype.scrollTo ??= () => {};
});
beforeEach(() => vi.clearAllMocks());
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	sessionStorage.clear();
});

it('encrypts a reply to the key inside the message, not to the key the server names', async () => {
	await serve(sealPortalBody('<p>Hello from Anna</p>', sender.publicKey));

	button('Reply')!.click();
	flushSync();
	const box = document.querySelector('textarea')!;
	box.value = 'My confidential answer';
	box.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
	button('Send Reply')!.click();
	await settle(() => h.sendPortalReply.mock.calls.length === 1);

	const [token, body] = h.sendPortalReply.mock.calls[0];
	expect(token).toBe('tok');
	const sent = JSON.parse(body.encryptedReply);
	expect(sent.to).toBe(sender.publicKey);
	expect(sent.to).not.toBe(servers.publicKey);
	expect(sent.text).toContain('My confidential answer');
});

it('offers no reply when no message carries a reply key, whatever the server names', async () => {
	await serve('<p>Hello from Anna</p>');

	expect(button('Reply')).toBeUndefined();
	expect(document.body.textContent).toContain(NO_REPLY_KEY);
	expect(h.sendPortalReply).not.toHaveBeenCalled();
});

it('keeps the passphrase out of browser storage, and removes one an earlier version kept', async () => {
	sessionStorage.setItem('faral:portal:tok', PASSPHRASE);
	await serve('<p>Hello from Anna</p>');

	expect(sessionStorage.getItem('faral:portal:tok')).toBeNull();
	expect(sessionStorage.length).toBe(0);
	if (globalThis.localStorage) expect(Object.values({ ...localStorage })).not.toContain(PASSPHRASE);
});

it('does not open by itself with a passphrase found in storage', async () => {
	const blob = await encryptForPortal('<p>Hello from Anna</p>', PASSPHRASE);
	h.getPortalMetadata.mockResolvedValue({
		senderEmail: 'anna@faral.io',
		senderPublicKey: servers.publicKey,
		messageCount: 1,
		expiresAt: '2027-01-01T00:00:00Z',
		createdAt: '2026-11-18T10:00:00Z'
	});
	h.getPortalMessages.mockResolvedValue({
		keySalt: blob.salt,
		senderPublicKey: servers.publicKey,
		messages: []
	});
	sessionStorage.setItem('faral:portal:tok', PASSPHRASE);
	component = mount(Page, { target: document.body });
	await settle(() => document.querySelector('#passphrase') !== null);

	expect(h.getPortalMessages).not.toHaveBeenCalled();
	expect(document.querySelector<HTMLInputElement>('#passphrase')!.value).toBe('');
});

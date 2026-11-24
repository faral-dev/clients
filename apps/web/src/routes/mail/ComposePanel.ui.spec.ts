import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
const h = vi.hoisted(() => ({
	decrypt: vi.fn(),
	encrypt: vi.fn(),
	save: vi.fn(),
	send: vi.fn(),
	error: vi.fn(),
	address: 'hello@example.test',
	resourceId: 'shared' as string | null,
	lookup: vi.fn()
}));
vi.mock('openpgp', () => ({
	readMessage: vi.fn(async () => {
		throw new Error('No decryption key packets found');
	})
}));
vi.mock('$lib/vault/draft-crypto.js', () => ({
	decryptMailboxDraft: h.decrypt,
	encryptMailboxDraft: h.encrypt
}));
vi.mock('$lib/stores/accounts.svelte.js', () => ({
	accountsStore: {
		get selectedId() {
			return h.resourceId;
		},
		get selected() {
			return h.resourceId ? { id: h.resourceId, name: 'Hello', address: h.address } : { id: null };
		}
	}
}));
vi.mock('$lib/stores/mail.svelte.js', () => ({
	mail: {
		identities: [{ id: 'identity', email: 'personal@example.test', name: 'Personal' }],
		mailboxes: [{ id: 'drafts', role: 'drafts' }],
		selectedMailboxId: 'drafts',
		selectedThread: null,
		selectedEmail: null,
		saveDraft: h.save,
		sendEmail: h.send,
		sendUnified: h.send,
		loadMailboxes: vi.fn(),
		loadEmails: vi.fn(),
		clearSelection: vi.fn(),
		refreshDraftThreadIndex: vi.fn()
	}
}));
vi.mock('$lib/stores/auth.svelte.js', () => ({ auth: { user: { email: 'reader@example.test' } } }));
vi.mock('$lib/stores/contacts.svelte.js', () => ({
	contacts: { contacts: [], loading: false, loadContacts: vi.fn() }
}));
vi.mock('$lib/stores/toast.svelte.js', () => ({
	toast: { error: h.error, success: vi.fn(), warning: vi.fn() }
}));
vi.mock('$lib/vault/vault.svelte.js', () => ({
	vault: { mailPrivateKey: {}, mailPrivateKeys: [{}] }
}));
vi.mock('$lib/vault/keys.js', () => ({ lookupRecipientKeys: h.lookup, getCachedKey: vi.fn() }));
vi.mock('$lib/api/client.js', () => ({ authFetch: vi.fn(), api: { get: vi.fn(async () => []) } }));
vi.mock('$lib/api/aliases.js', () => ({ listAliases: vi.fn(async () => []) }));
vi.mock('$lib/utils/platform.js', () => ({ isTauri: () => false }));
import { compose } from '$lib/stores/compose.svelte.js';
import ComposePanel from './ComposePanel.svelte';
import type { Email } from '$lib/api/types.js';
let component: ReturnType<typeof mount> | undefined;
const ciphertext = '-----BEGIN PGP MESSAGE-----\nfixture\n-----END PGP MESSAGE-----';
function draft(id = 'draft') {
	return {
		id,
		subject: 'Draft',
		to: [{ email: 'target@example.test' }],
		textBody: [{ partId: 'body' }],
		bodyValues: { body: { value: ciphertext } }
	} as unknown as Email;
}
async function show() {
	compose.openDraft(draft());
	component = mount(ComposePanel, { target: document.body });
	await tick();
}
beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			disconnect() {}
		}
	);
	h.resourceId = 'shared';
	h.address = 'hello@example.test';
	h.save.mockResolvedValue({ id: 'saved' });
	h.encrypt.mockResolvedValue('encrypted to mailbox');
	h.lookup.mockImplementation(async () => new Map());
	Object.defineProperty(Document.prototype, 'execCommand', { configurable: true, value: vi.fn() });
	Object.defineProperty(Document.prototype, 'queryCommandState', {
		configurable: true,
		value: vi.fn(() => false)
	});
	Object.defineProperty(Document.prototype, 'queryCommandValue', {
		configurable: true,
		value: vi.fn(() => '')
	});
});
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	compose.close();
	document.body.innerHTML = '';
});
describe('encrypted draft editor', () => {
	it('shows a visible error, preserves ciphertext, and cannot save or send the placeholder', async () => {
		h.decrypt.mockRejectedValue(new Error('No decryption key packets found'));
		await show();
		await vi.waitFor(() =>
			expect(document.querySelector('[role="alert"]')?.textContent).toContain(
				'This draft could not be decrypted'
			)
		);
		expect(document.querySelector('[role="alert"]')?.closest('iframe')).toBeNull();
		expect(compose.encryptedDraftBody).toBe(ciphertext);
		const send = [...document.querySelectorAll('button')].find(
			(b) => b.textContent?.trim() === 'Send'
		)!;
		expect(send.disabled).toBe(true);
		send.click();
		window.dispatchEvent(new CustomEvent('compose-autosave'));
		await tick();
		expect(h.save).not.toHaveBeenCalled();
		expect(h.send).not.toHaveBeenCalled();
		expect(h.encrypt).not.toHaveBeenCalled();
	});
	it('retries successfully and saves using the selected resource', async () => {
		h.decrypt
			.mockRejectedValueOnce(new Error('No decryption key packets found'))
			.mockResolvedValueOnce('<div data-zone="compose"><p>Shared text</p></div>');
		await show();
		await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull());
		[...document.querySelectorAll('button')]
			.find((b) => b.textContent?.trim() === 'Try again')!
			.click();
		await vi.waitFor(() => expect(compose.encryptedDraftBody).toBe(''));
		expect(compose.body).toContain('Shared text');
		expect(document.querySelector('iframe')?.contentDocument?.body.textContent).toContain(
			'Shared text'
		);
		window.dispatchEvent(new CustomEvent('compose-autosave'));
		await vi.waitFor(() => expect(h.save).toHaveBeenCalled());
		expect(h.encrypt).toHaveBeenCalledWith(expect.stringContaining('Shared text'), 'shared');
		expect(h.save).toHaveBeenCalledWith(
			expect.objectContaining({ textBody: 'encrypted to mailbox', htmlBody: undefined })
		);
	});
});

it('never uploads plaintext when draft encryption fails and keeps the editor open on close', async () => {
	h.decrypt.mockResolvedValue('<div data-zone="compose">Unsaved private text</div>');
	h.encrypt.mockRejectedValue(new Error('No mailbox key'));
	await show();
	await vi.waitFor(() => expect(compose.encryptedDraftBody).toBe(''));
	compose.dirty = true;
	const close = [...document.querySelectorAll('button')].find((b) => b.title === 'Close')!;
	close.click();
	await vi.waitFor(() =>
		expect(document.querySelector('[role="alert"]')?.textContent).toContain(
			'could not be encrypted and saved'
		)
	);
	expect(h.save).not.toHaveBeenCalled();
	expect(compose.isOpen).toBe(true);
	expect(compose.body).toContain('Unsaved private text');
});
it('ignores a late decrypt result after another draft is opened', async () => {
	let resolve!: (html: string) => void;
	h.decrypt
		.mockImplementationOnce(
			() =>
				new Promise<string>((r) => {
					resolve = r;
				})
		)
		.mockResolvedValueOnce('<div data-zone="compose">Second draft</div>');
	await show();
	await vi.waitFor(() => expect(h.decrypt).toHaveBeenCalledTimes(1));
	compose.openDraft(draft('second'));
	await vi.waitFor(() => expect(compose.body).toContain('Second draft'));
	resolve('<div data-zone="compose">First draft</div>');
	await tick();
	expect(compose.body).toContain('Second draft');
	expect(compose.body).not.toContain('First draft');
});

it.each(['shared', null])(
	'uses the selected mailbox sender for draft saves (resource=%s)',
	async (resourceId) => {
		h.resourceId = resourceId;
		h.decrypt.mockResolvedValue('<div data-zone="compose">Draft text</div>');
		await show();
		await vi.waitFor(() => expect(compose.encryptedDraftBody).toBe(''));
		window.dispatchEvent(new CustomEvent('compose-autosave'));
		await vi.waitFor(() => expect(h.save).toHaveBeenCalled());
		expect(h.save).toHaveBeenCalledWith(
			expect.objectContaining({
				from: [
					{
						name: resourceId ? 'Hello' : 'Personal',
						email: resourceId ? 'hello@example.test' : 'personal@example.test'
					}
				]
			})
		);
		if (resourceId) expect(document.body.textContent).toContain('hello@example.test');
	}
);

it('does not fall back to the personal sender when a selected resource has no address', async () => {
	h.address = '';
	h.decrypt.mockResolvedValue('<div data-zone="compose">Draft text</div>');
	await show();
	await vi.waitFor(() => expect(compose.encryptedDraftBody).toBe(''));
	window.dispatchEvent(new CustomEvent('compose-autosave'));
	await vi.waitFor(() =>
		expect(document.querySelector('[role="alert"]')?.textContent).toContain(
			'could not be encrypted and saved'
		)
	);
	expect(document.body.textContent).toContain('Mailbox sender unavailable');
	expect(h.save).not.toHaveBeenCalled();
});

// A recipient whose key lookup failed (network, server) is not a recipient without a key: the
// message would go out unencrypted to them, so compose says so and doesn't send.
it('does not claim encryption, or send, while a recipient key lookup has failed', async () => {
	h.lookup.mockImplementation(
		async (emails: string[]) =>
			new Map(
				emails.map((email) => [email, { email, status: 'error', reason: 'Key lookup failed' }])
			)
	);
	h.decrypt.mockResolvedValue('<div data-zone="compose">Hello</div>');
	await show();
	await vi.waitFor(() => expect(compose.encryptedDraftBody).toBe(''));
	await vi.waitFor(() =>
		expect(document.body.textContent).toContain("Couldn't check the key for target@example.test")
	);
	expect(document.querySelector('[data-encryption]')).toBeNull();

	const calls = h.lookup.mock.calls.length;
	[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Send')!.click();
	await vi.waitFor(() =>
		expect(h.error).toHaveBeenCalledWith(
			expect.stringContaining("Couldn't check the encryption key for target@example.test")
		)
	);
	expect(h.send).not.toHaveBeenCalled();
	await vi.waitFor(() => expect(h.lookup.mock.calls.length).toBeGreaterThan(calls));
});

// A recipient that blocks the send: the form says why and what the sender can do, opens the
// explanation on request, and looks the recipient up again when the explanation closes.
it('says why a recipient blocks the send, offers the explanation, and looks them up again afterwards', async () => {
	const { KeyTrustError } = await import('@faral/keys/trust');
	const { trustNotice } = await import('$lib/kms/trust-notice.svelte.js');
	const refusal = new KeyTrustError(
		'target@example.test',
		'identity changed',
		'identity-changed',
		'cd'.repeat(32)
	);
	let accepted = false;
	h.lookup.mockImplementation(
		async (emails: string[]) =>
			new Map(
				emails.map((email) => [
					email,
					accepted
						? { email, status: 'verified' }
						: { email, status: 'blocked', reason: refusal.message, trustError: refusal }
				])
			)
	);
	h.decrypt.mockResolvedValue('<div data-zone="compose">Hello</div>');
	await show();
	await vi.waitFor(() => expect(compose.encryptedDraftBody).toBe(''));
	const list = () => document.querySelector('[aria-label="Recipients that block sending"]');
	await vi.waitFor(() =>
		expect(list()?.textContent).toContain(
			"Couldn't use target@example.test's account. It looks different from last time."
		)
	);
	expect(document.body.textContent).not.toContain('resolve recipient key issues');

	// Nothing is on screen from the notice until the sender asks.
	expect(trustNotice.current).toBeNull();
	[...list()!.querySelectorAll('button')]
		.find((b) => b.textContent?.trim() === 'What can I do?')!
		.click();
	expect(trustNotice.current).toBe(refusal);
	expect(trustNotice.explaining).toBe(true);

	// The sender confirmed the person in the explanation; it closes.
	accepted = true;
	const calls = h.lookup.mock.calls.length;
	await tick();
	trustNotice.dismiss();
	await vi.waitFor(() => expect(h.lookup.mock.calls.length).toBeGreaterThan(calls));
	expect(h.lookup.mock.calls.at(-1)![0]).toEqual(['target@example.test']);
	await vi.waitFor(() => expect(list()).toBeNull());
});

it('tells a sender in plain words about a withdrawn key, with nothing to accept', async () => {
	h.lookup.mockImplementation(
		async (emails: string[]) =>
			new Map(
				emails.map((email) => [
					email,
					{ email, status: 'blocked', reason: 'Key has been revoked', isRevoked: true }
				])
			)
	);
	h.decrypt.mockResolvedValue('<div data-zone="compose">Hello</div>');
	await show();
	await vi.waitFor(() => expect(compose.encryptedDraftBody).toBe(''));
	const list = () => document.querySelector('[aria-label="Recipients that block sending"]');
	await vi.waitFor(() =>
		expect(list()?.textContent).toContain(
			'target@example.test withdrew their encryption key. Ask them for a new one, or remove them to send.'
		)
	);
	expect(list()!.querySelector('button')).toBeNull();
	expect(list()!.textContent).not.toMatch(/revoked|PGP/i);
});

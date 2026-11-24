import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, MailDeltaMessage } from '$lib/api/types.js';

// A delta names the account it is about: `accountId` is the shared-resource id the gateway
// routed it to, and absent means the user's own mailbox. The store shows one account at a
// time and every refresh it makes is scoped to that one, so a delta for another account must
// not touch the list on screen.

vi.mock('$app/env', () => ({ browser: true }));

Object.defineProperty(globalThis, 'window', {
	writable: true,
	value: { __CONFIG__: {}, addEventListener() {}, removeEventListener() {}, location: { href: '' } }
});

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
	writable: true,
	value: {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => storage.set(k, v),
		removeItem: (k: string) => storage.delete(k),
		clear: () => storage.clear()
	}
});

const h = vi.hoisted(() => ({
	queryEmails: vi.fn(),
	getMailboxes: vi.fn(),
	activeAccount: null as string | null
}));

vi.mock('$lib/api/mail.js', () => ({
	queryEmails: h.queryEmails,
	getMailboxes: h.getMailboxes,
	getMailAccount: () => h.activeAccount
}));
vi.mock('$lib/stores/realtime.svelte.js', () => ({
	realtime: { onReconnect: vi.fn(), connected: false }
}));
vi.mock('$lib/stores/ui.svelte.js', () => ({
	ui: {
		clearThreadSelection: vi.fn(),
		clearExpandedThreads: vi.fn(),
		isThreadExpanded: () => false,
		expandedThreadIds: new Set(),
		fullyExpandedThreadIds: new Set()
	}
}));
vi.mock('$lib/stores/auth.svelte.js', () => ({ auth: {} }));
vi.mock('$lib/stores/toast.svelte.js', () => ({
	toast: { show: vi.fn(), error: vi.fn(), success: vi.fn() }
}));
vi.mock('$lib/search/orchestrator.js', () => ({
	searchOrch: { indexDocs: vi.fn(), removeDocs: vi.fn() },
	indexDocs: vi.fn(),
	removeDocs: vi.fn(),
	// Mail deltas update the index of the account they name through these.
	indexMailEntries: vi.fn(),
	removeMail: vi.fn(),
	hasMailIndex: vi.fn(() => true),
	setActiveMailIndex: vi.fn()
}));

function mkEmail(id: string): Email {
	return { id, threadId: `t-${id}`, receivedAt: '2026-01-01T00:00:00Z' } as unknown as Email;
}

function deletedDelta(emailId: string, accountId?: string): MailDeltaMessage {
	return {
		type: 'mail.delta',
		eventId: `evt-${emailId}-${accountId ?? 'own'}`,
		eventType: 'mail.deleted',
		occurredAt: '2026-01-01T00:00:00Z',
		accountId,
		emailId
	};
}

/** Load the store with two emails in the selected mailbox. */
async function storeWithEmails() {
	vi.resetModules();
	h.queryEmails.mockReset();
	h.getMailboxes.mockReset();
	const fixtures = [mkEmail('e-1'), mkEmail('e-2')];
	h.queryEmails.mockImplementation(async (_mailboxId?: string, position = 0, limit = 50) => ({
		emails: fixtures.slice(position, position + limit),
		total: 0,
		position,
		threadCounts: {}
	}));
	h.getMailboxes.mockResolvedValue([{ id: 'mb-inbox', name: 'Inbox', role: 'inbox' }]);
	const { mail } = await import('./mail.svelte.js');
	await mail.selectMailbox('mb-inbox');
	return mail;
}

/** Deltas are queued, so let the microtask chain drain before asserting. */
async function settle() {
	for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe('mail store — delta account scoping', () => {
	beforeEach(() => {
		storage.clear();
		h.activeAccount = null;
	});

	it('applies a delta for the user’s own mailbox when no account is selected', async () => {
		const mail = await storeWithEmails();
		expect(mail.emails.map((e) => e.id)).toEqual(['e-1', 'e-2']);

		mail.handleWsDelta(deletedDelta('e-1'));
		await settle();

		expect(mail.emails.map((e) => e.id)).toEqual(['e-2']);
	});

	it('ignores a shared-mailbox delta while the own mailbox is on screen', async () => {
		const mail = await storeWithEmails();

		mail.handleWsDelta(deletedDelta('e-1', 'res-shared'));
		await settle();

		expect(mail.emails.map((e) => e.id)).toEqual(['e-1', 'e-2']);
	});

	it('applies a delta for the shared mailbox that is on screen', async () => {
		h.activeAccount = 'res-shared';
		const mail = await storeWithEmails();

		mail.handleWsDelta(deletedDelta('e-1', 'res-shared'));
		await settle();

		expect(mail.emails.map((e) => e.id)).toEqual(['e-2']);
	});

	it('ignores an own-mailbox delta while a shared mailbox is on screen', async () => {
		h.activeAccount = 'res-shared';
		const mail = await storeWithEmails();

		mail.handleWsDelta(deletedDelta('e-1'));
		await settle();

		expect(mail.emails.map((e) => e.id)).toEqual(['e-1', 'e-2']);
	});

	it('ignores a delta for a different shared mailbox', async () => {
		h.activeAccount = 'res-shared';
		const mail = await storeWithEmails();

		mail.handleWsDelta(deletedDelta('e-1', 'res-other'));
		await settle();

		expect(mail.emails.map((e) => e.id)).toEqual(['e-1', 'e-2']);
	});
});

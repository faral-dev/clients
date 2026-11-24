import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	listPersonalMailboxes: vi.fn(),
	listMySharedResources: vi.fn(),
	setMailAccount: vi.fn(),
	sharedMailboxKeys: vi.fn(),
	sharedMailboxKeyring: vi.fn(),
	clearSharedMailboxKeys: vi.fn(),
	ensureMailKey: vi.fn(),
	mailPrivateKeys: [] as unknown[],
	otherMailIndexes: vi.fn((): string[] => []),
	dropMailIndex: vi.fn()
}));

vi.mock('$app/env', () => ({ browser: true }));

// Map-backed localStorage: the store persists the selected account there, and "a refresh
// lands you back where you were" is the behaviour worth testing.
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
vi.mock('$lib/api/personal-mailboxes.js', () => ({
	listPersonalMailboxes: h.listPersonalMailboxes
}));
vi.mock('$lib/api/shared-resources.js', () => ({ listMySharedResources: h.listMySharedResources }));
vi.mock('$lib/api/mail.js', () => ({ setMailAccount: h.setMailAccount }));
vi.mock('$lib/vault/shared-mailbox-crypto.js', () => ({
	sharedMailboxKeys: h.sharedMailboxKeys,
	sharedMailboxKeyring: h.sharedMailboxKeyring,
	clearSharedMailboxKeys: h.clearSharedMailboxKeys
}));
vi.mock('$lib/vault/vault.svelte.js', () => ({
	vault: {
		ensureMailKey: h.ensureMailKey,
		get mailPrivateKey() {
			return h.mailPrivateKeys[0] ?? null;
		},
		get mailPrivateKeys() {
			return h.mailPrivateKeys;
		}
	}
}));
vi.mock('$lib/search/orchestrator.js', () => ({
	otherMailIndexes: h.otherMailIndexes,
	dropMailIndex: h.dropMailIndex
}));

import { accountsStore, activeMailKeys, mailSourceFor } from './accounts.svelte.js';

const PERSONAL = {
	id: 'p-1',
	type: 'mailbox',
	name: 'Private',
	address: 'qx7-zorb.extra@faralmail.com',
	provisioning_status: 'ready'
};

const SHARED = {
	id: 's-1',
	type: 'mailbox',
	name: 'Support',
	address: 'support@faral.io',
	provisioning_status: 'ready',
	permissions: ['read']
};

const SHARED_CALENDAR = {
	id: 's-2',
	type: 'calendar',
	name: 'Team',
	provisioning_status: 'ready',
	permissions: ['view']
};

beforeEach(() => {
	vi.clearAllMocks();
	localStorage.clear();
	h.listPersonalMailboxes.mockResolvedValue([]);
	h.listMySharedResources.mockResolvedValue([]);
	accountsStore.reset();
	accountsStore.stop();
});

afterEach(() => {
	accountsStore.stop();
	vi.useRealTimers();
});

describe('the account list', () => {
	it('always offers the primary mailbox, even with nothing else', async () => {
		await accountsStore.load('qx7-zorb@faralmail.com');

		expect(accountsStore.list).toHaveLength(1);
		expect(accountsStore.list[0]).toMatchObject({
			id: null,
			kind: 'primary',
			address: 'qx7-zorb@faralmail.com'
		});
		expect(accountsStore.hasOthers).toBe(false);
	});

	it('gathers personal and shared mailboxes', async () => {
		h.listPersonalMailboxes.mockResolvedValue([PERSONAL]);
		h.listMySharedResources.mockResolvedValue([SHARED]);

		await accountsStore.load('qx7-zorb@faralmail.com');

		expect(accountsStore.list.map((a) => a.kind)).toEqual(['primary', 'personal', 'shared']);
		expect(accountsStore.hasOthers).toBe(true);
	});

	// A calendar is not something the mail UI can open.
	it('ignores shared resources that are not mailboxes', async () => {
		h.listMySharedResources.mockResolvedValue([SHARED_CALENDAR]);

		await accountsStore.load('qx7-zorb@faralmail.com');

		expect(accountsStore.list).toHaveLength(1);
	});

	// A personal mailbox is granted to its owner, so it comes back in both lists.
	it('lists a mailbox once when it appears as both personal and shared', async () => {
		h.listPersonalMailboxes.mockResolvedValue([PERSONAL]);
		h.listMySharedResources.mockResolvedValue([{ ...PERSONAL, permissions: ['read', 'send_as'] }]);

		await accountsStore.load('qx7-zorb@faralmail.com');

		expect(accountsStore.list).toHaveLength(2);
		expect(accountsStore.list[1].kind).toBe('personal');
	});

	it('survives an endpoint that fails', async () => {
		h.listPersonalMailboxes.mockRejectedValue(new Error('down'));
		h.listMySharedResources.mockResolvedValue([SHARED]);

		await accountsStore.load('qx7-zorb@faralmail.com');

		expect(accountsStore.list.map((a) => a.kind)).toEqual(['primary', 'shared']);
	});
});

describe('selecting an account', () => {
	beforeEach(async () => {
		h.listPersonalMailboxes.mockResolvedValue([PERSONAL]);
		await accountsStore.load('qx7-zorb@faralmail.com');
	});

	it('points the API at the selected account', () => {
		expect(accountsStore.select('p-1')).toBe(true);
		expect(h.setMailAccount).toHaveBeenLastCalledWith('p-1');
		expect(accountsStore.selected.name).toBe('Private');
	});

	it('sends null for the primary mailbox, so requests are unscoped', () => {
		accountsStore.select('p-1');
		accountsStore.select(null);
		expect(h.setMailAccount).toHaveBeenLastCalledWith(null);
	});

	it('refuses an account that does not exist', () => {
		expect(accountsStore.select('nope')).toBe(false);
		expect(accountsStore.selectedId).toBeNull();
	});

	it('refuses one the mail server has not finished setting up', async () => {
		h.listPersonalMailboxes.mockResolvedValue([{ ...PERSONAL, provisioning_status: 'pending' }]);
		await accountsStore.load('qx7-zorb@faralmail.com');

		expect(accountsStore.select('p-1')).toBe(false);
	});
});

// Refresh persistence: a reload must land back in the mailbox the user was reading.
describe('remembering the selected account', () => {
	it('restores the account across a reload', async () => {
		h.listPersonalMailboxes.mockResolvedValue([PERSONAL]);
		await accountsStore.load('qx7-zorb@faralmail.com');
		accountsStore.select('p-1');

		// A second load is what a refresh does.
		await accountsStore.load('qx7-zorb@faralmail.com');

		expect(accountsStore.selectedId).toBe('p-1');
		expect(h.setMailAccount).toHaveBeenLastCalledWith('p-1');
	});

	// Being removed from a shared mailbox must not leave the UI pointed at a 404.
	it('falls back to the primary when the saved account is gone', async () => {
		h.listMySharedResources.mockResolvedValue([SHARED]);
		await accountsStore.load('qx7-zorb@faralmail.com');
		accountsStore.select('s-1');

		h.listMySharedResources.mockResolvedValue([]);
		await accountsStore.load('qx7-zorb@faralmail.com');

		expect(accountsStore.selectedId).toBeNull();
		expect(localStorage.getItem('faral:mailAccount')).toBeNull();
	});

	// A failed request is not an empty list. Conflating them threw the saved selection away
	// for good on a transient error: the user came back to the wrong inbox and reloading did
	// not help, because the id had been deleted. Caught by a flaky E2E run, not by this file.
	it('keeps the saved account when a listing fails', async () => {
		h.listPersonalMailboxes.mockResolvedValue([PERSONAL]);
		await accountsStore.load('qx7-zorb@faralmail.com');
		accountsStore.select('p-1');

		h.listPersonalMailboxes.mockRejectedValue(new Error('network'));
		await accountsStore.load('qx7-zorb@faralmail.com');

		expect(localStorage.getItem('faral:mailAccount')).toBe('p-1');

		// And it comes back when the request succeeds again.
		h.listPersonalMailboxes.mockResolvedValue([PERSONAL]);
		await accountsStore.load('qx7-zorb@faralmail.com');
		expect(accountsStore.selectedId).toBe('p-1');
	});

	it('forgets it only when the server says the account is gone', async () => {
		h.listMySharedResources.mockResolvedValue([SHARED]);
		await accountsStore.load('qx7-zorb@faralmail.com');
		accountsStore.select('s-1');

		// Both listings succeed and neither contains it: it really was removed.
		h.listMySharedResources.mockResolvedValue([]);
		await accountsStore.load('qx7-zorb@faralmail.com');

		expect(localStorage.getItem('faral:mailAccount')).toBeNull();
	});

	it('does not restore an account that is not ready yet', async () => {
		h.listPersonalMailboxes.mockResolvedValue([PERSONAL]);
		await accountsStore.load('qx7-zorb@faralmail.com');
		accountsStore.select('p-1');

		h.listPersonalMailboxes.mockResolvedValue([{ ...PERSONAL, provisioning_status: 'pending' }]);
		await accountsStore.load('qx7-zorb@faralmail.com');

		expect(accountsStore.selectedId).toBeNull();
	});
});

// Which keys open the mail moves with the account — get this wrong and the reader shows
// ciphertext, or worse, silently fails on a mailbox the user can read.
describe('activeMailKeys', () => {
	it('uses the user’s own mail keys for their own mailbox', async () => {
		h.mailPrivateKeys = ['primary-key', 'alias-key'];
		await accountsStore.load('qx7-zorb@faralmail.com');

		await expect(activeMailKeys()).resolves.toEqual(['primary-key', 'alias-key']);
		expect(h.ensureMailKey).toHaveBeenCalled();
		expect(h.sharedMailboxKeys).not.toHaveBeenCalled();
	});

	it('uses the resource keys for any other mailbox', async () => {
		h.listPersonalMailboxes.mockResolvedValue([PERSONAL]);
		h.sharedMailboxKeys.mockResolvedValue(['resource-key-v2', 'resource-key-v1']);
		await accountsStore.load('qx7-zorb@faralmail.com');
		accountsStore.select('p-1');

		await expect(activeMailKeys()).resolves.toEqual(['resource-key-v2', 'resource-key-v1']);
		expect(h.sharedMailboxKeys).toHaveBeenCalledWith('p-1');
	});
});

// Stalwart provisioning finishes after the create request returns, so a new mailbox is
// `pending` for its first few seconds. Without following it, the picker shows it greyed out
// as "Setting up…" until the user reloads — which they will not think to do, having just
// created it. Found in the browser, not in a unit test.
describe('following a mailbox that is still being set up', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	it('re-checks while a mailbox is pending, and stops once it is ready', async () => {
		h.listPersonalMailboxes.mockResolvedValue([{ ...PERSONAL, provisioning_status: 'pending' }]);
		await accountsStore.load('qx7-zorb@faralmail.com');
		expect(accountsStore.list[1].ready).toBe(false);

		h.listPersonalMailboxes.mockResolvedValue([PERSONAL]);
		await vi.advanceTimersByTimeAsync(3100);
		expect(accountsStore.list[1].ready).toBe(true);

		// Nothing pending any more, so no further polling.
		const callsAfterReady = h.listPersonalMailboxes.mock.calls.length;
		await vi.advanceTimersByTimeAsync(30_000);
		expect(h.listPersonalMailboxes.mock.calls.length).toBe(callsAfterReady);
	});

	it('gives up rather than polling for ever when provisioning never finishes', async () => {
		h.listPersonalMailboxes.mockResolvedValue([{ ...PERSONAL, provisioning_status: 'pending' }]);
		await accountsStore.load('qx7-zorb@faralmail.com');

		await vi.advanceTimersByTimeAsync(10 * 60 * 1000);

		// 1 initial + at most the poll budget (20).
		expect(h.listPersonalMailboxes.mock.calls.length).toBeLessThanOrEqual(21);
		expect(accountsStore.list[1].ready).toBe(false);
	});

	it('does not poll when everything is ready', async () => {
		h.listPersonalMailboxes.mockResolvedValue([PERSONAL]);
		await accountsStore.load('qx7-zorb@faralmail.com');

		const initial = h.listPersonalMailboxes.mock.calls.length;
		await vi.advanceTimersByTimeAsync(30_000);
		expect(h.listPersonalMailboxes.mock.calls.length).toBe(initial);
	});

	it('stops when the mail view goes away', async () => {
		h.listPersonalMailboxes.mockResolvedValue([{ ...PERSONAL, provisioning_status: 'pending' }]);
		await accountsStore.load('qx7-zorb@faralmail.com');

		accountsStore.stop();
		const initial = h.listPersonalMailboxes.mock.calls.length;
		await vi.advanceTimersByTimeAsync(30_000);
		expect(h.listPersonalMailboxes.mock.calls.length).toBe(initial);
	});
});

describe('search indexes follow access', () => {
	it('drops the index of a mailbox the server no longer lists, and keeps the others', async () => {
		h.listMySharedResources.mockResolvedValue([SHARED]);
		h.otherMailIndexes.mockReturnValue(['mail:s-1', 'mail:gone']);

		await accountsStore.load('me@faral.io');

		expect(h.dropMailIndex).toHaveBeenCalledWith('mail:gone');
		expect(h.dropMailIndex).not.toHaveBeenCalledWith('mail:s-1');
	});

	it('keeps every index when the listing failed: a failed request is not a revocation', async () => {
		h.listMySharedResources.mockRejectedValue(new Error('offline'));
		h.otherMailIndexes.mockReturnValue(['mail:s-1']);

		await accountsStore.load('me@faral.io');

		expect(h.dropMailIndex).not.toHaveBeenCalled();
	});

	it('reads each mailbox with its own account and keys', async () => {
		h.mailPrivateKeys = ['own-key'];
		h.sharedMailboxKeys.mockResolvedValue(['resource-key']);

		const own = mailSourceFor(null);
		const shared = mailSourceFor('s-1');

		expect(own.account).toBeNull();
		expect(await own.keys()).toEqual(['own-key']);
		expect(shared.account).toBe('s-1');
		expect(await shared.keys()).toEqual(['resource-key']);
		expect(h.sharedMailboxKeys).toHaveBeenCalledWith('s-1');

		// Only a shared mailbox has a versioned keyring, for its shared search snapshot.
		expect(own.keyring).toBeUndefined();
		h.sharedMailboxKeyring.mockResolvedValue([{ version: 3, key: 'resource-key' }]);
		expect(await shared.keyring!()).toEqual([{ version: 3, key: 'resource-key' }]);
		expect(h.sharedMailboxKeyring).toHaveBeenCalledWith('s-1');
		h.mailPrivateKeys = [];
	});
});

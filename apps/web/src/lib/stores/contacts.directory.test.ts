import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Contact, DirectoryEntry } from '$lib/api/types.js';

// Everyone in the tenant is a contact of everyone else in it. Colleagues are served live
// rather than copied into the address book, so the store merges two sources: the user's own
// cards, which they own and can change, and the directory, which they cannot.

const h = vi.hoisted(() => ({
	getAddressBooks: vi.fn(),
	queryContacts: vi.fn(),
	getDirectory: vi.fn(),
	contactPhotoUrl: vi.fn(),
	decryptContactList: vi.fn()
}));

vi.mock('$app/env', () => ({ browser: false }));
vi.mock('$lib/api/contacts.js', () => h);
vi.mock('$lib/vault/contact-crypto.js', () => ({
	encryptContactFields: vi.fn(),
	decryptContactList: h.decryptContactList,
	decryptContactFields: vi.fn()
}));
vi.mock('./toast.svelte.js', () => ({
	toast: { show: vi.fn(), error: vi.fn(), success: vi.fn() }
}));

function mkContact(id: string, displayName: string, email: string): Contact {
	return {
		id,
		firstName: displayName.split(' ')[0] ?? '',
		lastName: displayName.split(' ').slice(1).join(' '),
		displayName,
		email,
		phone: '',
		company: '',
		jobTitle: '',
		notes: '',
		categories: [],
		isFavorite: false
	};
}

function mkEntry(userId: string, name: string, email: string): DirectoryEntry {
	return { userId, email, name };
}

async function freshStore(own: Contact[], entries: DirectoryEntry[]) {
	vi.resetModules();
	h.queryContacts.mockResolvedValue({ contacts: own, total: own.length, position: 0 });
	h.decryptContactList.mockImplementation(async (list: Contact[]) => list);
	h.getDirectory.mockResolvedValue(entries);
	const mod = await import('./contacts.svelte.js');
	await mod.contacts.loadContacts();
	await mod.contacts.loadDirectory();
	return mod.contacts;
}

describe('contacts store — the tenant directory', () => {
	beforeEach(() => {
		h.queryContacts.mockReset();
		h.getDirectory.mockReset();
		h.decryptContactList.mockReset();
	});

	it('shows colleagues alongside the user’s own contacts', async () => {
		const store = await freshStore(
			[mkContact('c-1', 'Zoe Zimmer', 'zoe@example.com')],
			[mkEntry('u-1', 'Bob Brown', 'bob@faral.io')]
		);

		store.setGroupFilter('all');
		expect(store.filteredContacts.map((c) => c.email)).toEqual(['bob@faral.io', 'zoe@example.com']);
		expect(store.totalCount).toBe(2);
	});

	it('hides a colleague the user has saved their own card for', async () => {
		const store = await freshStore(
			[mkContact('c-1', 'Bob (work)', 'BOB@faral.io')],
			[mkEntry('u-1', 'Bob Brown', 'bob@faral.io')]
		);

		store.setGroupFilter('all');
		// The user's own card wins: it may carry a phone number or a note the directory has
		// no way to know about. Matching is case-insensitive.
		expect(store.filteredContacts.map((c) => c.id)).toEqual(['c-1']);
		expect(store.directoryCount).toBe(0);
	});

	it('lists only colleagues under the directory filter', async () => {
		const store = await freshStore(
			[mkContact('c-1', 'Zoe Zimmer', 'zoe@example.com')],
			[mkEntry('u-1', 'Bob Brown', 'bob@faral.io'), mkEntry('u-2', 'Ann Ash', 'ann@faral.io')]
		);

		store.setGroupFilter('directory');
		expect(store.filteredContacts.map((c) => c.email)).toEqual(['ann@faral.io', 'bob@faral.io']);
	});

	it('keeps colleagues out of favourites and groups', async () => {
		const own = mkContact('c-1', 'Zoe Zimmer', 'zoe@example.com');
		own.isFavorite = true;
		own.categories = ['Team'];
		const store = await freshStore(own ? [own] : [], [mkEntry('u-1', 'Bob Brown', 'bob@faral.io')]);

		// Neither is a property a colleague can have: there is no card to write it to.
		store.setGroupFilter('favorites');
		expect(store.filteredContacts.map((c) => c.id)).toEqual(['c-1']);
		store.setGroupFilter('Team');
		expect(store.filteredContacts.map((c) => c.id)).toEqual(['c-1']);
	});

	it('searches colleagues by name and address', async () => {
		const store = await freshStore(
			[],
			[mkEntry('u-1', 'Bob Brown', 'bob@faral.io'), mkEntry('u-2', 'Ann Ash', 'ann@faral.io')]
		);

		store.setGroupFilter('all');
		store.setSearchQuery('brown');
		expect(store.filteredContacts.map((c) => c.email)).toEqual(['bob@faral.io']);
		store.setSearchQuery('ann@');
		expect(store.filteredContacts.map((c) => c.email)).toEqual(['ann@faral.io']);
	});

	it('marks a colleague as read-only and selects them by id', async () => {
		const store = await freshStore(
			[mkContact('c-1', 'Zoe Zimmer', 'zoe@example.com')],
			[mkEntry('u-1', 'Bob Brown', 'bob@faral.io')]
		);

		store.selectContact('dir:u-1');
		expect(store.selectedContact?.email).toBe('bob@faral.io');
		expect(store.isDirectoryContact('dir:u-1')).toBe(true);
		expect(store.isDirectoryContact('c-1')).toBe(false);
		expect(store.isDirectoryContact(null)).toBe(false);
	});

	it('splits a single-word name into a display name without a surname', async () => {
		const store = await freshStore([], [mkEntry('u-1', 'Madonna', 'madonna@faral.io')]);

		const entry = store.directory[0];
		expect(entry.displayName).toBe('Madonna');
		expect(entry.lastName).toBe('');
	});

	it('falls back to the address when a colleague has no name', async () => {
		const store = await freshStore([], [mkEntry('u-1', '   ', 'noname@faral.io')]);

		expect(store.directory[0].displayName).toBe('noname@faral.io');
	});

	it('keeps the user’s own contacts when the directory fails to load', async () => {
		vi.resetModules();
		h.queryContacts.mockResolvedValue({
			contacts: [mkContact('c-1', 'Zoe Zimmer', 'zoe@example.com')],
			total: 1,
			position: 0
		});
		h.decryptContactList.mockImplementation(async (list: Contact[]) => list);
		h.getDirectory.mockRejectedValue(new Error('500'));
		const { contacts: store } = await import('./contacts.svelte.js');
		await store.loadContacts();
		await store.loadDirectory();

		store.setGroupFilter('all');
		expect(store.filteredContacts.map((c) => c.id)).toEqual(['c-1']);
		expect(store.directoryCount).toBe(0);
	});

	it('is empty for a tenant with nobody else in it', async () => {
		const store = await freshStore([mkContact('c-1', 'Zoe Zimmer', 'zoe@example.com')], []);

		expect(store.directoryCount).toBe(0);
		store.setGroupFilter('all');
		expect(store.filteredContacts.map((c) => c.id)).toEqual(['c-1']);
	});
});

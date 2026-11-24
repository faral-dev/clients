// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Contact, DirectoryEntry } from '$lib/api/types.js';

const h = vi.hoisted(() => ({
	getAddressBooks: vi.fn(),
	getDirectory: vi.fn(),
	queryContacts: vi.fn(),
	createContact: vi.fn(),
	updateContact: vi.fn(),
	deleteContact: vi.fn(),
	batchDeleteContacts: vi.fn(),
	encryptContactFields: vi.fn(),
	decryptContactList: vi.fn(),
	toastError: vi.fn()
}));

vi.mock('$app/env', () => ({ browser: true }));
vi.mock('$lib/api/contacts.js', () => ({
	getAddressBooks: h.getAddressBooks,
	getDirectory: h.getDirectory,
	queryContacts: h.queryContacts,
	createContact: h.createContact,
	updateContact: h.updateContact,
	deleteContact: h.deleteContact,
	batchDeleteContacts: h.batchDeleteContacts
}));
vi.mock('$lib/vault/contact-crypto.js', () => ({
	encryptContactFields: h.encryptContactFields,
	decryptContactList: h.decryptContactList,
	decryptContactFields: vi.fn()
}));
vi.mock('./toast.svelte.js', () => ({
	toast: { show: vi.fn(), error: h.toastError, success: vi.fn() }
}));

// Node's own (flag-gated) localStorage global shadows jsdom's, so give the store a real one.
const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
	configurable: true,
	value: {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, String(v)),
		removeItem: (k: string) => void storage.delete(k),
		clear: () => storage.clear()
	}
});

function mk(id: string, displayName: string, extra: Partial<Contact> = {}): Contact {
	return {
		id,
		firstName: displayName.split(' ')[0],
		lastName: displayName.split(' ').slice(1).join(' '),
		displayName,
		email: `${id}@example.com`,
		phone: '',
		company: '',
		jobTitle: '',
		notes: '',
		categories: [],
		isFavorite: false,
		...extra
	};
}

const SELECTED_KEY = 'faral:contacts:selectedId';

/** A fresh store module, loaded with the given cards and colleagues. */
async function load(own: Contact[], colleagues: DirectoryEntry[] = []) {
	vi.resetModules();
	h.queryContacts.mockResolvedValue({ contacts: own, total: own.length, position: 0 });
	h.getDirectory.mockResolvedValue(colleagues);
	const { contacts } = await import('./contacts.svelte.js');
	await Promise.all([contacts.loadContacts(), contacts.loadDirectory()]);
	return contacts;
}

beforeEach(() => {
	vi.clearAllMocks();
	localStorage.clear();
	h.decryptContactList.mockImplementation(async (list: Contact[]) => list);
	h.encryptContactFields.mockImplementation(async (req: unknown) => ({
		cleaned: { ...(req as object), sealed: true }
	}));
	h.updateContact.mockResolvedValue({ status: 'updated' });
	vi.spyOn(console, 'error').mockImplementation(() => {});
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('loading', () => {
	it('decrypts the cards and sorts them by name', async () => {
		h.decryptContactList.mockImplementation(async (list: Contact[]) =>
			list.map((c) => ({ ...c, displayName: c.displayName.replace('enc:', '') }))
		);
		const store = await load([mk('c-1', 'enc:Zoe Zimmer'), mk('c-2', 'enc:Ann Lee')]);

		expect(h.queryContacts).toHaveBeenCalledWith(undefined, undefined, 0, 1000);
		expect(store.contacts.map((c) => c.displayName)).toEqual(['Ann Lee', 'Zoe Zimmer']);
		expect(store.loading).toBe(false);
	});

	it('keeps what it had when a reload fails, and stops loading', async () => {
		const store = await load([mk('c-1', 'Ann Lee')]);
		h.queryContacts.mockRejectedValue(new Error('offline'));

		await store.loadContacts();

		expect(store.contacts.map((c) => c.id)).toEqual(['c-1']);
		expect(store.loading).toBe(false);
	});

	it('loads the address books, and survives when it cannot', async () => {
		const store = await load([]);
		h.getAddressBooks.mockResolvedValue([{ id: 'ab-1', name: 'Personal' }]);
		await store.loadAddressBooks();
		expect(store.addressBooks).toEqual([{ id: 'ab-1', name: 'Personal' }]);

		h.getAddressBooks.mockRejectedValue(new Error('offline'));
		await store.loadAddressBooks();
		expect(store.addressBooks).toEqual([{ id: 'ab-1', name: 'Personal' }]);
	});

	it('offers the user’s cards and colleagues together in pickers, sorted by name', async () => {
		const store = await load(
			[mk('c-1', 'Zoe Zimmer')],
			[{ userId: 'u-1', email: 'bob@faral.io', name: 'Bob Brown' }]
		);

		expect(store.pickable.map((c) => c.displayName)).toEqual(['Bob Brown', 'Zoe Zimmer']);
		// `contacts` stays the user's own cards: callers use its emptiness to decide to load.
		expect(store.contacts.map((c) => c.id)).toEqual(['c-1']);
	});
});

describe('restoring the selection after a refresh', () => {
	it('keeps a selected card that still exists', async () => {
		localStorage.setItem(SELECTED_KEY, 'c-1');
		const store = await load([mk('c-1', 'Ann Lee')]);

		store.restoreSelection();

		expect(store.selectedContactId).toBe('c-1');
		expect(localStorage.getItem(SELECTED_KEY)).toBe('c-1');
	});

	// Regression: a colleague has no card in the address book, so a check against the cards
	// alone dropped them and every refresh closed the colleague the user was looking at.
	it('keeps a selected colleague from the directory', async () => {
		localStorage.setItem(SELECTED_KEY, 'dir:u-1');
		const store = await load([], [{ userId: 'u-1', email: 'bob@faral.io', name: 'Bob Brown' }]);

		store.restoreSelection();

		expect(store.selectedContactId).toBe('dir:u-1');
		expect(store.selectedContact?.email).toBe('bob@faral.io');
	});

	it('drops a colleague who has left the tenant', async () => {
		localStorage.setItem(SELECTED_KEY, 'dir:u-gone');
		const store = await load([], [{ userId: 'u-1', email: 'bob@faral.io', name: 'Bob Brown' }]);

		store.restoreSelection();

		expect(store.selectedContactId).toBeNull();
		expect(localStorage.getItem(SELECTED_KEY)).toBeNull();
	});
});

describe('filtering and search', () => {
	const people = () => [
		mk('c-1', 'Ann Lee', { isFavorite: true, categories: ['Work'], company: 'Acme' }),
		mk('c-2', 'Bob Brown', { categories: ['Work', 'Family'], phone: '+31 6 1234' }),
		mk('c-3', 'Cat Cole', {
			addresses: { a1: { full: '1 Canal St, Amsterdam' } },
			onlineServices: { s1: { service: 'Matrix', user: '@cat:matrix.org' } }
		}),
		mk('c-4', 'Dan Dorn', {
			addresses: { a1: { components: [{ kind: 'locality', value: 'Utrecht' }] } },
			onlineServices: { s1: { service: 'GitHub', user: 'dandorn' } }
		})
	];

	it('shows favourites under the favourites filter', async () => {
		const store = await load(people());
		store.setGroupFilter('favorites');
		expect(store.filteredContacts.map((c) => c.id)).toEqual(['c-1']);
		expect(store.favoriteCount).toBe(1);
	});

	it('shows a group’s members under its filter', async () => {
		const store = await load(people());
		store.setGroupFilter('Family');
		expect(store.filteredContacts.map((c) => c.id)).toEqual(['c-2']);
	});

	it.each([
		['name', 'bob', ['c-2']],
		['address', 'C-1@EXAMPLE', ['c-1']],
		['company', 'acme', ['c-1']],
		['phone', '1234', ['c-2']],
		['full address', 'amsterdam', ['c-3']],
		['address component', 'utrecht', ['c-4']],
		['online handle', '@cat:matrix', ['c-3']],
		['online service', 'github', ['c-4']],
		['nothing', 'zzz', []]
	])('searches by %s', async (_, q, ids) => {
		const store = await load(people());
		store.setGroupFilter('all');
		store.setSearchQuery(`  ${q}  `);
		expect(store.filteredContacts.map((c) => c.id)).toEqual(ids);
	});

	it('searches within the active group only', async () => {
		const store = await load(people());
		store.setGroupFilter('Work');
		store.setSearchQuery('ann');
		expect(store.filteredContacts.map((c) => c.id)).toEqual(['c-1']);
	});

	it('knows an address from a card’s main or extra addresses, ignoring case', async () => {
		const store = await load([
			mk('c-1', 'Ann Lee', { emails: { e1: { address: 'ann@work.example' } } })
		]);
		expect(store.isKnownContact('C-1@example.com')).toBe(true);
		expect(store.isKnownContact('ANN@work.example')).toBe(true);
		expect(store.isKnownContact('stranger@example.com')).toBe(false);
	});
});

describe('groups', () => {
	it('counts each group’s members, never lists Favorites as a group, and sorts by name', async () => {
		const store = await load([
			mk('c-1', 'Ann Lee', { categories: ['Work', 'Favorites'] }),
			mk('c-2', 'Bob Brown', { categories: ['Work', 'Book club'] })
		]);

		expect(store.groups.map(({ name, count }) => ({ name, count }))).toEqual([
			{ name: 'Book club', count: 1 },
			{ name: 'Work', count: 2 }
		]);
	});

	it('gives a group the same colour every time, from the palette', async () => {
		const store = await load([mk('c-1', 'Ann Lee', { categories: ['Work'] })]);
		const color = store.groups[0].color;
		expect(color).toMatch(/^#[0-9a-f]{6}$/i);
		expect(store.groupColor('Work')).toBe(color);
	});

	it('lists a new empty group, remembers it across a reload, and adds it once', async () => {
		const store = await load([]);
		store.addGroup('Neighbours');
		store.addGroup('Neighbours');
		expect(store.groups).toEqual([
			{ name: 'Neighbours', count: 0, color: store.groupColor('Neighbours') }
		]);

		const reloaded = await load([]);
		expect(reloaded.groups.map((g) => g.name)).toEqual(['Neighbours']);

		reloaded.removeGroup('Neighbours');
		expect(reloaded.groups).toEqual([]);
	});

	it('survives a corrupt saved group list', async () => {
		localStorage.setItem('faral:contacts:customGroups', '{not json');
		const store = await load([]);
		expect(store.groups).toEqual([]);
	});

	it('adds a contact to a group and saves the new list', async () => {
		const store = await load([mk('c-1', 'Ann Lee', { categories: ['Work'] })]);

		await store.addContactToGroup('c-1', 'Family');

		expect(h.updateContact).toHaveBeenCalledWith('c-1', { categories: ['Work', 'Family'] });
		expect(store.contacts[0].categories).toEqual(['Work', 'Family']);
	});

	it('does not add a contact to a group twice, or a contact that does not exist', async () => {
		const store = await load([mk('c-1', 'Ann Lee', { categories: ['Work'] })]);

		await store.addContactToGroup('c-1', 'Work');
		await store.addContactToGroup('c-404', 'Work');

		expect(h.updateContact).not.toHaveBeenCalled();
	});

	it('puts the contact back when adding to a group fails', async () => {
		const store = await load([mk('c-1', 'Ann Lee', { categories: ['Work'] })]);
		h.updateContact.mockRejectedValue(new Error('offline'));

		await store.addContactToGroup('c-1', 'Family');

		expect(store.contacts[0].categories).toEqual(['Work']);
		expect(h.toastError).toHaveBeenCalledWith('Failed to add contact to group');
	});

	it('removes a contact from a group, and puts it back when that fails', async () => {
		const store = await load([mk('c-1', 'Ann Lee', { categories: ['Work', 'Family'] })]);

		await store.removeContactFromGroup('c-1', 'Work');
		expect(h.updateContact).toHaveBeenLastCalledWith('c-1', { categories: ['Family'] });
		expect(store.contacts[0].categories).toEqual(['Family']);

		h.updateContact.mockRejectedValue(new Error('offline'));
		await store.removeContactFromGroup('c-1', 'Family');
		expect(store.contacts[0].categories).toEqual(['Family']);
		expect(h.toastError).toHaveBeenCalledWith('Failed to remove contact from group');
	});

	it('does nothing when removing a contact from a group it is not in', async () => {
		const store = await load([mk('c-1', 'Ann Lee', { categories: ['Work'] })]);
		await store.removeContactFromGroup('c-1', 'Family');
		await store.removeContactFromGroup('c-404', 'Work');
		expect(h.updateContact).not.toHaveBeenCalled();
	});

	it('moves a contact from one group to another', async () => {
		const store = await load([mk('c-1', 'Ann Lee', { categories: ['Work', 'Book club'] })]);

		await store.moveContactToGroup('c-1', 'Family', 'Work');

		expect(h.updateContact).toHaveBeenCalledWith('c-1', { categories: ['Book club', 'Family'] });
	});

	it('moving into a group the contact is already in only removes the source', async () => {
		const store = await load([mk('c-1', 'Ann Lee', { categories: ['Work', 'Family'] })]);

		await store.moveContactToGroup('c-1', 'Family', 'Work');

		expect(h.updateContact).toHaveBeenCalledWith('c-1', { categories: ['Family'] });
	});

	it('puts the contact back when a move fails', async () => {
		const store = await load([mk('c-1', 'Ann Lee', { categories: ['Work'] })]);
		h.updateContact.mockRejectedValue(new Error('offline'));

		await store.moveContactToGroup('c-1', 'Family', 'Work');
		await store.moveContactToGroup('c-404', 'Family', 'Work');

		expect(store.contacts[0].categories).toEqual(['Work']);
		expect(h.toastError).toHaveBeenCalledTimes(1);
	});
});

describe('favourites', () => {
	it('stars a contact straight away and saves it', async () => {
		const store = await load([mk('c-1', 'Ann Lee')]);

		const pending = store.toggleFavorite('c-1');
		expect(store.contacts[0].isFavorite).toBe(true);
		await pending;

		expect(h.updateContact).toHaveBeenCalledWith('c-1', { isFavorite: true });
	});

	it('takes the star back when saving fails', async () => {
		const store = await load([mk('c-1', 'Ann Lee', { isFavorite: true })]);
		h.updateContact.mockRejectedValue(new Error('offline'));

		await store.toggleFavorite('c-1');

		expect(store.contacts[0].isFavorite).toBe(true);
		expect(h.toastError).toHaveBeenCalledWith('Failed to update favorite');
	});

	it('cannot star a colleague, who has no card to save it on', async () => {
		const store = await load([], [{ userId: 'u-1', email: 'bob@faral.io', name: 'Bob Brown' }]);
		await store.toggleFavorite('dir:u-1');
		expect(h.updateContact).not.toHaveBeenCalled();
	});
});

describe('saving cards', () => {
	it('encrypts a new card before it leaves the browser, then selects it', async () => {
		const store = await load([]);
		h.createContact.mockResolvedValue({ id: 'c-new' });

		const id = await store.createContact({ firstName: 'Ann', notes: 'secret' });

		expect(h.encryptContactFields).toHaveBeenCalledWith({ firstName: 'Ann', notes: 'secret' });
		expect(h.createContact).toHaveBeenCalledWith({
			firstName: 'Ann',
			notes: 'secret',
			sealed: true
		});
		expect(id).toBe('c-new');
		expect(store.selectedContactId).toBe('c-new');
	});

	it('reports a failed create and returns no id', async () => {
		const store = await load([]);
		h.encryptContactFields.mockRejectedValue(new Error('Vault is locked'));

		await expect(store.createContact({ firstName: 'Ann' })).resolves.toBeNull();

		expect(h.createContact).not.toHaveBeenCalled();
		expect(h.toastError).toHaveBeenCalledWith('Vault is locked');
	});

	it('encrypts an update before sending it, then reloads', async () => {
		const store = await load([mk('c-1', 'Ann Lee')]);
		h.queryContacts.mockClear();

		await store.updateContact('c-1', { notes: 'secret' });

		expect(h.updateContact).toHaveBeenCalledWith('c-1', { notes: 'secret', sealed: true });
		expect(h.queryContacts).toHaveBeenCalledTimes(1);
	});

	it('reports a failed update', async () => {
		const store = await load([mk('c-1', 'Ann Lee')]);
		h.updateContact.mockRejectedValue(new Error('conflict'));

		await store.updateContact('c-1', { notes: 'x' });

		expect(h.toastError).toHaveBeenCalledWith('conflict');
	});
});

describe('deleting', () => {
	it('keeps the card when the delete fails', async () => {
		const store = await load([mk('c-1', 'Ann Lee')]);
		h.deleteContact.mockRejectedValue(new Error('offline'));

		await store.deleteContact('c-1');

		expect(store.contacts.map((c) => c.id)).toEqual(['c-1']);
		expect(h.toastError).toHaveBeenCalledWith('Failed to delete contact');
	});

	it('removes deleted cards and forgets a deleted selection, also after a refresh', async () => {
		const store = await load([mk('c-1', 'Ann Lee'), mk('c-2', 'Bob Brown'), mk('c-3', 'Cat Cole')]);
		store.selectContact('c-2');
		h.batchDeleteContacts.mockResolvedValue({ destroyed: ['c-1', 'c-2'], failed: null });

		await store.batchDelete(['c-1', 'c-2']);

		expect(h.batchDeleteContacts).toHaveBeenCalledWith(['c-1', 'c-2']);
		expect(store.contacts.map((c) => c.id)).toEqual(['c-3']);
		expect(store.selectedContactId).toBeNull();
		expect(localStorage.getItem(SELECTED_KEY)).toBeNull();
		expect(h.toastError).not.toHaveBeenCalled();
	});

	// Regression: the server deletes what it can and reports the rest, but every requested
	// card vanished from the list, only to come back on the next load.
	it('keeps the cards the server could not delete, and says so', async () => {
		const store = await load([mk('c-1', 'Ann Lee'), mk('c-2', 'Bob Brown')]);
		store.selectContact('c-2');
		h.batchDeleteContacts.mockResolvedValue({
			destroyed: ['c-1'],
			failed: { 'c-2': { type: 'notFound' } }
		});

		await store.batchDelete(['c-1', 'c-2']);

		expect(store.contacts.map((c) => c.id)).toEqual(['c-2']);
		expect(store.selectedContactId).toBe('c-2');
		expect(h.toastError).toHaveBeenCalledWith('Failed to delete 1 contact');
	});

	it('keeps every card when the request fails', async () => {
		const store = await load([mk('c-1', 'Ann Lee')]);
		h.batchDeleteContacts.mockRejectedValue(new Error('offline'));

		await store.batchDelete(['c-1']);

		expect(store.contacts.map((c) => c.id)).toEqual(['c-1']);
		expect(h.toastError).toHaveBeenCalledWith('Failed to delete contacts');
	});
});

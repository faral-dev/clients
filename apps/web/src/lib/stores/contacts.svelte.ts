import { browser } from '$app/env';
import * as contactsApi from '$lib/api/contacts.js';
import { encryptContactFields, decryptContactList } from '$lib/vault/contact-crypto.js';
import { toast } from './toast.svelte.js';
import type {
	AddressBook,
	Contact,
	CreateContactRequest,
	DirectoryEntry,
	UpdateContactRequest
} from '$lib/api/types.js';

const STORAGE_KEY_CONTACT = 'faral:contacts:selectedId';
const STORAGE_KEY_GROUP = 'faral:contacts:groupFilter';

function saveToStorage(key: string, value: string | null) {
	if (!browser) return;
	try {
		if (value == null) localStorage.removeItem(key);
		else localStorage.setItem(key, value);
	} catch {
		/* quota exceeded */
	}
}

function readFromStorage(key: string): string | null {
	if (!browser) return null;
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

const GROUP_COLORS = [
	'#5E5ADB',
	'#10b981',
	'#f59e0b',
	'#3b82f6',
	'#ef4444',
	'#8b5cf6',
	'#06b6d4',
	'#f97316',
	'#ec4899',
	'#14b8a6'
];

function hashGroupColor(name: string): string {
	let hash = 0;
	for (let i = 0; i < name.length; i++) {
		hash = ((hash << 5) - hash + name.charCodeAt(i)) | 0;
	}
	return GROUP_COLORS[Math.abs(hash) % GROUP_COLORS.length];
}

let addressBooks = $state<AddressBook[]>([]);
let allContacts = $state<Contact[]>([]);
let directory = $state<Contact[]>([]);
let selectedContactId = $state<string | null>(readFromStorage(STORAGE_KEY_CONTACT));
let selectedGroupFilter = $state<string>(readFromStorage(STORAGE_KEY_GROUP) || 'all');
let searchQuery = $state('');
let loading = $state(false);
const CUSTOM_GROUPS_KEY = 'faral:contacts:customGroups';

function loadCustomGroups(): string[] {
	try {
		const stored = localStorage.getItem(CUSTOM_GROUPS_KEY);
		return stored ? JSON.parse(stored) : [];
	} catch {
		return [];
	}
}

function saveCustomGroups(groups: string[]) {
	localStorage.setItem(CUSTOM_GROUPS_KEY, JSON.stringify(groups));
}

let customGroups = $state<string[]>(loadCustomGroups());

function matchesSearch(c: Contact, q: string): boolean {
	const lower = q.toLowerCase();
	if (
		c.displayName.toLowerCase().includes(lower) ||
		c.email.toLowerCase().includes(lower) ||
		c.company.toLowerCase().includes(lower) ||
		c.phone.toLowerCase().includes(lower)
	)
		return true;
	// Search address localities
	if (c.addresses) {
		for (const addr of Object.values(c.addresses)) {
			if (addr.full?.toLowerCase().includes(lower)) return true;
			for (const comp of addr.components ?? []) {
				if (comp.value?.toLowerCase().includes(lower)) return true;
			}
		}
	}
	// Search online services
	if (c.onlineServices) {
		for (const svc of Object.values(c.onlineServices)) {
			if (svc.user?.toLowerCase().includes(lower)) return true;
			if (svc.service?.toLowerCase().includes(lower)) return true;
		}
	}
	return false;
}

/**
 * Everyone in the tenant is a contact of everyone else in it.
 *
 * Colleagues are not copied into the address book — they are served live and shown alongside
 * the user's own cards, so a name change or a departure is reflected everywhere at once and
 * there is nothing to clean up. The flip side is that they are read-only: there is no card to
 * edit, favourite or file into a group, and the UI says so rather than failing on save.
 *
 * A colleague the user has also saved a card for is hidden here, because that card is theirs:
 * it may carry a phone number or a note the directory cannot know about.
 */
const DIRECTORY_ID_PREFIX = 'dir:';

export function isDirectoryContactId(id: string | null | undefined): boolean {
	return !!id && id.startsWith(DIRECTORY_ID_PREFIX);
}

function directoryEntryToContact(entry: DirectoryEntry): Contact {
	const name = entry.name?.trim() || entry.email;
	const [firstName, ...rest] = name.split(/\s+/);
	return {
		id: DIRECTORY_ID_PREFIX + entry.userId,
		firstName: rest.length ? firstName : '',
		lastName: rest.join(' '),
		displayName: name,
		email: entry.email,
		phone: '',
		company: '',
		jobTitle: '',
		notes: '',
		categories: [],
		isFavorite: false
	};
}

export const contacts = {
	// Getters
	get addressBooks() {
		return addressBooks;
	},
	get contacts() {
		return allContacts;
	},
	get selectedContactId() {
		return selectedContactId;
	},
	get selectedGroupFilter() {
		return selectedGroupFilter;
	},
	get searchQuery() {
		return searchQuery;
	},
	get loading() {
		return loading;
	},

	/** The user's colleagues, minus anyone they have saved a card for themselves. */
	get directory(): Contact[] {
		const own = new Set(allContacts.map((c) => c.email.toLowerCase()).filter(Boolean));
		return directory.filter((c) => !own.has(c.email.toLowerCase()));
	},

	get directoryCount(): number {
		return this.directory.length;
	},

	/**
	 * Everyone the user can pick: their own cards plus their colleagues, newest name wins.
	 *
	 * `contacts` stays the user's own cards alone — callers use its emptiness to decide
	 * whether to load — so a picker that should offer colleagues asks for this instead.
	 */
	get pickable(): Contact[] {
		return [...allContacts, ...this.directory].sort((a, b) =>
			a.displayName.localeCompare(b.displayName)
		);
	},

	/** True for a colleague served by the directory: no card of their own, so read-only. */
	isDirectoryContact(id: string | null | undefined): boolean {
		return isDirectoryContactId(id);
	},

	get selectedContact(): Contact | null {
		if (!selectedContactId) return null;
		if (isDirectoryContactId(selectedContactId)) {
			return this.directory.find((c) => c.id === selectedContactId) ?? null;
		}
		return allContacts.find((c) => c.id === selectedContactId) ?? null;
	},

	get filteredContacts(): Contact[] {
		// Colleagues only.
		if (selectedGroupFilter === 'directory') {
			const result = this.directory;
			return searchQuery.trim()
				? result.filter((c) => matchesSearch(c, searchQuery.trim()))
				: result;
		}

		// Favourites and groups are properties of a card, which a colleague does not have, so
		// those filters never include the directory.
		let result =
			selectedGroupFilter === 'all'
				? [...allContacts, ...this.directory].sort((a, b) =>
						a.displayName.localeCompare(b.displayName)
					)
				: allContacts;

		if (selectedGroupFilter === 'favorites') {
			result = result.filter((c) => c.isFavorite);
		} else if (selectedGroupFilter !== 'all') {
			result = result.filter((c) => c.categories?.includes(selectedGroupFilter));
		}

		if (searchQuery.trim()) {
			result = result.filter((c) => matchesSearch(c, searchQuery.trim()));
		}

		return result;
	},

	get groups(): { name: string; count: number; color: string }[] {
		const counts = new Map<string, number>();
		for (const c of allContacts) {
			for (const cat of c.categories ?? []) {
				if (cat === 'Favorites') continue;
				counts.set(cat, (counts.get(cat) || 0) + 1);
			}
		}
		// Include custom groups that have no contacts yet
		for (const name of customGroups) {
			if (!counts.has(name)) {
				counts.set(name, 0);
			}
		}
		const groups: { name: string; count: number; color: string }[] = [];
		for (const [name, count] of counts) {
			groups.push({ name, count, color: hashGroupColor(name) });
		}
		groups.sort((a, b) => a.name.localeCompare(b.name));
		return groups;
	},

	get favoriteCount(): number {
		return allContacts.filter((c) => c.isFavorite).length;
	},

	get totalCount(): number {
		return allContacts.length + this.directoryCount;
	},

	// Setters
	selectContact(id: string | null) {
		selectedContactId = id;
		saveToStorage(STORAGE_KEY_CONTACT, id);
	},

	setGroupFilter(group: string) {
		selectedGroupFilter = group;
		saveToStorage(STORAGE_KEY_GROUP, group);
	},

	setSearchQuery(q: string) {
		searchQuery = q;
	},

	groupColor: hashGroupColor,

	addGroup(name: string) {
		if (!customGroups.includes(name)) {
			customGroups = [...customGroups, name];
			saveCustomGroups(customGroups);
		}
	},

	removeGroup(name: string) {
		customGroups = customGroups.filter((g) => g !== name);
		saveCustomGroups(customGroups);
	},

	// Check if an email is known
	isKnownContact(email: string): boolean {
		const lower = email.toLowerCase();
		return allContacts.some((c) => {
			if (c.email.toLowerCase() === lower) return true;
			if (c.emails) {
				return Object.values(c.emails).some((e) => e.address.toLowerCase() === lower);
			}
			return false;
		});
	},

	// Data loading
	async loadAddressBooks() {
		try {
			addressBooks = await contactsApi.getAddressBooks();
		} catch (err) {
			console.error('Failed to load addressbooks:', err);
		}
	},

	async loadDirectory() {
		try {
			const entries = await contactsApi.getDirectory();
			directory = entries
				.map(directoryEntryToContact)
				.sort((a, b) => a.displayName.localeCompare(b.displayName));
		} catch (err) {
			// A directory that will not load must not cost the user their own contacts.
			console.warn('Failed to load the organization directory:', err);
			directory = [];
		}
	},

	async loadContacts() {
		loading = true;
		try {
			const result = await contactsApi.queryContacts(undefined, undefined, 0, 1000);
			// Decrypt encrypted contact fields
			const decrypted = await decryptContactList(result.contacts);
			allContacts = decrypted.sort((a, b) => a.displayName.localeCompare(b.displayName));
		} catch (err) {
			console.error('Failed to load contacts:', err);
		} finally {
			loading = false;
		}
	},

	async createContact(req: CreateContactRequest): Promise<string | null> {
		try {
			// Encrypt sensitive fields before sending
			const { cleaned } = await encryptContactFields(req);
			const result = await contactsApi.createContact(cleaned);
			await this.loadContacts();
			selectedContactId = result.id;
			saveToStorage(STORAGE_KEY_CONTACT, result.id);
			return result.id;
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Failed to create contact';
			console.error('[contacts] create failed:', err);
			toast.error(msg);
			return null;
		}
	},

	async updateContact(id: string, req: UpdateContactRequest) {
		try {
			const { cleaned } = await encryptContactFields(req);
			await contactsApi.updateContact(id, cleaned);
			await this.loadContacts();
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Failed to update contact';
			console.error('[contacts] update failed:', err);
			toast.error(msg);
		}
	},

	async deleteContact(id: string) {
		try {
			await contactsApi.deleteContact(id);
			if (selectedContactId === id) {
				selectedContactId = null;
				saveToStorage(STORAGE_KEY_CONTACT, null);
			}
			allContacts = allContacts.filter((c) => c.id !== id);
		} catch (err) {
			toast.error('Failed to delete contact');
		}
	},

	async toggleFavorite(id: string) {
		const contact = allContacts.find((c) => c.id === id);
		if (!contact) return;
		const newFav = !contact.isFavorite;

		// Optimistic update
		allContacts = allContacts.map((c) => (c.id === id ? { ...c, isFavorite: newFav } : c));

		try {
			await contactsApi.updateContact(id, { isFavorite: newFav });
		} catch {
			// Revert
			allContacts = allContacts.map((c) => (c.id === id ? { ...c, isFavorite: !newFav } : c));
			toast.error('Failed to update favorite');
		}
	},

	async addContactToGroup(contactId: string, groupName: string) {
		const contact = allContacts.find((c) => c.id === contactId);
		if (!contact) return;

		const current = contact.categories ?? [];
		if (current.includes(groupName)) return;

		const updated = [...current, groupName];

		// Optimistic update
		allContacts = allContacts.map((c) => (c.id === contactId ? { ...c, categories: updated } : c));

		try {
			await contactsApi.updateContact(contactId, { categories: updated });
		} catch {
			// Revert
			allContacts = allContacts.map((c) =>
				c.id === contactId ? { ...c, categories: current } : c
			);
			toast.error('Failed to add contact to group');
		}
	},

	async removeContactFromGroup(contactId: string, groupName: string) {
		const contact = allContacts.find((c) => c.id === contactId);
		if (!contact) return;

		const current = contact.categories ?? [];
		if (!current.includes(groupName)) return;

		const updated = current.filter((c) => c !== groupName);

		// Optimistic update
		allContacts = allContacts.map((c) => (c.id === contactId ? { ...c, categories: updated } : c));

		try {
			await contactsApi.updateContact(contactId, { categories: updated });
		} catch {
			// Revert
			allContacts = allContacts.map((c) =>
				c.id === contactId ? { ...c, categories: current } : c
			);
			toast.error('Failed to remove contact from group');
		}
	},

	async moveContactToGroup(contactId: string, targetGroup: string, sourceGroup: string) {
		const contact = allContacts.find((c) => c.id === contactId);
		if (!contact) return;

		const current = contact.categories ?? [];
		// Remove source, add target (if not already present)
		let updated = current.filter((c) => c !== sourceGroup);
		if (!updated.includes(targetGroup)) {
			updated = [...updated, targetGroup];
		}

		// Optimistic update
		allContacts = allContacts.map((c) => (c.id === contactId ? { ...c, categories: updated } : c));

		try {
			await contactsApi.updateContact(contactId, { categories: updated });
		} catch {
			// Revert
			allContacts = allContacts.map((c) =>
				c.id === contactId ? { ...c, categories: current } : c
			);
			toast.error('Failed to move contact');
		}
	},

	/**
	 * Drop a remembered selection that no longer exists. A colleague from the directory counts
	 * as existing, so a refresh with one open keeps it open; call this after both the contacts
	 * and the directory have loaded.
	 */
	restoreSelection() {
		if (selectedContactId && !this.selectedContact) {
			selectedContactId = null;
			saveToStorage(STORAGE_KEY_CONTACT, null);
		}
	},

	async batchDelete(ids: string[]) {
		try {
			const result = await contactsApi.batchDeleteContacts(ids);
			// The server deletes what it can and names the rest. Those cards still exist, so
			// they stay on screen rather than reappearing on the next load.
			const failed = new Set(Object.keys(result?.failed ?? {}));
			const deleted = new Set(ids.filter((id) => !failed.has(id)));
			if (selectedContactId && deleted.has(selectedContactId)) {
				selectedContactId = null;
				saveToStorage(STORAGE_KEY_CONTACT, null);
			}
			allContacts = allContacts.filter((c) => !deleted.has(c.id));
			if (failed.size > 0) {
				toast.error(
					failed.size === 1
						? 'Failed to delete 1 contact'
						: `Failed to delete ${failed.size} contacts`
				);
			}
		} catch (err) {
			toast.error('Failed to delete contacts');
		}
	}
};

import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mock $app/env
vi.mock('$app/env', () => ({ browser: true }));

// --- window stub ---
// With browser=true, config.ts reads window.__CONFIG__ at import time (pulled in
// transitively via the api client chain). The node test env has no window.
Object.defineProperty(globalThis, 'window', {
	writable: true,
	value: { __CONFIG__: {}, addEventListener() {}, removeEventListener() {}, location: { href: '' } }
});

// --- localStorage mock ---
const store = new Map<string, string>();
const localStorageMock = {
	getItem: vi.fn((key: string) => store.get(key) ?? null),
	setItem: vi.fn((key: string, val: string) => store.set(key, val)),
	removeItem: vi.fn((key: string) => store.delete(key)),
	clear: vi.fn(() => store.clear())
};
Object.defineProperty(globalThis, 'localStorage', { value: localStorageMock, writable: true });

// --- Calendar date validation ---

describe('calendar date validation', () => {
	beforeEach(() => {
		store.clear();
		vi.resetModules();
	});

	// Mock calendar API to prevent real calls
	vi.mock('$lib/api/calendar.js', () => ({
		getCalendars: vi.fn(async () => []),
		queryCalendarEvents: vi.fn(async () => ({ events: [] })),
		createCalendarEvent: vi.fn(async () => ({})),
		updateCalendarEvent: vi.fn(async () => ({})),
		deleteCalendarEvent: vi.fn(async () => ({})),
		parseCalendarICS: vi.fn(async () => ({ events: [] }))
	}));

	it('uses stored date when valid YYYY-MM-DD', async () => {
		store.set('faral:calendar:date', '2025-06-15');
		const { calendar } = await import('./calendar.svelte.js');
		expect(calendar.selectedDate).toBe('2025-06-15');
	});

	it('falls back to today on malformed stored date', async () => {
		store.set('faral:calendar:date', 'not-a-date');
		const { calendar } = await import('./calendar.svelte.js');
		const today = new Date().toISOString().slice(0, 10);
		expect(calendar.selectedDate).toBe(today);
	});

	it('falls back to today on partial date', async () => {
		store.set('faral:calendar:date', '2025-13');
		const { calendar } = await import('./calendar.svelte.js');
		const today = new Date().toISOString().slice(0, 10);
		expect(calendar.selectedDate).toBe(today);
	});

	it('falls back to today on impossible calendar date like Feb 30', async () => {
		store.set('faral:calendar:date', '2025-02-30');
		const { calendar } = await import('./calendar.svelte.js');
		const today = new Date().toISOString().slice(0, 10);
		expect(calendar.selectedDate).toBe(today);
	});

	it('falls back to today on month 13', async () => {
		store.set('faral:calendar:date', '2025-13-01');
		const { calendar } = await import('./calendar.svelte.js');
		const today = new Date().toISOString().slice(0, 10);
		expect(calendar.selectedDate).toBe(today);
	});

	it('falls back to today when storage is empty', async () => {
		const { calendar } = await import('./calendar.svelte.js');
		const today = new Date().toISOString().slice(0, 10);
		expect(calendar.selectedDate).toBe(today);
	});

	it('saves date to storage on setSelectedDate', async () => {
		const { calendar } = await import('./calendar.svelte.js');
		calendar.setSelectedDate('2025-03-20');
		expect(store.get('faral:calendar:date')).toBe('2025-03-20');
	});

	it('saves and restores view mode', async () => {
		const { calendar } = await import('./calendar.svelte.js');
		calendar.saveViewMode('week');
		expect(calendar.getSavedViewMode()).toBe('week');
	});
});

// --- Contact persistence ---

describe('contacts persistence', () => {
	beforeEach(() => {
		store.clear();
		vi.resetModules();
	});

	vi.mock('$lib/api/contacts.js', () => ({
		getAddressBooks: vi.fn(async () => []),
		queryContacts: vi.fn(async () => ({ contacts: [] })),
		createContact: vi.fn(async () => ({ id: 'new-contact-1' })),
		updateContact: vi.fn(async () => ({})),
		deleteContact: vi.fn(async () => ({})),
		batchDeleteContacts: vi.fn(async () => ({}))
	}));
	vi.mock('./toast.svelte.js', () => ({
		toast: { error: vi.fn(), success: vi.fn() }
	}));
	// Bypass E2EE encryption so createContact reaches its persistence logic
	// (encryptContactFields throws on a locked vault otherwise).
	vi.mock('$lib/vault/contact-crypto.js', () => ({
		encryptContactFields: vi.fn(async (req: unknown) => ({ cleaned: req })),
		decryptContactList: vi.fn(async (list: unknown) => list),
		decryptContactFields: vi.fn(async (c: unknown) => c)
	}));

	it('selectContact persists to storage', async () => {
		const { contacts } = await import('./contacts.svelte.js');
		contacts.selectContact('abc-123');
		expect(store.get('faral:contacts:selectedId')).toBe('abc-123');
	});

	it('selectContact(null) clears storage', async () => {
		store.set('faral:contacts:selectedId', 'abc-123');
		const { contacts } = await import('./contacts.svelte.js');
		contacts.selectContact(null);
		expect(store.has('faral:contacts:selectedId')).toBe(false);
	});

	it('setGroupFilter persists to storage', async () => {
		const { contacts } = await import('./contacts.svelte.js');
		contacts.setGroupFilter('Work');
		expect(store.get('faral:contacts:groupFilter')).toBe('Work');
	});

	it('initializes groupFilter from storage', async () => {
		store.set('faral:contacts:groupFilter', 'Family');
		const { contacts } = await import('./contacts.svelte.js');
		expect(contacts.selectedGroupFilter).toBe('Family');
	});

	it('initializes groupFilter to all when storage empty', async () => {
		const { contacts } = await import('./contacts.svelte.js');
		expect(contacts.selectedGroupFilter).toBe('all');
	});

	it('createContact persists new selection to storage', async () => {
		const { contacts } = await import('./contacts.svelte.js');
		await contacts.createContact({ displayName: 'Test' } as any);
		expect(store.get('faral:contacts:selectedId')).toBe('new-contact-1');
	});

	it('deleteContact clears selection from storage when deleting selected', async () => {
		store.set('faral:contacts:selectedId', 'del-1');
		const { contacts } = await import('./contacts.svelte.js');
		contacts.selectContact('del-1');
		await contacts.deleteContact('del-1');
		expect(store.has('faral:contacts:selectedId')).toBe(false);
	});

	it('restoreSelection clears stale contact ID', async () => {
		store.set('faral:contacts:selectedId', 'nonexistent');
		const { contacts } = await import('./contacts.svelte.js');
		contacts.restoreSelection();
		expect(contacts.selectedContactId).toBeNull();
		expect(store.has('faral:contacts:selectedId')).toBe(false);
	});
});

// --- Chat persistence ---

const { getThreadRepliesMock } = vi.hoisted(() => {
	const getThreadRepliesMock = vi.fn(async () => ({
		parent: { id: 'thread-1', content: 'parent msg' },
		replies: [{ id: 'reply-1', content: 'reply' }]
	}));
	return { getThreadRepliesMock };
});

vi.mock('$lib/api/chat.js', () => ({
	listChannels: vi.fn(async () => []),
	listDMs: vi.fn(async () => []),
	getPendingInvites: vi.fn(async () => []),
	getUnreadCounts: vi.fn(async () => ({})),
	getChannelMessages: vi.fn(async () => []),
	getDMMessages: vi.fn(async () => []),
	getThreadReplies: getThreadRepliesMock,
	getUserThreads: vi.fn(async () => []),
	sendChannelMessage: vi.fn(async () => ({})),
	sendDMMessage: vi.fn(async () => ({})),
	getMessageReactions: vi.fn(async () => []),
	markChannelRead: vi.fn(async () => ({})),
	markDMRead: vi.fn(async () => ({}))
}));
vi.mock('./call.svelte.js', () => ({
	callStore: { checkActiveCall: vi.fn() }
}));

describe('chat persistence', () => {
	beforeEach(() => {
		store.clear();
		vi.resetModules();
		getThreadRepliesMock.mockClear();
	});

	it('openThread persists thread ID to storage', async () => {
		const { chat } = await import('./chat.svelte.js');
		await chat.openThread({ id: 'thread-42' } as any);
		expect(store.get('faral:chat:threadParentId')).toBe('thread-42');
	});

	it('closeThread clears thread ID from storage', async () => {
		store.set('faral:chat:threadParentId', 'thread-42');
		const { chat } = await import('./chat.svelte.js');
		chat.closeThread();
		expect(store.has('faral:chat:threadParentId')).toBe(false);
	});

	it('restoreSelection does not restore thread when channel/DM restore failed', async () => {
		store.set('faral:chat:selectedId', 'nonexistent');
		store.set('faral:chat:selectedType', 'channel');
		store.set('faral:chat:threadParentId', 'thread-99');
		const { chat } = await import('./chat.svelte.js');
		await chat.restoreSelection();
		// Thread should NOT be restored because channel didn't match
		expect(chat.threadParentId).toBeNull();
		expect(getThreadRepliesMock).not.toHaveBeenCalled();
	});

	it('selectChannel persists to storage', async () => {
		const { chat } = await import('./chat.svelte.js');
		await chat.selectChannel('ch-1');
		expect(store.get('faral:chat:selectedId')).toBe('ch-1');
		expect(store.get('faral:chat:selectedType')).toBe('channel');
	});

	it('selectDM persists to storage', async () => {
		const { chat } = await import('./chat.svelte.js');
		await chat.selectDM('dm-1');
		expect(store.get('faral:chat:selectedId')).toBe('dm-1');
		expect(store.get('faral:chat:selectedType')).toBe('dm');
	});
});

import { describe, it, expect, beforeEach } from 'vitest';
import 'fake-indexeddb/auto';
// fake-indexeddb's /auto module wires the global indexedDB / IDBKeyRange
// before any module under test reads them. Importing it for side-effects.

import {
	_resetForTests,
	clearAll,
	deleteConversation,
	getActiveConversationId,
	getConversation,
	listAllConversations,
	listIndex,
	putConversation,
	setActiveConversationId,
	setIndex,
	setLocalOwner,
	type ConversationBlob,
	type IndexEntry
} from './store-local.js';

function makeBlob(id: string, updatedAt = '2026-04-29T10:00:00Z'): ConversationBlob {
	return {
		id,
		blob: new TextEncoder().encode(`payload-${id}`).buffer as ArrayBuffer,
		createdAt: '2026-04-29T09:00:00Z',
		updatedAt
	};
}

beforeEach(async () => {
	_resetForTests();
	// First call after reset re-opens the DB; clearAll then wipes both
	// stores so each test sees an empty starting state. Avoids the
	// async-deleteDatabase race we'd hit reaching for fake-indexeddb's
	// `databases()`.
	await clearAll();
});

describe('store-local conversations', () => {
	it('round-trips a conversation blob', async () => {
		const rec = makeBlob('c-1');
		await putConversation(rec);
		const got = await getConversation('c-1');
		expect(got).not.toBeNull();
		expect(got!.id).toBe('c-1');
		expect(new Uint8Array(got!.blob)).toEqual(new Uint8Array(rec.blob));
		expect(got!.updatedAt).toBe(rec.updatedAt);
	});

	it('returns null for missing conversation', async () => {
		expect(await getConversation('nope')).toBeNull();
	});

	it('overwrites on second put with same id', async () => {
		await putConversation(makeBlob('c-1', '2026-04-29T10:00:00Z'));
		await putConversation(makeBlob('c-1', '2026-04-29T11:00:00Z'));
		const got = await getConversation('c-1');
		expect(got?.updatedAt).toBe('2026-04-29T11:00:00Z');
		const all = await listAllConversations();
		expect(all).toHaveLength(1);
	});

	it('lists all conversations', async () => {
		await putConversation(makeBlob('a'));
		await putConversation(makeBlob('b'));
		await putConversation(makeBlob('c'));
		const all = await listAllConversations();
		const ids = all.map((r) => r.id).sort();
		expect(ids).toEqual(['a', 'b', 'c']);
	});

	it('deletes a conversation', async () => {
		await putConversation(makeBlob('c-1'));
		await deleteConversation('c-1');
		expect(await getConversation('c-1')).toBeNull();
	});

	it('clearAll wipes both stores', async () => {
		await putConversation(makeBlob('c-1'));
		await setActiveConversationId('c-1');
		await setIndex([{ id: 'c-1', createdAt: 'x', updatedAt: 'x' }]);

		await clearAll();

		expect(await listAllConversations()).toEqual([]);
		expect(await getActiveConversationId()).toBeNull();
		expect(await listIndex()).toEqual([]);
	});
});

describe('store-local meta', () => {
	it('round-trips activeConversationId', async () => {
		expect(await getActiveConversationId()).toBeNull();
		await setActiveConversationId('c-7');
		expect(await getActiveConversationId()).toBe('c-7');
		await setActiveConversationId(null);
		expect(await getActiveConversationId()).toBeNull();
	});

	it('round-trips the index', async () => {
		const entries: IndexEntry[] = [
			{ id: 'a', createdAt: '2026-04-01', updatedAt: '2026-04-29T10:00:00Z' },
			{ id: 'b', createdAt: '2026-04-15', updatedAt: '2026-04-29T11:00:00Z' }
		];
		await setIndex(entries);
		expect(await listIndex()).toEqual(entries);
	});

	it('overwrites the index on subsequent setIndex', async () => {
		await setIndex([{ id: 'a', createdAt: 'x', updatedAt: 'x' }]);
		await setIndex([{ id: 'b', createdAt: 'y', updatedAt: 'y' }]);
		const idx = await listIndex();
		expect(idx).toHaveLength(1);
		expect(idx[0].id).toBe('b');
	});
});

describe('one database per account', () => {
	it('keeps the conversations of two accounts in one browser apart', async () => {
		let who = 'alice@example.test';
		setLocalOwner(() => who);
		await putConversation(makeBlob('a-1'));
		expect((await listAllConversations()).map((c) => c.id)).toEqual(['a-1']);

		who = 'Bob@example.test';
		expect(await listAllConversations(), 'bob sees nothing of alice').toEqual([]);
		expect(await getConversation('a-1')).toBeNull();
		await putConversation(makeBlob('b-1'));

		// Wiping bob's cache (his sign-out) leaves alice's.
		await clearAll();
		expect(await listAllConversations()).toEqual([]);
		who = 'alice@example.test';
		expect((await listAllConversations()).map((c) => c.id)).toEqual(['a-1']);
		await clearAll();
	});

	it('removes the database that earlier versions shared between accounts', async () => {
		await putConversation(makeBlob('shared-1')); // no owner yet: the old shared database
		_resetForTests();
		await new Promise((r) => setTimeout(r, 0)); // the old connection closes
		setLocalOwner(() => 'alice@example.test');
		expect(await listAllConversations()).toEqual([]);
		_resetForTests();
		await new Promise((r) => setTimeout(r, 0));
		expect(await listAllConversations(), 'the shared database is gone').toEqual([]);
	});
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

// Every chat message is encrypted in the browser. A message that the server holds in readable
// form did not come through that path, so the store marks it `unencrypted` wherever it reads
// one. A `system` notice is the only readable message the server writes on purpose.

vi.mock('$app/env', () => ({ browser: true }));

const h = vi.hoisted(() => ({
	listChannels: vi.fn(async () => [] as unknown[]),
	listDMs: vi.fn(async () => [] as unknown[]),
	getChannelMessages: vi.fn(async (_id: string, _before?: string) => [] as unknown[]),
	getDMMessages: vi.fn(async (_id: string, _before?: string) => [] as unknown[]),
	getThreadReplies: vi.fn(async (_id: string) => ({ parent: null, replies: [] }) as unknown),
	listUserThreads: vi.fn(async () => [] as unknown),
	decryptChatMessage: vi.fn(async (_conv: string, _blob: string) => '')
}));

vi.mock('$lib/api/chat.js', () => ({
	listChannels: h.listChannels,
	listDMs: h.listDMs,
	getChannelMessages: h.getChannelMessages,
	getDMMessages: h.getDMMessages,
	getThreadReplies: h.getThreadReplies,
	listUserThreads: h.listUserThreads,
	getChannelMembers: vi.fn(async () => []),
	getReactions: vi.fn(async () => []),
	markChannelRead: vi.fn(async () => ({})),
	markDMRead: vi.fn(async () => ({}))
}));
vi.mock('$lib/crypto/chat-crypto.js', () => ({
	decryptChatMessage: h.decryptChatMessage,
	ensureKeyDistributed: vi.fn(async () => {})
}));
vi.mock('./call.svelte.js', () => ({
	callStore: { checkActiveCall: vi.fn(), handleWsDelta: vi.fn() }
}));
vi.mock('./toast.svelte.js', () => ({
	toast: { show: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() }
}));
vi.mock('./auth.svelte.js', () => ({ auth: { user: { email: 'alice@faral.io' } } }));

const storage = new Map<string, string>();
vi.stubGlobal('localStorage', {
	getItem: (k: string) => storage.get(k) ?? null,
	setItem: (k: string, v: string) => void storage.set(k, v),
	removeItem: (k: string) => void storage.delete(k)
});

async function settle() {
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

async function freshChat() {
	await settle();
	vi.resetModules();
	for (const fn of Object.values(h)) fn.mockReset();
	h.listChannels.mockResolvedValue([{ id: 'chan-1', name: 'general', display_name: 'General' }]);
	h.listDMs.mockResolvedValue([{ id: 'dm-1', other_email: 'bob@faral.io', other_name: 'Bob' }]);
	h.getChannelMessages.mockResolvedValue([]);
	h.getDMMessages.mockResolvedValue([]);
	h.getThreadReplies.mockResolvedValue({ parent: null, replies: [] });
	h.listUserThreads.mockResolvedValue([]);
	h.decryptChatMessage.mockImplementation(async (_c: string, blob: string) => {
		if (!blob.startsWith('ENC(')) throw new Error('not ciphertext');
		return blob.slice(4, -1);
	});
	const { chat } = await import('./chat.svelte.js');
	await chat.loadChannels();
	await chat.loadDMs();
	return chat;
}

/** A live "message created" event, as the WebSocket delivers it. */
function created(over: Record<string, unknown>) {
	return {
		type: 'chat.delta',
		eventId: 'e',
		eventType: 'chat.message.created',
		occurredAt: '2026-11-25T10:00:00Z',
		userId: 'u2',
		senderName: 'Bob',
		senderEmail: 'bob@faral.io',
		createdAt: '2026-11-25T10:00:00Z',
		...over
	} as never;
}

beforeEach(() => {
	storage.clear();
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('chat: a message the server can read is marked', () => {
	it('marks a readable message, and leaves an encrypted one and a system notice unmarked', async () => {
		const chat = await freshChat();
		// The server lists the newest message first.
		h.getChannelMessages.mockResolvedValue([
			{ id: 'm4', channel_id: 'chan-1', type: 'text', content: 'no version' },
			{ id: 'm3', channel_id: 'chan-1', type: 'system', content: 'Call started' },
			{ id: 'm2', channel_id: 'chan-1', type: 'text', content: 'readable', protocol_version: 0 },
			{
				id: 'm1',
				channel_id: 'chan-1',
				type: 'text',
				encrypted_content: 'ENC(secret)',
				protocol_version: 1
			}
		]);

		await chat.selectChannel('chan-1');
		await settle();

		expect(chat.messages.map((m) => [m.id, m.content, m.unencrypted ?? false])).toEqual([
			['m1', 'secret', false],
			['m2', 'readable', true],
			['m3', 'Call started', false],
			['m4', 'no version', true]
		]);
	});

	it('marks a message that has ciphertext but says protocol version 0', async () => {
		const chat = await freshChat();
		h.getDMMessages.mockResolvedValue([
			{
				id: 'm1',
				dm_id: 'dm-1',
				type: 'text',
				content: 'readable',
				encrypted_content: 'ENC(ignored)',
				protocol_version: 0
			}
		]);

		await chat.selectDM('dm-1');
		await settle();

		expect(chat.messages[0].content).toBe('readable');
		expect(chat.messages[0].unencrypted).toBe(true);
		expect(h.decryptChatMessage).not.toHaveBeenCalled();
	});

	it('does not mark a message it could not decrypt: that one is ciphertext', async () => {
		const chat = await freshChat();
		h.getChannelMessages.mockResolvedValue([
			{
				id: 'm1',
				channel_id: 'chan-1',
				type: 'text',
				encrypted_content: 'garbage',
				protocol_version: 1
			}
		]);

		await chat.selectChannel('chan-1');
		await settle();

		expect(chat.messages[0].content).toContain('Unable to decrypt');
		expect(chat.messages[0].unencrypted).toBeUndefined();
	});

	it('marks a readable message with no conversation to decrypt for', async () => {
		const chat = await freshChat();

		await chat.setCallChatThread('t', [
			{ id: 'r1', type: 'text', encrypted_content: 'ENC(x)', protocol_version: 1, content: '' },
			{ id: 'r2', channel_id: 'chan-1', type: 'text', content: 'readable reply' },
			{ id: 'r3', channel_id: 'chan-1', type: 'system', content: 'Call ended' }
		] as never);

		expect(chat.callChatReplies.map((m) => m.unencrypted ?? false)).toEqual([true, true, false]);
	});

	it('marks the readable parent and replies of a thread', async () => {
		const chat = await freshChat();
		h.getThreadReplies.mockResolvedValue({
			parent: { id: 'p', channel_id: 'chan-1', type: 'text', content: 'readable parent' },
			replies: [
				{
					id: 'r1',
					channel_id: 'chan-1',
					type: 'text',
					encrypted_content: 'ENC(hi)',
					protocol_version: 1
				},
				{ id: 'r2', channel_id: 'chan-1', type: 'text', content: 'readable', protocol_version: 0 }
			]
		});

		await chat.openThread({ id: 'p' } as never);

		expect(chat.threadParent?.unencrypted).toBe(true);
		expect(chat.threadReplies.map((m) => [m.content, m.unencrypted ?? false])).toEqual([
			['hi', false],
			['readable', true]
		]);
	});
});

describe('chat: a live message is read the same way', () => {
	it('marks a readable message that arrives live', async () => {
		const chat = await freshChat();
		await chat.selectChannel('chan-1');
		await settle();

		await chat.handleWsDelta(
			created({ messageId: 'live-1', channelId: 'chan-1', content: 'injected by the server' })
		);

		expect(chat.messages).toHaveLength(1);
		expect(chat.messages[0].content).toBe('injected by the server');
		expect(chat.messages[0].unencrypted).toBe(true);
	});

	it('decrypts an encrypted live message and does not mark it', async () => {
		const chat = await freshChat();
		await chat.selectDM('dm-1');
		await settle();

		await chat.handleWsDelta(
			created({
				messageId: 'live-2',
				dmId: 'dm-1',
				encryptedContent: 'ENC(hello)',
				protocolVersion: 1
			})
		);

		expect(chat.messages[0].content).toBe('hello');
		expect(chat.messages[0].unencrypted).toBeUndefined();
	});

	it('does not mark a live system notice', async () => {
		const chat = await freshChat();
		await chat.selectChannel('chan-1');
		await settle();

		await chat.handleWsDelta(
			created({
				messageId: 'live-3',
				channelId: 'chan-1',
				content: 'Call started',
				messageType: 'system'
			})
		);

		expect(chat.messages[0].type).toBe('system');
		expect(chat.messages[0].unencrypted).toBeUndefined();
	});

	it('marks a readable live thread reply in the thread panel and beside a call', async () => {
		const chat = await freshChat();
		h.getChannelMessages.mockResolvedValue([
			{ id: 'p', channel_id: 'chan-1', type: 'text', content: 'readable parent' }
		]);
		await chat.selectChannel('chan-1');
		await settle();
		await chat.openThread({ id: 'p' } as never);
		await chat.setCallChatThread('p');

		await chat.handleWsDelta(
			created({
				messageId: 'live-4',
				channelId: 'chan-1',
				threadId: 'p',
				threadOnly: true,
				replyCount: 1,
				content: 'readable reply'
			})
		);

		expect(chat.threadReplies.map((m) => m.unencrypted)).toEqual([true]);
		expect(chat.callChatReplies.map((m) => m.unencrypted)).toEqual([true]);
		// The new entry in the sidebar thread list takes the mark of its parent.
		expect(chat.userThreads).toHaveLength(1);
		expect(chat.userThreads[0].content).toBe('readable parent');
		expect(chat.userThreads[0].unencrypted).toBe(true);
	});

	it('shows no text for a thread reply in a conversation that is not open', async () => {
		const chat = await freshChat();
		await chat.selectChannel('chan-1');
		await settle();

		await chat.handleWsDelta(
			created({
				messageId: 'live-5',
				dmId: 'dm-1',
				threadId: 'elsewhere',
				content: 'readable reply somewhere else'
			})
		);

		expect(chat.messages).toHaveLength(0);
		expect(chat.userThreads).toHaveLength(1);
		expect(chat.userThreads[0].content).toBe('');
		expect(chat.userThreads[0].dm_other_name).toBe('Bob');
	});
});

describe('chat: the sidebar thread list', () => {
	it('decrypts an encrypted parent and marks a readable one', async () => {
		const chat = await freshChat();
		h.listUserThreads.mockResolvedValue([
			{
				parent_id: 'p1',
				channel_id: 'chan-1',
				type: 'text',
				content: '',
				encrypted_content: 'ENC(the question)',
				protocol_version: 1
			},
			{ parent_id: 'p2', dm_id: 'dm-1', type: 'text', content: 'readable', protocol_version: 0 },
			{ parent_id: 'p3', channel_id: 'chan-1', type: 'system', content: 'Call started' }
		]);

		await chat.loadUserThreads();

		expect(chat.userThreads.map((t) => [t.parent_id, t.content, t.unencrypted ?? false])).toEqual([
			['p1', 'the question', false],
			['p2', 'readable', true],
			['p3', 'Call started', false]
		]);
	});

	it('keeps an empty list when the server answers null, and the old list when it fails', async () => {
		const chat = await freshChat();
		h.listUserThreads.mockResolvedValue(null);
		await chat.loadUserThreads();
		expect(chat.userThreads).toEqual([]);

		h.listUserThreads.mockRejectedValue(new Error('down'));
		await chat.loadUserThreads();
		expect(chat.userThreads).toEqual([]);
	});
});

describe('chat: a thread restored after a page refresh', () => {
	it('is decrypted and marked like a thread that the user opens', async () => {
		const chat = await freshChat();
		storage.set('faral:chat:selectedId', 'chan-1');
		storage.set('faral:chat:selectedType', 'channel');
		storage.set('faral:chat:threadParentId', 'p');
		const THREAD = {
			parent: {
				id: 'p',
				channel_id: 'chan-1',
				type: 'text',
				encrypted_content: 'ENC(parent)',
				protocol_version: 1
			},
			replies: [{ id: 'r1', channel_id: 'chan-1', type: 'text', content: 'readable' }]
		};
		// The answer waits one moment, as a real request does. The key top-up of the restored
		// channel has then loaded the mocked crypto module; without the wait the test
		// runner loads the real module for the second of two imports that start together.
		h.getThreadReplies.mockImplementation(async () => {
			await settle();
			return THREAD;
		});

		await chat.restoreSelection();

		expect(chat.threadParent?.content).toBe('parent');
		expect(chat.threadParent?.unencrypted).toBeUndefined();
		expect(chat.threadReplies.map((m) => m.unencrypted)).toEqual([true]);
		expect(storage.get('faral:chat:threadParentId')).toBe('p');
	});

	it('restores a thread whose parent the server no longer has', async () => {
		const chat = await freshChat();
		storage.set('faral:chat:selectedId', 'chan-1');
		storage.set('faral:chat:selectedType', 'channel');
		storage.set('faral:chat:threadParentId', 'p');
		h.getThreadReplies.mockResolvedValue({ parent: null });

		await chat.restoreSelection();

		expect(chat.threadParent).toBeNull();
		expect(chat.threadReplies).toEqual([]);
	});
});

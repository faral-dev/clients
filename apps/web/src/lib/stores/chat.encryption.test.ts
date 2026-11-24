import { describe, expect, it, vi } from 'vitest';

// Nothing in chat may post a plaintext message body. Thread replies used to: they sat readable
// on the server beside the message they replied to, which was not. Every send path now goes
// through one encryption helper, and these tests hold it there.

vi.mock('$app/env', () => ({ browser: false }));

type SendOpts = Record<string, unknown> | undefined;

const h = vi.hoisted(() => ({
	listDMs: vi.fn(async () => []),
	getChannelMessages: vi.fn(async (_id: string, _before?: string) => [] as unknown[]),
	getMessageReactions: vi.fn(async (_id: string) => [] as unknown[]),
	sendChannelMessage: vi.fn(
		async (_id: string, _content: string, _opts?: Record<string, unknown>) => ({})
	),
	sendDMMessage: vi.fn(
		async (_id: string, _content: string, _opts?: Record<string, unknown>) => ({})
	),
	getThreadReplies: vi.fn(async () => ({ parent: null, replies: [] })),
	getChannelMembers: vi.fn(async (_id: string) => [
		{ user_id: 'u1', name: 'Alice', email: 'alice@faral.io', role: 'owner', status: 'active' },
		{ user_id: 'u2', name: 'Bob', email: 'BOB@faral.io', role: 'member', status: 'active' }
	]),
	ensureKeyDistributed: vi.fn(async () => {}),
	encryptChatMessage: vi.fn(async (_conv: string, text: string) => `ENC(${text})`),
	generateConversationKey: vi.fn(async () => {}),
	decryptChatMessage: vi.fn(async (_conv: string, blob: string) =>
		blob.replace(/^ENC\(/, '').replace(/\)$/, '')
	)
}));

vi.mock('$lib/api/chat.js', () => ({
	listChannels: vi.fn(async () => []),
	listDMs: h.listDMs,
	getPendingInvites: vi.fn(async () => []),
	getUnreadCounts: vi.fn(async () => ({})),
	getChannelMessages: h.getChannelMessages,
	getDMMessages: vi.fn(async () => []),
	getThreadReplies: h.getThreadReplies,
	getChannelMembers: h.getChannelMembers,
	getUserThreads: vi.fn(async () => []),
	sendChannelMessage: h.sendChannelMessage,
	sendDMMessage: h.sendDMMessage,
	getMessageReactions: h.getMessageReactions,
	getReactions: h.getMessageReactions,
	markChannelRead: vi.fn(async () => ({})),
	markDMRead: vi.fn(async () => ({}))
}));
/** What chat-crypto throws when the conversation has no key yet. */
function noKey(): Error {
	return Object.assign(new Error('No key for conversation'), { name: 'NoConversationKeyError' });
}

vi.mock('$lib/crypto/chat-crypto.js', () => ({
	encryptChatMessage: h.encryptChatMessage,
	generateConversationKey: h.generateConversationKey,
	decryptChatMessage: h.decryptChatMessage,
	ensureKeyDistributed: h.ensureKeyDistributed
}));
vi.mock('./call.svelte.js', () => ({ callStore: { checkActiveCall: vi.fn() } }));
vi.mock('./toast.svelte.js', () => ({
	toast: { show: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() }
}));
vi.mock('./auth.svelte.js', () => ({ auth: { user: { email: 'alice@faral.io' } } }));

const CHANNEL_MEMBERS = [
	{ user_id: 'u1', name: 'Alice', email: 'alice@faral.io', role: 'owner', status: 'active' },
	{ user_id: 'u2', name: 'Bob', email: 'BOB@faral.io', role: 'member', status: 'active' }
];

async function freshChat() {
	// Settle first: a background import still in flight when the registry is reset resolves
	// against the new one and lands the real module instead of the mock.
	await settle();
	vi.resetModules();
	// Reset implementations, not only calls: opening a channel fires a background key top-up,
	// so a leftover `...Once` queue would be consumed by whichever call arrived first.
	for (const fn of Object.values(h)) fn.mockReset();
	h.sendChannelMessage.mockResolvedValue({} as never);
	h.sendDMMessage.mockResolvedValue({} as never);
	h.getThreadReplies.mockResolvedValue({ parent: null, replies: [] } as never);
	h.ensureKeyDistributed.mockResolvedValue(undefined as never);
	h.generateConversationKey.mockResolvedValue(undefined as never);
	h.encryptChatMessage.mockImplementation(async (_c: string, text: string) => `ENC(${text})`);
	h.decryptChatMessage.mockImplementation(async (_c: string, blob: string) =>
		blob.replace(/^ENC\(/, '').replace(/\)$/, '')
	);
	h.getChannelMembers.mockResolvedValue(CHANNEL_MEMBERS as never);
	h.getChannelMessages.mockResolvedValue([] as never);
	h.getMessageReactions.mockResolvedValue([] as never);
	h.listDMs.mockResolvedValue([
		{ id: 'dm-1', other_email: 'BOB@faral.io', other_name: 'Bob' }
	] as never);
	const { chat } = await import('./chat.svelte.js');
	await chat.loadDMs();
	return chat;
}

/**
 * Let the background key top-up that selectChannel fires settle before asserting.
 *
 * Not only tidiness: its dynamic import of the crypto module can still be in flight when the
 * next test calls vi.resetModules(), and the module that lands is then the real one.
 */
async function settle() {
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

/** The options object the most recent send was called with. */
function sentOpts(mock: typeof h.sendChannelMessage): SendOpts {
	return mock.mock.calls.at(-1)?.[2];
}

/** The plaintext body field, which must always be empty. */
function sentBody(mock: typeof h.sendChannelMessage): string | undefined {
	return mock.mock.calls.at(-1)?.[1];
}

describe('chat — every send is encrypted', () => {
	it('encrypts a thread reply in a channel and sends no plaintext', async () => {
		const chat = await freshChat();
		await chat.selectChannel('chan-1');
		await chat.openThread({ id: 'parent-1' } as never);

		await chat.sendThreadReply('secret reply');

		expect(h.encryptChatMessage).toHaveBeenCalledWith('chan-1', 'secret reply');
		expect(sentBody(h.sendChannelMessage)).toBe('');
		expect(sentOpts(h.sendChannelMessage)).toMatchObject({
			threadId: 'parent-1',
			threadOnly: true,
			encryptedContent: 'ENC(secret reply)',
			protocolVersion: 1
		});
	});

	it('encrypts a thread reply in a DM', async () => {
		const chat = await freshChat();
		await chat.selectDM('dm-1');
		await chat.openThread({ id: 'parent-2' } as never);

		await chat.sendThreadReply('private reply');

		expect(sentBody(h.sendDMMessage)).toBe('');
		expect(sentOpts(h.sendDMMessage)).toMatchObject({
			encryptedContent: 'ENC(private reply)',
			protocolVersion: 1
		});
	});

	it('still encrypts when the reply also goes to the channel', async () => {
		const chat = await freshChat();
		await chat.selectChannel('chan-1');
		await chat.openThread({ id: 'parent-3' } as never);

		await chat.sendThreadReply('visible reply', true);

		expect(sentOpts(h.sendChannelMessage)).toMatchObject({
			threadOnly: false,
			encryptedContent: 'ENC(visible reply)'
		});
		expect(sentBody(h.sendChannelMessage)).toBe('');
	});

	it('encrypts a reply sent from the panel beside a call', async () => {
		const chat = await freshChat();

		// The call's channel, named explicitly: a call can run while the user reads elsewhere.
		await chat.sendCallThreadReply('call-chan', 'call-thread', 'during the call');

		expect(h.encryptChatMessage).toHaveBeenCalledWith('call-chan', 'during the call');
		expect(sentBody(h.sendChannelMessage)).toBe('');
		expect(sentOpts(h.sendChannelMessage)).toMatchObject({
			threadId: 'call-thread',
			threadOnly: true,
			encryptedContent: 'ENC(during the call)',
			protocolVersion: 1
		});
	});

	it('generates the first key for every member of the channel, not just the sender', async () => {
		const chat = await freshChat();
		await chat.selectChannel('chan-new');
		await chat.openThread({ id: 'parent-4' } as never);
		h.encryptChatMessage.mockRejectedValueOnce(noKey());

		await chat.sendThreadReply('first ever');

		// The regression: this used to be ['alice@faral.io'] — the sender alone — so the key
		// reached nobody the message was sent to. Addresses are normalised.
		expect(h.generateConversationKey).toHaveBeenCalledWith('chan-new', [
			'alice@faral.io',
			'bob@faral.io'
		]);
		expect(sentOpts(h.sendChannelMessage)).toMatchObject({ encryptedContent: 'ENC(first ever)' });
	});

	it('includes the sender even if the member list somehow leaves them out', async () => {
		const chat = await freshChat();
		await chat.selectChannel('chan-odd');
		await settle();
		h.getChannelMembers.mockResolvedValue([
			{ user_id: 'u2', name: 'Bob', email: 'bob@faral.io', role: 'member', status: 'active' }
		] as never);
		h.generateConversationKey.mockClear();
		h.encryptChatMessage.mockRejectedValueOnce(noKey());

		await chat.sendMessage('hello');

		// A key the author cannot read is worse than useless.
		expect(h.generateConversationKey).toHaveBeenCalledWith('chan-odd', [
			'alice@faral.io',
			'bob@faral.io'
		]);
	});

	it('refuses to send rather than encrypt to the sender alone', async () => {
		const chat = await freshChat();
		await chat.selectChannel('chan-1');
		await settle();
		h.generateConversationKey.mockClear();
		h.sendChannelMessage.mockClear();
		h.encryptChatMessage.mockRejectedValueOnce(noKey());
		h.getChannelMembers.mockRejectedValue(new Error('offline'));

		await chat.sendMessage('would be unreadable');

		// Writing a message only its author can open is a silent failure; better a visible one.
		expect(h.generateConversationKey).not.toHaveBeenCalled();
		expect(h.sendChannelMessage).not.toHaveBeenCalled();
	});

	it('does not make a new key when the existing key was refused or could not be fetched', async () => {
		const chat = await freshChat();
		await chat.selectChannel('chan-1');
		await settle();
		for (const failure of [
			new Error('This conversation key is not signed by a member'),
			new Error('Failed to fetch')
		]) {
			h.generateConversationKey.mockClear();
			h.sendChannelMessage.mockClear();
			h.encryptChatMessage.mockRejectedValueOnce(failure);

			await chat.sendMessage('must not rotate the key');

			// A new key here would hide the refusal and leave every earlier message unreadable.
			expect(h.generateConversationKey).not.toHaveBeenCalled();
			expect(h.sendChannelMessage).not.toHaveBeenCalled();
		}
	});

	it('uses both participants for a DM without asking the server', async () => {
		const chat = await freshChat();
		await chat.selectDM('dm-1');
		await settle();
		h.getChannelMembers.mockClear();
		h.encryptChatMessage.mockRejectedValueOnce(noKey());

		await chat.sendMessage('hi');

		// A DM's two participants are already known; asking the channel endpoint would be
		// wrong as well as wasteful.
		expect(h.getChannelMembers).not.toHaveBeenCalled();
		expect(h.generateConversationKey).toHaveBeenCalledWith('dm-1', [
			'alice@faral.io',
			'bob@faral.io'
		]);
	});

	it('tops up the key for members who joined later when a channel opens', async () => {
		const chat = await freshChat();

		await chat.selectChannel('chan-1');
		await settle();
		await vi.waitFor(() => expect(h.ensureKeyDistributed).toHaveBeenCalled());

		// Only a member holding the key can give it to a new joiner; the server never sees it.
		expect(h.ensureKeyDistributed).toHaveBeenCalledWith('chan-1', [
			'alice@faral.io',
			'bob@faral.io'
		]);
	});

	it('still encrypts an ordinary message', async () => {
		const chat = await freshChat();
		await chat.selectChannel('chan-1');
		await settle();

		await chat.sendMessage('ordinary');

		expect(sentBody(h.sendChannelMessage)).toBe('');
		expect(sentOpts(h.sendChannelMessage)).toMatchObject({ encryptedContent: 'ENC(ordinary)' });
	});
});

describe('chat — replies are decrypted where they are read', () => {
	it('decrypts thread replies and the parent when the thread opens', async () => {
		const chat = await freshChat();
		h.getThreadReplies.mockResolvedValueOnce({
			parent: {
				id: 'p',
				channel_id: 'chan-1',
				encrypted_content: 'ENC(parent)',
				protocol_version: 1
			},
			replies: [
				{ id: 'r1', channel_id: 'chan-1', encrypted_content: 'ENC(hello)', protocol_version: 1 },
				// A reply from before encryption: plaintext, and it must still render.
				{ id: 'r2', channel_id: 'chan-1', content: 'old plaintext', protocol_version: 0 }
			]
		} as never);

		await chat.openThread({ id: 'p' } as never);

		expect(chat.threadReplies.map((m) => m.content)).toEqual(['hello', 'old plaintext']);
		expect(chat.threadParent?.content).toBe('parent');
	});

	it('decrypts a channel\u2019s messages when it opens', async () => {
		const chat = await freshChat();
		h.getChannelMessages.mockResolvedValue([
			{ id: 'm1', channel_id: 'chan-1', encrypted_content: 'ENC(newer)', protocol_version: 1 },
			{ id: 'm2', channel_id: 'chan-1', content: 'older plaintext', protocol_version: 0 }
		] as never);

		await chat.selectChannel('chan-1');
		await settle();

		// Channels were never decrypted on load — only DMs were — so every encrypted channel
		// message rendered as ciphertext.
		expect(chat.messages.map((m) => m.content)).toEqual(['older plaintext', 'newer']);
	});

	it('decrypts an older page of a channel', async () => {
		const chat = await freshChat();
		h.getChannelMessages.mockResolvedValueOnce([
			{
				id: 'm1',
				channel_id: 'chan-1',
				encrypted_content: 'ENC(first visible)',
				protocol_version: 1,
				created_at: '2026-10-03T10:00:00Z'
			}
		] as never);
		await chat.selectChannel('chan-1');
		await settle();

		h.getChannelMessages.mockResolvedValueOnce([
			{
				id: 'm0',
				channel_id: 'chan-1',
				encrypted_content: 'ENC(from the archive)',
				protocol_version: 1,
				created_at: '2026-10-02T10:00:00Z'
			}
		] as never);
		await chat.loadMoreMessages();

		expect(chat.messages.map((m) => m.content)).toEqual(['from the archive', 'first visible']);
	});

	it('decrypts the replies shown beside a call', async () => {
		const chat = await freshChat();

		await chat.setCallChatThread('call-thread', [
			{ id: 'r1', channel_id: 'call-chan', encrypted_content: 'ENC(in call)', protocol_version: 1 }
		] as never);

		expect(chat.callChatReplies.map((m) => m.content)).toEqual(['in call']);
	});
});

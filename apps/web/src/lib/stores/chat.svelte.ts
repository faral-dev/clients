import { browser } from '$app/env';
import * as chatApi from '$lib/api/chat.js';
import { callStore } from './call.svelte.js';
import { toast } from './toast.svelte.js';
import { auth } from './auth.svelte.js';
import type {
	Channel,
	DMConversation,
	ChatMessage,
	ChatDelta,
	PendingInvite,
	ReactionGroup,
	ThreadSummary
} from '$lib/api/chat.js';

const STORAGE_KEY_ID = 'faral:chat:selectedId';
const STORAGE_KEY_TYPE = 'faral:chat:selectedType';
const STORAGE_KEY_THREAD = 'faral:chat:threadParentId';

/** Get member emails for the currently selected conversation (for key distribution) */
/**
 * Who a conversation key has to reach.
 *
 * Keyed by conversation rather than by what is on screen: the chat panel beside a call sends
 * into its own channel, which is not necessarily the selected one.
 *
 * A channel's members are fetched rather than guessed. Returning only the sender — which this
 * used to do — meant a channel key reached nobody else, so every "encrypted" channel message
 * was readable by its author alone and by no one it was sent to.
 */
async function memberEmailsFor(conversationId: string, kind: 'channel' | 'dm'): Promise<string[]> {
	const localEmail = (auth.user?.email ?? '').toLowerCase();
	if (kind === 'dm') {
		const dm = dms.find((d) => d.id === conversationId);
		if (!dm) {
			// Guessing here would mean a key wrapped to the sender alone.
			throw new Error('Could not determine who to encrypt for');
		}
		return [localEmail, (dm.other_email ?? '').toLowerCase()].filter(Boolean);
	}

	try {
		const members = await chatApi.getChannelMembers(conversationId);
		const emails = members.map((m) => (m.email ?? '').toLowerCase()).filter(Boolean);
		// Self is always included: the server rejects a distribution to anyone outside the
		// conversation, and a key the sender cannot read is worse than useless.
		return emails.includes(localEmail) ? emails : [localEmail, ...emails];
	} catch (err) {
		// Distributing to self alone would leave the others unable to read. Better to fail the
		// send than to write a message nobody but the author can open.
		console.error('[chat] Could not load channel members for key distribution:', err);
		throw new Error('Could not determine who to encrypt for');
	}
}

/**
 * Hand the conversation key to members who do not have it yet.
 *
 * Quiet by design: a conversation whose key has never been generated, or one the caller cannot
 * read themselves, has nothing to give away, and neither is worth interrupting the user for.
 */
async function topUpConversationKey(conversationId: string): Promise<void> {
	try {
		const { ensureKeyDistributed } = await import('$lib/crypto/chat-crypto.js');
		await ensureKeyDistributed(conversationId, await memberEmailsFor(conversationId, 'channel'));
	} catch (err) {
		console.warn('[chat] Could not top up the conversation key:', err);
	}
}

/**
 * Encrypt for a conversation, generating and distributing the key if this is its first message.
 *
 * Every send goes through here. Thread replies used to bypass it and post the plaintext, so a
 * reply sat readable on the server beside the message it was replying to, which was not. One
 * path means the two cannot drift apart again.
 */
async function encryptForConversation(
	conversationId: string,
	kind: 'channel' | 'dm',
	content: string
): Promise<string> {
	const { encryptChatMessage, generateConversationKey } =
		await import('$lib/crypto/chat-crypto.js');
	try {
		return await encryptChatMessage(conversationId, content);
	} catch (err) {
		// Only "there is no key yet" starts a new one: the first message in this conversation.
		// Any other failure is passed on. A key that was refused (not signed by a member), or a
		// request that failed, must not be answered with a new key: that would hide the
		// refusal and leave the earlier messages unreadable.
		if (!(err instanceof Error) || err.name !== 'NoConversationKeyError') throw err;
		await generateConversationKey(conversationId, await memberEmailsFor(conversationId, kind));
		return await encryptChatMessage(conversationId, content);
	}
}

/** The fields that decide how a body from the server is read: a message or a thread summary. */
interface ServerBody {
	content: string;
	encrypted_content?: string;
	protocol_version?: number;
	type?: string;
	channel_id?: string;
	dm_id?: string;
	unencrypted?: boolean;
}

/**
 * Turn a body from the server into what the user reads.
 *
 * A `system` body is a notice the server writes (a call started or ended) and stays as it is.
 * Every other body must be ciphertext. One that is not was readable on the server, and
 * nothing proves that the person shown wrote it, so it is marked `unencrypted`.
 */
async function decryptBody<T extends ServerBody>(msg: T): Promise<T> {
	if (msg.type === 'system') return msg;
	const convId = msg.dm_id ?? msg.channel_id;
	if (!msg.encrypted_content || msg.protocol_version === 0 || !convId) {
		return { ...msg, unencrypted: true };
	}
	try {
		const { decryptChatMessage } = await import('$lib/crypto/chat-crypto.js');
		const plaintext = await decryptChatMessage(convId, msg.encrypted_content);
		return { ...msg, content: plaintext };
	} catch (e) {
		console.error('[chat] Decrypt failed:', e);
		return { ...msg, content: '🔒 Unable to decrypt message' };
	}
}

/** Decrypt a single message using the per-conversation key */
function decryptMessage(msg: ChatMessage): Promise<ChatMessage> {
	return decryptBody(msg);
}

/** Decrypt an array of messages */
async function decryptMessages(msgs: ChatMessage[]): Promise<ChatMessage[]> {
	return Promise.all(msgs.map(decryptMessage));
}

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

let channels = $state<Channel[]>([]);
let dms = $state<DMConversation[]>([]);
let invites = $state<PendingInvite[]>([]);
let selectedId = $state<string | null>(null);
let selectedType = $state<'channel' | 'dm' | null>(null);
let messages = $state<ChatMessage[]>([]);
let loading = $state(false);
let messagesLoading = $state(false);
let searchQuery = $state('');
let unreadCounts = $state<Map<string, number>>(new Map());
let reactions = $state<Map<string, ReactionGroup[]>>(new Map());
let replyingTo = $state<ChatMessage | null>(null);

// Thread list (sidebar)
let userThreads = $state<ThreadSummary[]>([]);

// Thread panel state
let threadParentId = $state<string | null>(null);
let threadParent = $state<ChatMessage | null>(null);
let threadReplies = $state<ChatMessage[]>([]);
let threadLoading = $state(false);

// Call chat thread state (independent from the regular thread panel)
let callChatThreadId = $state<string | null>(null);
let callChatReplies = $state<ChatMessage[]>([]);

/** Upsert a thread in the sidebar list and move it to the top. */
function updateUserThread(data: ChatDelta, replyMsg: ChatMessage) {
	const parentId = data.threadId!;
	const existing = userThreads.find((t) => t.parent_id === parentId);

	if (existing) {
		// Update existing thread: bump reply count and timestamp, move to top.
		const updated: ThreadSummary = {
			...existing,
			reply_count: data.replyCount ?? existing.reply_count + 1,
			last_reply_at: replyMsg.created_at
		};
		userThreads = [updated, ...userThreads.filter((t) => t.parent_id !== parentId)];
	} else {
		// New thread — try to find the parent message for content/sender info.
		const parent = messages.find((m) => m.id === parentId);
		const channelName = data.channelId
			? channels.find((c) => c.id === data.channelId)?.display_name ||
				channels.find((c) => c.id === data.channelId)?.name
			: undefined;
		const dmOtherName = data.dmId ? dms.find((d) => d.id === data.dmId)?.other_name : undefined;

		const newThread: ThreadSummary = {
			parent_id: parentId,
			channel_id: data.channelId,
			dm_id: data.dmId,
			content: parent?.content ?? '',
			unencrypted: parent?.unencrypted,
			sender_name: parent?.sender_name ?? '',
			sender_email: parent?.sender_email ?? '',
			reply_count: data.replyCount ?? 1,
			last_reply_at: replyMsg.created_at,
			channel_name: channelName,
			dm_other_name: dmOtherName
		};
		userThreads = [newThread, ...userThreads];
	}
}

export const chat = {
	get channels() {
		return channels;
	},
	get dms() {
		return dms;
	},
	get invites() {
		return invites;
	},
	get selectedId() {
		return selectedId;
	},
	get selectedType() {
		return selectedType;
	},
	get messages() {
		return messages;
	},
	get loading() {
		return loading;
	},
	get messagesLoading() {
		return messagesLoading;
	},
	get searchQuery() {
		return searchQuery;
	},
	get reactions() {
		return reactions;
	},
	get replyingTo() {
		return replyingTo;
	},
	get userThreads() {
		return userThreads;
	},
	get threadParentId() {
		return threadParentId;
	},
	get threadParent() {
		return threadParent;
	},
	get threadReplies() {
		return threadReplies;
	},
	get threadLoading() {
		return threadLoading;
	},
	get threadOpen() {
		return threadParentId !== null;
	},
	get callChatThreadId() {
		return callChatThreadId;
	},
	get callChatReplies() {
		return callChatReplies;
	},

	get selectedChannel(): Channel | null {
		if (selectedType !== 'channel' || !selectedId) return null;
		return channels.find((c) => c.id === selectedId) ?? null;
	},

	get selectedDM(): DMConversation | null {
		if (selectedType !== 'dm' || !selectedId) return null;
		return dms.find((d) => d.id === selectedId) ?? null;
	},

	get filteredChannels(): Channel[] {
		if (!searchQuery.trim()) return channels;
		const q = searchQuery.toLowerCase();
		return channels.filter(
			(c) => c.name.toLowerCase().includes(q) || c.display_name.toLowerCase().includes(q)
		);
	},

	get filteredDMs(): DMConversation[] {
		return dms;
	},

	setSearchQuery(q: string) {
		searchQuery = q;
	},

	async restoreSelection() {
		const id = readFromStorage(STORAGE_KEY_ID);
		const type = readFromStorage(STORAGE_KEY_TYPE);
		const savedThread = readFromStorage(STORAGE_KEY_THREAD);

		let restoredConversation = false;
		if (!id || !type) return;
		try {
			if (type === 'channel' && channels.some((c) => c.id === id)) {
				await this.selectChannel(id);
				restoredConversation = true;
			} else if (type === 'dm' && dms.some((d) => d.id === id)) {
				await this.selectDM(id);
				restoredConversation = true;
			} else {
				saveToStorage(STORAGE_KEY_ID, null);
				saveToStorage(STORAGE_KEY_TYPE, null);
			}
		} catch {
			saveToStorage(STORAGE_KEY_ID, null);
			saveToStorage(STORAGE_KEY_TYPE, null);
		}

		// Restore open thread only if channel/DM was successfully restored this call
		if (savedThread && restoredConversation) {
			try {
				const result = await chatApi.getThreadReplies(savedThread);
				threadParentId = savedThread;
				threadParent = result.parent ? await decryptMessage(result.parent) : result.parent;
				threadReplies = await decryptMessages(result.replies ?? []);
				saveToStorage(STORAGE_KEY_THREAD, savedThread);
			} catch {
				saveToStorage(STORAGE_KEY_THREAD, null);
			}
		}
	},

	async loadChannels() {
		loading = true;
		try {
			channels = await chatApi.listChannels();
		} catch (err) {
			console.error('Failed to load channels:', err);
		} finally {
			loading = false;
		}
	},

	async loadDMs() {
		try {
			dms = await chatApi.listDMs();
		} catch (err) {
			console.error('Failed to load DMs:', err);
		}
	},

	async loadInvites() {
		try {
			invites = await chatApi.listInvites();
		} catch (err) {
			console.error('Failed to load invites:', err);
		}
	},

	async loadUserThreads() {
		try {
			userThreads = await Promise.all(((await chatApi.listUserThreads()) ?? []).map(decryptBody));
		} catch (err) {
			console.error('Failed to load user threads:', err);
		}
	},

	async loadUnreadCounts() {
		try {
			const counts = await chatApi.getUnreadCounts();
			const map = new Map<string, number>();
			for (const c of counts) {
				map.set(c.id, c.count);
			}
			unreadCounts = map;
		} catch (err) {
			console.error('Failed to load unread counts:', err);
		}
	},

	getUnreadCount(id: string): number {
		return unreadCounts.get(id) ?? 0;
	},

	async markRead(type: 'channel' | 'dm', id: string) {
		try {
			if (type === 'channel') {
				await chatApi.markChannelRead(id);
			} else {
				await chatApi.markDMRead(id);
			}
			const next = new Map(unreadCounts);
			next.delete(id);
			unreadCounts = next;
		} catch (err) {
			console.error('Failed to mark read:', err);
		}
	},

	async setCallChatThread(id: string, initialReplies?: ChatMessage[]) {
		callChatThreadId = id;
		callChatReplies = await decryptMessages(initialReplies ?? []);
	},

	clearCallChatThread() {
		callChatThreadId = null;
		callChatReplies = [];
	},

	async openThread(msg: ChatMessage) {
		threadParentId = msg.id;
		threadParent = msg;
		saveToStorage(STORAGE_KEY_THREAD, msg.id);
		threadReplies = [];
		threadLoading = true;
		try {
			const result = await chatApi.getThreadReplies(msg.id);
			// Replies are encrypted like any other message. One that is readable on the server
			// comes back from decryptMessages marked `unencrypted`.
			threadParent = result.parent ? await decryptMessage(result.parent) : result.parent;
			threadReplies = await decryptMessages(result.replies ?? []);
		} catch (err) {
			console.error('Failed to load thread:', err);
			toast.error('Failed to load thread');
		} finally {
			threadLoading = false;
		}
	},

	closeThread() {
		threadParentId = null;
		threadParent = null;
		threadReplies = [];
		threadLoading = false;
		saveToStorage(STORAGE_KEY_THREAD, null);
	},

	async sendThreadReply(content: string, alsoSendToChannel = false) {
		if (!threadParentId || !selectedId || !selectedType) return;
		const threadOnly = !alsoSendToChannel;
		try {
			const encrypted = await encryptForConversation(selectedId, selectedType, content);
			const opts = {
				threadId: threadParentId,
				threadOnly,
				encryptedContent: encrypted,
				protocolVersion: 1
			};
			// The plaintext field stays empty, exactly as an ordinary message does.
			if (selectedType === 'channel') {
				await chatApi.sendChannelMessage(selectedId, '', opts);
			} else {
				await chatApi.sendDMMessage(selectedId, '', opts);
			}
		} catch (err) {
			toast.error('Failed to send reply');
		}
	},

	/**
	 * A reply from the chat panel beside a call.
	 *
	 * It names its channel and thread rather than using the selection, because a call can be
	 * running while the user is reading somewhere else.
	 */
	async sendCallThreadReply(channelId: string, threadId: string, content: string) {
		if (!channelId || !threadId) return;
		try {
			const encrypted = await encryptForConversation(channelId, 'channel', content);
			await chatApi.sendChannelMessage(channelId, '', {
				threadId,
				threadOnly: true,
				encryptedContent: encrypted,
				protocolVersion: 1
			});
		} catch (err) {
			toast.error('Failed to send reply');
		}
	},

	async selectChannel(id: string) {
		selectedId = id;
		selectedType = 'channel';
		saveToStorage(STORAGE_KEY_ID, id);
		saveToStorage(STORAGE_KEY_TYPE, 'channel');
		messages = [];
		reactions = new Map();
		this.closeThread();
		messagesLoading = true;
		try {
			const result = await chatApi.getChannelMessages(id);
			// Channel messages are encrypted exactly as DMs are, and were never decrypted here:
			// every one of them rendered as ciphertext.
			messages = await decryptMessages((result ?? []).reverse());
			// Load reactions for visible messages.
			for (const msg of messages) {
				this.loadReactions(msg.id);
			}
		} catch (err) {
			console.error('Failed to load messages:', err);
		} finally {
			messagesLoading = false;
		}
		this.markRead('channel', id);
		callStore.checkActiveCall(id);

		// Anyone who joined since the key was generated holds nothing, and only a member can
		// give them a copy. After the messages, not before: it is nobody's reason for opening
		// the channel, and a channel with no key yet has nothing to top up.
		void topUpConversationKey(id);
	},

	async selectDM(id: string) {
		selectedId = id;
		selectedType = 'dm';
		saveToStorage(STORAGE_KEY_ID, id);
		saveToStorage(STORAGE_KEY_TYPE, 'dm');
		messages = [];
		reactions = new Map();
		this.closeThread();
		messagesLoading = true;
		try {
			const result = await chatApi.getDMMessages(id);
			messages = await decryptMessages((result ?? []).reverse());
			// Load reactions for visible messages.
			for (const msg of messages) {
				this.loadReactions(msg.id);
			}
		} catch (err) {
			console.error('Failed to load DM messages:', err);
		} finally {
			messagesLoading = false;
		}
		this.markRead('dm', id);
	},

	async loadMoreMessages() {
		if (!selectedId || !selectedType || messages.length === 0) return;
		const oldest = messages[0];
		if (!oldest) return;

		try {
			let older: ChatMessage[];
			if (selectedType === 'channel') {
				older = await chatApi.getChannelMessages(selectedId, oldest.created_at);
			} else {
				older = await chatApi.getDMMessages(selectedId, oldest.created_at);
			}
			if (older && older.length > 0) {
				// Both kinds: an older page of a channel is no less encrypted than a recent one.
				const decrypted = await decryptMessages(older.reverse());
				messages = [...decrypted, ...messages];
			}
		} catch (err) {
			console.error('Failed to load more messages:', err);
		}
	},

	setReplyTo(msg: ChatMessage) {
		replyingTo = msg;
	},

	clearReplyTo() {
		replyingTo = null;
	},

	async sendMessage(content: string) {
		if (!selectedId || !selectedType) return;
		const replyToId = replyingTo?.id;
		replyingTo = null;
		try {
			const baseOpts: Record<string, any> = {};
			if (replyToId) baseOpts.replyToId = replyToId;

			const encrypted = await encryptForConversation(selectedId, selectedType, content);

			if (selectedType === 'channel') {
				await chatApi.sendChannelMessage(selectedId, '', {
					...baseOpts,
					encryptedContent: encrypted,
					protocolVersion: 1
				});
			} else {
				await chatApi.sendDMMessage(selectedId, '', {
					...baseOpts,
					encryptedContent: encrypted,
					protocolVersion: 1
				});
			}
		} catch (err) {
			toast.error('Failed to send message');
		}
	},

	async createChannel(
		name: string,
		displayName: string,
		topic?: string,
		type?: string
	): Promise<string | null> {
		try {
			const ch = await chatApi.createChannel(name, displayName, topic, undefined, type);
			await this.loadChannels();
			await this.selectChannel(ch.id);
			return ch.id;
		} catch (err) {
			toast.error('Failed to create channel');
			return null;
		}
	},

	async joinChannel(id: string) {
		try {
			await chatApi.joinChannel(id);
			await this.loadChannels();
		} catch (err) {
			toast.error('Failed to join channel');
		}
	},

	async startDMByEmail(email: string): Promise<string | null> {
		try {
			const dm = await chatApi.startDMByEmail(email);
			await this.loadDMs();
			await this.selectDM(dm.id);
			return dm.id;
		} catch (err: any) {
			if (err?.status === 400 && err?.message?.includes('cannot_dm_self')) {
				toast.error('You cannot message yourself');
			} else if (err?.status === 404 || err?.message?.includes('not_found')) {
				toast.error('No user found with that email');
			} else {
				toast.error('Failed to start conversation');
			}
			return null;
		}
	},

	async inviteByEmail(channelId: string, email: string): Promise<boolean> {
		try {
			const result = await chatApi.inviteMembers(channelId, [email]);
			if (result.not_found && result.not_found.length > 0) {
				toast.error('No user found with that email');
				return false;
			}
			toast.success('Invited successfully');
			return true;
		} catch {
			toast.error('Failed to invite');
			return false;
		}
	},

	async acceptChannelInvite(channelId: string) {
		try {
			await chatApi.acceptChannelInvite(channelId);
			invites = invites.filter((i) => !(i.type === 'channel' && i.id === channelId));
			await this.loadChannels();
			toast.success('Invite accepted');
		} catch {
			toast.error('Failed to accept invite');
		}
	},

	async declineChannelInvite(channelId: string) {
		try {
			await chatApi.declineChannelInvite(channelId);
			invites = invites.filter((i) => !(i.type === 'channel' && i.id === channelId));
			toast.success('Invite declined');
		} catch {
			toast.error('Failed to decline invite');
		}
	},

	async acceptDMInvite(dmId: string) {
		try {
			await chatApi.acceptDMInvite(dmId);
			invites = invites.filter((i) => !(i.type === 'dm' && i.id === dmId));
			await this.loadDMs();
			toast.success('Request accepted');
		} catch {
			toast.error('Failed to accept request');
		}
	},

	async declineDMInvite(dmId: string) {
		try {
			await chatApi.declineDMInvite(dmId);
			invites = invites.filter((i) => !(i.type === 'dm' && i.id === dmId));
			await this.loadDMs();
			toast.success('Request declined');
		} catch {
			toast.error('Failed to decline request');
		}
	},

	getReactions(messageId: string): ReactionGroup[] {
		return reactions.get(messageId) ?? [];
	},

	async loadReactions(messageId: string) {
		try {
			const groups = await chatApi.getReactions(messageId);
			const next = new Map(reactions);
			next.set(messageId, groups ?? []);
			reactions = next;
		} catch (err) {
			console.error('Failed to load reactions:', err);
		}
	},

	async addReaction(messageId: string, emoji: string) {
		try {
			await chatApi.addReaction(messageId, emoji);
			// Optimistic update.
			this.loadReactions(messageId);
		} catch {
			toast.error('Failed to add reaction');
		}
	},

	async removeReaction(messageId: string, emoji: string) {
		try {
			await chatApi.removeReaction(messageId, emoji);
			// Optimistic update.
			this.loadReactions(messageId);
		} catch {
			toast.error('Failed to remove reaction');
		}
	},

	async handleWsDelta(data: ChatDelta) {
		if (data.type !== 'chat.delta') return;

		// Delegate call events to the call store.
		if (data.eventType?.startsWith('chat.call.')) {
			callStore.handleWsDelta(data);
			return;
		}

		// Handle invite events.
		if (data.eventType === 'chat.invite.channel') {
			invites = [
				...invites,
				{
					type: 'channel',
					id: data.channelId ?? '',
					name: data.channelName,
					inviter_email: data.inviterEmail ?? '',
					inviter_name: data.inviterName ?? '',
					created_at: new Date().toISOString()
				}
			];
			toast.info(
				`${data.inviterName || data.inviterEmail} invited you to #${data.channelName || 'channel'}`
			);
			return;
		}

		if (data.eventType === 'chat.invite.dm') {
			invites = [
				...invites,
				{
					type: 'dm',
					id: data.dmId ?? '',
					inviter_email: data.inviterEmail ?? '',
					inviter_name: data.inviterName ?? '',
					created_at: new Date().toISOString()
				}
			];
			toast.info(`${data.inviterName || data.inviterEmail} wants to message you`);
			return;
		}

		if (data.eventType === 'chat.invite.accepted') {
			this.loadChannels();
			this.loadDMs();
			toast.success(`${data.inviterName || data.inviterEmail} accepted your invite`);
			return;
		}

		if (data.eventType === 'chat.invite.declined') {
			this.loadChannels();
			this.loadDMs();
			toast.info(`${data.inviterName || data.inviterEmail} declined your invite`);
			return;
		}

		// Handle reaction events.
		if (data.eventType === 'chat.reaction.added' || data.eventType === 'chat.reaction.removed') {
			if (data.messageId) {
				this.loadReactions(data.messageId);
			}
			return;
		}

		if (data.eventType !== 'chat.message.created') return;

		// Check if this message is for the currently selected conversation.
		const matchesChannel = selectedType === 'channel' && data.channelId === selectedId;
		const matchesDM = selectedType === 'dm' && data.dmId === selectedId;

		if (matchesChannel || matchesDM) {
			let newMsg: ChatMessage = {
				id: data.messageId ?? '',
				channel_id: data.channelId,
				dm_id: data.dmId,
				user_id: data.userId,
				content: data.content ?? '',
				encrypted_content: data.encryptedContent,
				protocol_version: data.protocolVersion ?? 0,
				type: data.messageType || 'text',
				reply_to_id: data.replyToId,
				thread_id: data.threadId,
				created_at: data.createdAt ?? new Date().toISOString(),
				sender_name: data.senderName ?? '',
				sender_email: data.senderEmail ?? ''
			};
			// Every live message goes through decryptMessage, in a channel as well as in a DM:
			// it decrypts ciphertext, and it marks a message that arrives readable.
			newMsg = await decryptMessage(newMsg);

			if (data.threadId) {
				// Update parent's reply count badge in main view.
				if (data.replyCount) {
					messages = messages.map((m) =>
						m.id === data.threadId ? { ...m, reply_count: data.replyCount } : m
					);
				}

				// If NOT thread_only (i.e. "Also send to channel"), also show in main view.
				if (!data.threadOnly) {
					if (!messages.some((m) => m.id === data.messageId)) {
						messages = [...messages, newMsg];
					}
				}

				// If the thread panel is open for this parent, append the reply there.
				if (threadParentId === data.threadId) {
					if (!threadReplies.some((m) => m.id === newMsg.id)) {
						threadReplies = [...threadReplies, newMsg];
					}
					if (threadParent && data.replyCount) {
						threadParent = { ...threadParent, reply_count: data.replyCount };
					}
				}

				// Update sidebar thread list: upsert and move to top.
				updateUserThread(data, newMsg);

				// If this is a reply in the active call chat thread, append there too.
				if (callChatThreadId && data.threadId === callChatThreadId) {
					if (!callChatReplies.some((m) => m.id === newMsg.id)) {
						callChatReplies = [...callChatReplies, newMsg];
					}
				}
			} else {
				// Top-level message: add to main view.
				if (!messages.some((m) => m.id === data.messageId)) {
					messages = [...messages, newMsg];
				}
			}
		} else {
			// Message is for a different conversation — increment unread count.
			const convId = data.channelId || data.dmId;
			if (convId) {
				const next = new Map(unreadCounts);
				next.set(convId, (next.get(convId) ?? 0) + 1);
				unreadCounts = next;
			}

			// Still update the sidebar thread list for thread replies in other conversations.
			if (data.threadId) {
				const newMsg: ChatMessage = {
					id: data.messageId ?? '',
					channel_id: data.channelId,
					dm_id: data.dmId,
					user_id: data.userId,
					content: data.content ?? '',
					type: data.messageType || 'text',
					reply_to_id: data.replyToId,
					thread_id: data.threadId,
					created_at: data.createdAt ?? new Date().toISOString(),
					sender_name: data.senderName ?? '',
					sender_email: data.senderEmail ?? ''
				};
				updateUserThread(data, newMsg);
			}
		}
	},

	reset() {
		channels = [];
		dms = [];
		invites = [];
		selectedId = null;
		selectedType = null;
		messages = [];
		loading = false;
		messagesLoading = false;
		searchQuery = '';
		unreadCounts = new Map();
		reactions = new Map();
		replyingTo = null;
		userThreads = [];
		threadParentId = null;
		threadParent = null;
		threadReplies = [];
		threadLoading = false;
		callChatThreadId = null;
		callChatReplies = [];
	}
};

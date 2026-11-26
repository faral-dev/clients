import { api, request } from './client.js';

export interface Channel {
	id: string;
	tenant_id: string;
	name: string;
	display_name: string;
	topic?: string;
	purpose?: string;
	type: string;
	created_by: string;
	created_at: string;
	archived_at?: string;
	last_activity: string;
}

export interface ChannelMember {
	channel_id: string;
	user_id: string;
	role: string;
	status: string;
	invited_by?: string;
	joined_at: string;
	notification: string;
	last_read_ts?: string;
}

export interface DMConversation {
	id: string;
	user_a: string;
	user_b: string;
	status: string;
	initiated_by?: string;
	created_at: string;
	last_activity: string;
	other_name?: string;
	other_email?: string;
}

export interface ChatMessage {
	id: string;
	channel_id?: string;
	dm_id?: string;
	user_id: string;
	content: string;
	encrypted_content?: string;
	protocol_version?: number;
	type: string;
	reply_to_id?: string;
	thread_id?: string;
	thread_only?: boolean;
	edited_at?: string;
	deleted_at?: string;
	created_at: string;
	sender_name: string;
	sender_email: string;
	reply_count?: number;
	/**
	 * Set by the client, never sent by the server: this message is not a system notice and
	 * the server had its text in readable form.
	 */
	unencrypted?: boolean;
}

export interface PendingInvite {
	type: 'channel' | 'dm';
	id: string;
	name?: string;
	inviter_email: string;
	inviter_name: string;
	created_at: string;
}

export interface ReactionGroup {
	emoji: string;
	count: number;
	users: string[];
}

export interface ChatDelta {
	type: 'chat.delta';
	eventId: string;
	eventType: string;
	occurredAt: string;
	channelId?: string;
	dmId?: string;
	messageId?: string;
	userId: string;
	content?: string;
	encryptedContent?: string;
	protocolVersion?: number;
	createdAt?: string;
	replyToId?: string;
	threadId?: string;
	senderName?: string;
	senderEmail?: string;
	channelName?: string;
	inviterEmail?: string;
	inviterName?: string;
	emoji?: string;
	replyCount?: number;
	threadOnly?: boolean;
	callId?: string;
	callStatus?: string;
	messageType?: string;
	participantCount?: number;
	threadMessageId?: string;
}

export interface ThreadResponse {
	parent: ChatMessage;
	replies: ChatMessage[];
}

// Channels
export function listChannels(): Promise<Channel[]> {
	return api.get<Channel[]>('/chat/channels');
}

export function createChannel(
	name: string,
	displayName: string,
	topic?: string,
	purpose?: string,
	type?: string
): Promise<Channel> {
	return api.post<Channel>('/chat/channels', {
		name,
		display_name: displayName,
		topic: topic || '',
		purpose: purpose || '',
		type: type || 'public'
	});
}

export function getChannel(id: string): Promise<Channel> {
	return api.get<Channel>(`/chat/channels/${encodeURIComponent(id)}`);
}

export function joinChannel(id: string): Promise<{ status: string }> {
	return api.post<{ status: string }>(`/chat/channels/${encodeURIComponent(id)}/join`);
}

export function leaveChannel(id: string): Promise<{ status: string }> {
	return api.post<{ status: string }>(`/chat/channels/${encodeURIComponent(id)}/leave`);
}

export interface MemberWithDetails {
	user_id: string;
	name: string;
	email: string;
	role: string;
	status: string;
}

export function getChannelMembers(id: string): Promise<MemberWithDetails[]> {
	return api.get<MemberWithDetails[]>(`/chat/channels/${encodeURIComponent(id)}/members`);
}

export function getChannelMessages(
	id: string,
	before?: string,
	limit?: number
): Promise<ChatMessage[]> {
	const params = new URLSearchParams();
	if (before) params.set('before', before);
	if (limit) params.set('limit', String(limit));
	const qs = params.toString();
	return api.get<ChatMessage[]>(
		`/chat/channels/${encodeURIComponent(id)}/messages${qs ? '?' + qs : ''}`
	);
}

export function sendChannelMessage(
	id: string,
	content: string,
	opts?: {
		replyToId?: string;
		threadId?: string;
		threadOnly?: boolean;
		encryptedContent?: string;
		protocolVersion?: number;
	}
): Promise<{ id: string; created_at: string }> {
	const body: Record<string, unknown> = { content };
	if (opts?.replyToId) {
		body.reply_to_id = opts.replyToId;
	}
	if (opts?.threadId) {
		body.thread_id = opts.threadId;
		body.thread_only = opts.threadOnly ?? true;
	}
	if (opts?.encryptedContent) {
		body.encrypted_content = opts.encryptedContent;
		body.protocol_version = opts.protocolVersion ?? 1;
		body.content = ''; // Server stores null for encrypted messages
	}
	return api.post<{ id: string; created_at: string }>(
		`/chat/channels/${encodeURIComponent(id)}/messages`,
		body
	);
}

// DMs
export function listDMs(): Promise<DMConversation[]> {
	return api.get<DMConversation[]>('/chat/dm');
}

export function startDM(userId: string): Promise<DMConversation> {
	return api.post<DMConversation>('/chat/dm', { user_id: userId });
}

export function startDMByEmail(email: string): Promise<DMConversation> {
	return api.post<DMConversation>('/chat/dm', { email });
}

export function inviteMembers(
	channelId: string,
	emails: string[]
): Promise<{ status: string; not_found?: string[] }> {
	return api.post<{ status: string; not_found?: string[] }>(
		`/chat/channels/${encodeURIComponent(channelId)}/members`,
		{ emails }
	);
}

export function getDMMessages(id: string, before?: string, limit?: number): Promise<ChatMessage[]> {
	const params = new URLSearchParams();
	if (before) params.set('before', before);
	if (limit) params.set('limit', String(limit));
	const qs = params.toString();
	return api.get<ChatMessage[]>(`/chat/dm/${encodeURIComponent(id)}/messages${qs ? '?' + qs : ''}`);
}

export function sendDMMessage(
	id: string,
	content: string,
	opts?: {
		replyToId?: string;
		threadId?: string;
		threadOnly?: boolean;
		encryptedContent?: string;
		protocolVersion?: number;
	}
): Promise<{ id: string; created_at: string }> {
	const body: Record<string, unknown> = { content };
	if (opts?.replyToId) {
		body.reply_to_id = opts.replyToId;
	}
	if (opts?.threadId) {
		body.thread_id = opts.threadId;
		body.thread_only = opts.threadOnly ?? true;
	}
	if (opts?.encryptedContent) {
		body.encrypted_content = opts.encryptedContent;
		body.protocol_version = opts.protocolVersion ?? 1;
		body.content = ''; // Server stores null for encrypted messages
	}
	return api.post<{ id: string; created_at: string }>(
		`/chat/dm/${encodeURIComponent(id)}/messages`,
		body
	);
}

// Invites
export function listInvites(): Promise<PendingInvite[]> {
	return api.get<PendingInvite[]>('/chat/invites');
}

export function acceptChannelInvite(channelId: string): Promise<{ status: string }> {
	return api.post<{ status: string }>(
		`/chat/invites/channel/${encodeURIComponent(channelId)}/accept`
	);
}

export function declineChannelInvite(channelId: string): Promise<{ status: string }> {
	return api.post<{ status: string }>(
		`/chat/invites/channel/${encodeURIComponent(channelId)}/decline`
	);
}

export function acceptDMInvite(dmId: string): Promise<{ status: string }> {
	return api.post<{ status: string }>(`/chat/invites/dm/${encodeURIComponent(dmId)}/accept`);
}

export function declineDMInvite(dmId: string): Promise<{ status: string }> {
	return api.post<{ status: string }>(`/chat/invites/dm/${encodeURIComponent(dmId)}/decline`);
}

// Unread tracking
export interface UnreadCount {
	type: 'channel' | 'dm';
	id: string;
	count: number;
}

export function markChannelRead(id: string): Promise<{ status: string }> {
	return api.post<{ status: string }>(`/chat/channels/${encodeURIComponent(id)}/read`);
}

export function markDMRead(id: string): Promise<{ status: string }> {
	return api.post<{ status: string }>(`/chat/dm/${encodeURIComponent(id)}/read`);
}

export function getUnreadCounts(): Promise<UnreadCount[]> {
	return api.get<UnreadCount[]>('/chat/unread');
}

// Thread
export interface ThreadSummary {
	parent_id: string;
	channel_id?: string;
	dm_id?: string;
	content: string;
	encrypted_content?: string;
	protocol_version?: number;
	type?: string;
	/** Set by the client: the server had this text in readable form. */
	unencrypted?: boolean;
	sender_name: string;
	sender_email: string;
	reply_count: number;
	last_reply_at: string;
	channel_name?: string;
	dm_other_name?: string;
}

export function listUserThreads(): Promise<ThreadSummary[]> {
	return api.get<ThreadSummary[]>('/chat/threads');
}

export function getThreadReplies(messageId: string): Promise<ThreadResponse> {
	return api.get<ThreadResponse>(`/chat/messages/${encodeURIComponent(messageId)}/thread`);
}

// Message operations
export function deleteMessage(id: string): Promise<{ status: string }> {
	return api.delete<{ status: string }>(`/chat/messages/${encodeURIComponent(id)}`);
}

// Reactions
export function addReaction(messageId: string, emoji: string): Promise<{ status: string }> {
	return api.post<{ status: string }>(`/chat/messages/${encodeURIComponent(messageId)}/reactions`, {
		emoji
	});
}

export function removeReaction(messageId: string, emoji: string): Promise<{ status: string }> {
	return request<{ status: string }>(`/chat/messages/${encodeURIComponent(messageId)}/reactions`, {
		method: 'DELETE',
		body: JSON.stringify({ emoji })
	});
}

export function getReactions(messageId: string): Promise<ReactionGroup[]> {
	return api.get<ReactionGroup[]>(`/chat/messages/${encodeURIComponent(messageId)}/reactions`);
}

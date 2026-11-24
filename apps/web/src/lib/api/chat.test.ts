import { beforeEach, describe, expect, it, vi } from 'vitest';

// The chat API client is a thin map from calls to routes. What matters is that each call hits
// the route the server authorizes, that ids cannot step out of their path segment, and that an
// encrypted message never travels with its plaintext.

const h = vi.hoisted(() => ({
	get: vi.fn(async (..._a: unknown[]) => ({})),
	post: vi.fn(async (..._a: unknown[]) => ({})),
	put: vi.fn(async (..._a: unknown[]) => ({})),
	del: vi.fn(async (..._a: unknown[]) => ({})),
	request: vi.fn(async (..._a: unknown[]) => ({}))
}));

vi.mock('./client.js', () => ({
	api: { get: h.get, post: h.post, put: h.put, delete: h.del },
	request: h.request
}));

import * as chat from './chat.js';
import * as calls from './calls.js';

beforeEach(() => {
	for (const fn of Object.values(h)) fn.mockClear();
});

describe('chat api routes', () => {
	const id = 'a/../b?x';
	const enc = encodeURIComponent(id);

	it.each([
		['listChannels', () => chat.listChannels(), h.get, ['/chat/channels']],
		['getChannel', () => chat.getChannel(id), h.get, [`/chat/channels/${enc}`]],
		['joinChannel', () => chat.joinChannel(id), h.post, [`/chat/channels/${enc}/join`]],
		['leaveChannel', () => chat.leaveChannel(id), h.post, [`/chat/channels/${enc}/leave`]],
		[
			'getChannelMembers',
			() => chat.getChannelMembers(id),
			h.get,
			[`/chat/channels/${enc}/members`]
		],
		['listDMs', () => chat.listDMs(), h.get, ['/chat/dm']],
		['startDM', () => chat.startDM('u1'), h.post, ['/chat/dm', { user_id: 'u1' }]],
		[
			'startDMByEmail',
			() => chat.startDMByEmail('b@x.test'),
			h.post,
			['/chat/dm', { email: 'b@x.test' }]
		],
		[
			'inviteMembers',
			() => chat.inviteMembers(id, ['b@x.test']),
			h.post,
			[`/chat/channels/${enc}/members`, { emails: ['b@x.test'] }]
		],
		['listInvites', () => chat.listInvites(), h.get, ['/chat/invites']],
		[
			'acceptChannelInvite',
			() => chat.acceptChannelInvite(id),
			h.post,
			[`/chat/invites/channel/${enc}/accept`]
		],
		[
			'declineChannelInvite',
			() => chat.declineChannelInvite(id),
			h.post,
			[`/chat/invites/channel/${enc}/decline`]
		],
		['acceptDMInvite', () => chat.acceptDMInvite(id), h.post, [`/chat/invites/dm/${enc}/accept`]],
		[
			'declineDMInvite',
			() => chat.declineDMInvite(id),
			h.post,
			[`/chat/invites/dm/${enc}/decline`]
		],
		['markChannelRead', () => chat.markChannelRead(id), h.post, [`/chat/channels/${enc}/read`]],
		['markDMRead', () => chat.markDMRead(id), h.post, [`/chat/dm/${enc}/read`]],
		['getUnreadCounts', () => chat.getUnreadCounts(), h.get, ['/chat/unread']],
		['listUserThreads', () => chat.listUserThreads(), h.get, ['/chat/threads']],
		['getThreadReplies', () => chat.getThreadReplies(id), h.get, [`/chat/messages/${enc}/thread`]],
		[
			'editMessage',
			() => chat.editMessage(id, 'new'),
			h.put,
			[`/chat/messages/${enc}`, { content: 'new' }]
		],
		['deleteMessage', () => chat.deleteMessage(id), h.del, [`/chat/messages/${enc}`]],
		[
			'addReaction',
			() => chat.addReaction(id, '👍'),
			h.post,
			[`/chat/messages/${enc}/reactions`, { emoji: '👍' }]
		],
		['getReactions', () => chat.getReactions(id), h.get, [`/chat/messages/${enc}/reactions`]]
	] as const)('%s', async (_name, call, method, args) => {
		await call();
		expect(method).toHaveBeenCalledTimes(1);
		expect(method).toHaveBeenCalledWith(...args);
	});

	it('removeReaction sends the emoji in a DELETE body', async () => {
		await chat.removeReaction(id, '👍');
		expect(h.request).toHaveBeenCalledWith(`/chat/messages/${enc}/reactions`, {
			method: 'DELETE',
			body: JSON.stringify({ emoji: '👍' })
		});
	});

	it('createChannel fills defaults for the optional fields', async () => {
		await chat.createChannel('general', 'General');
		expect(h.post).toHaveBeenCalledWith('/chat/channels', {
			name: 'general',
			display_name: 'General',
			topic: '',
			purpose: '',
			type: 'public'
		});
		await chat.createChannel('ops', 'Ops', 'on call', 'pager', 'private');
		expect(h.post).toHaveBeenLastCalledWith('/chat/channels', {
			name: 'ops',
			display_name: 'Ops',
			topic: 'on call',
			purpose: 'pager',
			type: 'private'
		});
	});

	it.each([
		['getChannelMessages', chat.getChannelMessages, '/chat/channels'],
		['getDMMessages', chat.getDMMessages, '/chat/dm']
	] as const)('%s pages with before and limit', async (_n, fn, base) => {
		await fn('c1');
		expect(h.get).toHaveBeenLastCalledWith(`${base}/c1/messages`);
		await fn('c1', '2026-01-01T00:00:00Z', 25);
		expect(h.get).toHaveBeenLastCalledWith(
			`${base}/c1/messages?before=2026-01-01T00%3A00%3A00Z&limit=25`
		);
		await fn('c1', undefined, 10);
		expect(h.get).toHaveBeenLastCalledWith(`${base}/c1/messages?limit=10`);
	});

	describe.each([
		['sendChannelMessage', chat.sendChannelMessage, '/chat/channels'],
		['sendDMMessage', chat.sendDMMessage, '/chat/dm']
	] as const)('%s', (_n, send, base) => {
		it('never sends the plaintext alongside encrypted content', async () => {
			await send('c1', 'the plaintext', { encryptedContent: 'CIPHER' });
			expect(h.post).toHaveBeenCalledWith(`${base}/c1/messages`, {
				content: '',
				encrypted_content: 'CIPHER',
				protocol_version: 1
			});
			expect(JSON.stringify(h.post.mock.calls[0])).not.toContain('the plaintext');
		});

		it('carries reply and thread targets, thread-only by default', async () => {
			await send('c1', '', {
				encryptedContent: 'C',
				protocolVersion: 2,
				replyToId: 'm0',
				threadId: 'm1'
			});
			expect(h.post).toHaveBeenLastCalledWith(`${base}/c1/messages`, {
				content: '',
				encrypted_content: 'C',
				protocol_version: 2,
				reply_to_id: 'm0',
				thread_id: 'm1',
				thread_only: true
			});
			await send('c1', 'legacy', { threadId: 'm1', threadOnly: false });
			expect(h.post).toHaveBeenLastCalledWith(`${base}/c1/messages`, {
				content: 'legacy',
				thread_id: 'm1',
				thread_only: false
			});
			await send('c/1', 'plain');
			expect(h.post).toHaveBeenLastCalledWith(`${base}/c%2F1/messages`, { content: 'plain' });
		});
	});
});

describe('call api routes', () => {
	it.each([
		['getCallToken', () => calls.getCallToken('d/1'), '/chat/dm/d%2F1/call-token'],
		['ringCall', () => calls.ringCall('d1'), '/chat/dm/d1/call/ring'],
		['acceptCall', () => calls.acceptCall('d1', 'c/1'), '/chat/dm/d1/call/c%2F1/accept'],
		['rejectCall', () => calls.rejectCall('d1', 'c1'), '/chat/dm/d1/call/c1/reject'],
		['endCall', () => calls.endCall('d1', 'c1'), '/chat/dm/d1/call/c1/end'],
		[
			'getChannelCallToken',
			() => calls.getChannelCallToken('ch1'),
			'/chat/channels/ch1/call-token'
		],
		['startChannelCall', () => calls.startChannelCall('ch1'), '/chat/channels/ch1/call/start'],
		['endChannelCall', () => calls.endChannelCall('ch1', 'c1'), '/chat/channels/ch1/call/c1/end'],
		[
			'joinChannelCall',
			() => calls.joinChannelCall('ch1', 'c1'),
			'/chat/channels/ch1/call/c1/join'
		],
		[
			'leaveChannelCall',
			() => calls.leaveChannelCall('ch1', 'c1'),
			'/chat/channels/ch1/call/c1/leave'
		]
	] as const)('%s posts to its route', async (_n, call, path) => {
		await call();
		expect(h.post).toHaveBeenCalledWith(path);
	});

	it('getActiveChannelCall reads the channel call state', async () => {
		await calls.getActiveChannelCall('ch 1');
		expect(h.get).toHaveBeenCalledWith('/chat/channels/ch%201/call/active');
	});
});

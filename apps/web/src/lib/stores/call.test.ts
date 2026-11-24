import { beforeEach, describe, expect, it, vi } from 'vitest';

const toastError = vi.fn();
const toastInfo = vi.fn();

vi.mock('./toast.svelte.js', () => ({
	toast: { error: toastError, info: toastInfo }
}));

vi.mock('$lib/api/calls.js', () => ({
	ringCall: vi.fn(),
	getCallToken: vi.fn(),
	acceptCall: vi.fn(),
	rejectCall: vi.fn(),
	endCall: vi.fn(),
	startChannelCall: vi.fn(),
	getChannelCallToken: vi.fn(),
	getActiveChannelCall: vi.fn(),
	joinChannelCall: vi.fn(),
	leaveChannelCall: vi.fn(),
	endChannelCall: vi.fn()
}));

describe('call store', () => {
	beforeEach(() => {
		toastError.mockClear();
		toastInfo.mockClear();
		vi.resetModules();
	});

	function baseDelta() {
		return {
			type: 'chat.delta' as const,
			eventId: 'evt-1',
			occurredAt: new Date().toISOString(),
			userId: 'user-1'
		};
	}

	it('stores incoming ringing call details from ws delta', async () => {
		const { callStore } = await import('./call.svelte.js');

		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.ring',
			dmId: 'dm-1',
			callId: 'call-1',
			senderName: 'Alice',
			senderEmail: 'alice@faral.io'
		});

		expect(callStore.activeCall).toMatchObject({
			callId: 'call-1',
			dmId: 'dm-1',
			direction: 'incoming',
			status: 'ringing',
			otherName: 'Alice'
		});
		expect(toastError).not.toHaveBeenCalled();
		expect(toastInfo).not.toHaveBeenCalled();
	});

	it('transitions active call to connected on accept and clears on end', async () => {
		const { callStore } = await import('./call.svelte.js');
		const callApi = await import('$lib/api/calls.js');
		vi.mocked(callApi.acceptCall).mockResolvedValue({ status: 'accepted' });

		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.ring',
			dmId: 'dm-1',
			callId: 'call-1',
			senderEmail: 'alice@faral.io'
		});

		await callStore.acceptIncoming('dm-1', 'call-1');
		expect(callStore.activeCall?.status).toBe('connected');

		// Server echo for this client should keep call connected.
		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.accept',
			callId: 'call-1'
		});

		expect(callStore.activeCall?.status).toBe('connected');

		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.end',
			callId: 'call-1'
		});

		expect(callStore.activeCall).toBeNull();
	});

	it('stops ringing when call is accepted from another session', async () => {
		const { callStore } = await import('./call.svelte.js');

		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.ring',
			dmId: 'dm-1',
			callId: 'call-remote',
			senderEmail: 'alice@faral.io'
		});
		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.accept',
			callId: 'call-remote'
		});

		expect(callStore.activeCall).toBeNull();
	});

	it('rings out and connects when the other side accepts', async () => {
		const { callStore } = await import('./call.svelte.js');
		const callApi = await import('$lib/api/calls.js');
		vi.mocked(callApi.ringCall).mockResolvedValue({ call_id: 'out-1' });

		await callStore.initiateCall('dm-9', 'Bob', 'bob@faral.io');
		expect(callApi.ringCall).toHaveBeenCalledWith('dm-9');
		expect(callStore.activeCall).toMatchObject({
			callId: 'out-1',
			dmId: 'dm-9',
			roomType: 'dm',
			direction: 'outgoing',
			status: 'ringing',
			otherEmail: 'bob@faral.io'
		});

		// Events about another call change nothing.
		callStore.handleWsDelta({ ...baseDelta(), eventType: 'chat.call.accept', callId: 'other' });
		expect(callStore.activeCall?.status).toBe('ringing');

		callStore.handleWsDelta({ ...baseDelta(), eventType: 'chat.call.accept', callId: 'out-1' });
		expect(callStore.activeCall?.status).toBe('connected');
		expect(callStore.activeCall?.startedAt).toBeInstanceOf(Date);

		vi.mocked(callApi.endCall).mockResolvedValue({ status: 'ended' });
		await callStore.hangUp();
		expect(callApi.endCall).toHaveBeenCalledWith('dm-9', 'out-1');
		expect(callStore.activeCall).toBeNull();
	});

	it('tells the caller when the call was declined', async () => {
		const { callStore } = await import('./call.svelte.js');
		const callApi = await import('$lib/api/calls.js');
		vi.mocked(callApi.ringCall).mockResolvedValue({ call_id: 'out-2' });
		await callStore.initiateCall('dm-9', 'Bob', 'bob@faral.io');

		callStore.handleWsDelta({ ...baseDelta(), eventType: 'chat.call.reject', callId: 'out-2' });
		expect(toastInfo).toHaveBeenCalledWith('Call was declined');
		expect(callStore.activeCall).toBeNull();
	});

	it('reports a call that could not be started, and keeps no half-made call', async () => {
		const { callStore } = await import('./call.svelte.js');
		const callApi = await import('$lib/api/calls.js');
		vi.mocked(callApi.ringCall).mockRejectedValue(new Error('403 dm_not_active'));
		await callStore.initiateCall('dm-pending', 'Eve', 'eve@x.test');
		expect(toastError).toHaveBeenCalledWith('Failed to start call');
		expect(callStore.activeCall).toBeNull();

		vi.mocked(callApi.startChannelCall).mockRejectedValue(new Error('409'));
		await callStore.startChannelCall('ch-1', 'General');
		expect(toastError).toHaveBeenCalledWith('Failed to start channel call');

		vi.mocked(callApi.joinChannelCall).mockRejectedValue(new Error('404'));
		await callStore.joinChannelCall('ch-1', 'c-1', 'General');
		expect(toastError).toHaveBeenCalledWith('Failed to join call');
		expect(callStore.activeCall).toBeNull();
	});

	it('accepting and rejecting an incoming call', async () => {
		const { callStore } = await import('./call.svelte.js');
		const callApi = await import('$lib/api/calls.js');
		const ring = (callId: string) =>
			callStore.handleWsDelta({
				...baseDelta(),
				eventType: 'chat.call.ring',
				dmId: 'dm-1',
				callId,
				senderEmail: 'a@x'
			});

		// A failed accept leaves the call ringing and says so...
		ring('in-1');
		vi.mocked(callApi.acceptCall).mockRejectedValue(new Error('500'));
		await callStore.acceptIncoming('dm-1', 'in-1');
		expect(toastError).toHaveBeenCalledWith('Failed to accept call');
		expect(callStore.activeCall?.status).toBe('ringing');
		// ...and an accept from another session then stops it ringing here.
		callStore.handleWsDelta({ ...baseDelta(), eventType: 'chat.call.accept', callId: 'in-1' });
		expect(callStore.activeCall).toBeNull();

		ring('in-2');
		vi.mocked(callApi.rejectCall).mockResolvedValue({ status: 'rejected' });
		await callStore.rejectIncoming('dm-1', 'in-2');
		expect(callApi.rejectCall).toHaveBeenCalledWith('dm-1', 'in-2');
		expect(callStore.activeCall).toBeNull();

		ring('in-3');
		vi.mocked(callApi.rejectCall).mockRejectedValue(new Error('500'));
		await callStore.rejectIncoming('dm-1', 'in-3');
		expect(toastError).toHaveBeenCalledWith('Failed to reject call');
		expect(callStore.activeCall?.callId).toBe('in-3');

		// Hanging up still clears the call when the server cannot be told.
		vi.mocked(callApi.endCall).mockRejectedValue(new Error('offline'));
		await callStore.hangUp();
		expect(callStore.activeCall).toBeNull();
		await callStore.hangUp(); // nothing to hang up
	});

	it('runs a channel call: start, banner counts, leave', async () => {
		const { callStore } = await import('./call.svelte.js');
		const callApi = await import('$lib/api/calls.js');
		vi.mocked(callApi.startChannelCall).mockResolvedValue({
			call_id: 'cc-1',
			thread_message_id: 'tm-1'
		});

		await callStore.startChannelCall('ch-1', 'General');
		expect(callStore.activeCall).toMatchObject({
			callId: 'cc-1',
			channelId: 'ch-1',
			roomType: 'channel',
			status: 'connected',
			threadMessageId: 'tm-1',
			otherName: 'General'
		});
		expect(callStore.activeChannelCalls.get('ch-1')).toEqual({
			callId: 'cc-1',
			startedBy: 'You',
			threadMessageId: 'tm-1',
			participantCount: 1
		});

		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.participant_joined',
			channelId: 'ch-1',
			participantCount: 3
		});
		expect(callStore.activeChannelCalls.get('ch-1')?.participantCount).toBe(3);
		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.participant_joined',
			channelId: 'ch-1'
		});
		expect(callStore.activeChannelCalls.get('ch-1')?.participantCount).toBe(4);
		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.participant_left',
			channelId: 'ch-1',
			participantCount: 2
		});
		expect(callStore.activeChannelCalls.get('ch-1')?.participantCount).toBe(2);
		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.participant_left',
			channelId: 'ch-1'
		});
		expect(callStore.activeChannelCalls.get('ch-1')?.participantCount).toBe(1);
		// Counts for a channel with no known call are ignored.
		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.participant_joined',
			channelId: 'ch-x'
		});
		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.participant_left',
			channelId: 'ch-x'
		});
		expect(callStore.activeChannelCalls.has('ch-x')).toBe(false);

		vi.mocked(callApi.leaveChannelCall).mockResolvedValue({ status: 'left', remaining: 1 });
		await callStore.hangUp();
		expect(callApi.leaveChannelCall).toHaveBeenCalledWith('ch-1', 'cc-1');
		expect(callStore.activeCall).toBeNull();
	});

	it('joins a running channel call and drops it when the call ends', async () => {
		const { callStore } = await import('./call.svelte.js');
		const callApi = await import('$lib/api/calls.js');

		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.started',
			channelId: 'ch-2',
			callId: 'cc-2',
			senderName: 'Alice',
			threadMessageId: 'tm-2'
		});
		expect(callStore.activeChannelCalls.get('ch-2')).toEqual({
			callId: 'cc-2',
			startedBy: 'Alice',
			threadMessageId: 'tm-2',
			participantCount: 1
		});

		vi.mocked(callApi.joinChannelCall).mockResolvedValue({
			status: 'joined',
			thread_message_id: 'tm-2'
		});
		await callStore.joinChannelCall('ch-2', 'cc-2', 'Design');
		expect(callStore.activeCall).toMatchObject({
			callId: 'cc-2',
			direction: 'incoming',
			status: 'connected',
			threadMessageId: 'tm-2'
		});

		// An end for a different call in the channel leaves the banner alone.
		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.end',
			channelId: 'ch-2',
			callId: 'old'
		});
		expect(callStore.activeChannelCalls.has('ch-2')).toBe(true);

		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.end',
			channelId: 'ch-2',
			callId: 'cc-2'
		});
		expect(callStore.activeChannelCalls.has('ch-2')).toBe(false);
		expect(callStore.activeCall).toBeNull();
		expect(toastInfo).toHaveBeenCalledWith('Call ended');

		// A started event without a call id is ignored, and so are non-call events.
		callStore.handleWsDelta({ ...baseDelta(), eventType: 'chat.call.started', channelId: 'ch-3' });
		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.message.created',
			channelId: 'ch-3'
		});
		expect(callStore.activeChannelCalls.size).toBe(0);
	});

	it('checks a channel for a running call when it is opened', async () => {
		const { callStore } = await import('./call.svelte.js');
		const callApi = await import('$lib/api/calls.js');

		vi.mocked(callApi.getActiveChannelCall).mockResolvedValue({
			active: true,
			call_id: 'cc-5',
			thread_message_id: 'tm-5',
			participant_count: 2
		});
		await callStore.checkActiveCall('ch-5');
		expect(callStore.activeChannelCalls.get('ch-5')).toEqual({
			callId: 'cc-5',
			startedBy: 'Someone',
			threadMessageId: 'tm-5',
			participantCount: 2
		});

		vi.mocked(callApi.getActiveChannelCall).mockResolvedValue({ active: false });
		await callStore.checkActiveCall('ch-5');
		expect(callStore.activeChannelCalls.has('ch-5')).toBe(false);
		await callStore.checkActiveCall('ch-5'); // already absent

		vi.mocked(callApi.getActiveChannelCall).mockRejectedValue(new Error('403'));
		await callStore.checkActiveCall('ch-6');
		expect(callStore.activeChannelCalls.has('ch-6')).toBe(false);
		expect(toastError).not.toHaveBeenCalled();
	});

	it('reset forgets every call', async () => {
		const { callStore } = await import('./call.svelte.js');
		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.started',
			channelId: 'ch-1',
			callId: 'c'
		});
		callStore.handleWsDelta({
			...baseDelta(),
			eventType: 'chat.call.ring',
			dmId: 'd',
			callId: 'r'
		});
		callStore.reset();
		expect(callStore.activeCall).toBeNull();
		expect(callStore.activeChannelCalls.size).toBe(0);
	});
});

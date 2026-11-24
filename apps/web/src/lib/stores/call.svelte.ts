import * as callApi from '$lib/api/calls.js';
import { toast } from './toast.svelte.js';
import type { ChatDelta } from '$lib/api/chat.js';

export interface ActiveCall {
	callId: string;
	dmId: string;
	channelId: string;
	roomType: 'dm' | 'channel';
	direction: 'outgoing' | 'incoming';
	status: 'ringing' | 'connected' | 'ended';
	otherName: string;
	otherEmail: string;
	startedAt?: Date;
	threadMessageId?: string;
}

export interface ChannelCallInfo {
	callId: string;
	startedBy: string;
	threadMessageId: string;
	participantCount: number;
}

let activeCall = $state<ActiveCall | null>(null);
let activeChannelCalls = $state<Map<string, ChannelCallInfo>>(new Map());
const locallyAcceptedCalls = new Set<string>();

export const callStore = {
	get activeCall() {
		return activeCall;
	},

	get activeChannelCalls() {
		return activeChannelCalls;
	},

	async initiateCall(dmId: string, otherName: string, otherEmail: string) {
		try {
			const { call_id } = await callApi.ringCall(dmId);
			activeCall = {
				callId: call_id,
				dmId,
				channelId: '',
				roomType: 'dm',
				direction: 'outgoing',
				status: 'ringing',
				otherName,
				otherEmail
			};
		} catch {
			toast.error('Failed to start call');
		}
	},

	async startChannelCall(channelId: string, channelName: string) {
		try {
			const resp = await callApi.startChannelCall(channelId);
			const callId = resp.call_id;
			const threadMessageId = resp.thread_message_id ?? '';
			activeCall = {
				callId,
				dmId: '',
				channelId,
				roomType: 'channel',
				direction: 'outgoing',
				status: 'connected',
				otherName: channelName,
				otherEmail: '',
				startedAt: new Date(),
				threadMessageId
			};
			const next = new Map(activeChannelCalls);
			next.set(channelId, { callId, startedBy: 'You', threadMessageId, participantCount: 1 });
			activeChannelCalls = next;
		} catch {
			toast.error('Failed to start channel call');
		}
	},

	async joinChannelCall(channelId: string, callId: string, channelName: string) {
		try {
			const resp = await callApi.joinChannelCall(channelId, callId);
			const threadMessageId = resp.thread_message_id ?? '';
			activeCall = {
				callId,
				dmId: '',
				channelId,
				roomType: 'channel',
				direction: 'incoming',
				status: 'connected',
				otherName: channelName,
				otherEmail: '',
				startedAt: new Date(),
				threadMessageId
			};
		} catch {
			toast.error('Failed to join call');
		}
	},

	async acceptIncoming(dmId: string, callId: string) {
		locallyAcceptedCalls.add(callId);
		try {
			await callApi.acceptCall(dmId, callId);
			if (activeCall && activeCall.callId === callId) {
				activeCall = { ...activeCall, status: 'connected', startedAt: new Date() };
			}
		} catch {
			locallyAcceptedCalls.delete(callId);
			toast.error('Failed to accept call');
		}
	},

	async rejectIncoming(dmId: string, callId: string) {
		try {
			await callApi.rejectCall(dmId, callId);
			locallyAcceptedCalls.delete(callId);
			activeCall = null;
		} catch {
			toast.error('Failed to reject call');
		}
	},

	async hangUp() {
		if (!activeCall) return;
		locallyAcceptedCalls.delete(activeCall.callId);
		if (activeCall.roomType === 'channel') {
			// Channel calls: call leave API, which auto-ends when last participant leaves.
			try {
				await callApi.leaveChannelCall(activeCall.channelId, activeCall.callId);
			} catch {
				// Best-effort
			}
		} else {
			// DM calls: notify the other party.
			try {
				await callApi.endCall(activeCall.dmId, activeCall.callId);
			} catch {
				// Best-effort
			}
		}
		activeCall = null;
	},

	async checkActiveCall(channelId: string) {
		try {
			const resp = await callApi.getActiveChannelCall(channelId);
			if (resp.active && resp.call_id) {
				const next = new Map(activeChannelCalls);
				next.set(channelId, {
					callId: resp.call_id,
					startedBy: 'Someone',
					threadMessageId: resp.thread_message_id ?? '',
					participantCount: resp.participant_count ?? 0
				});
				activeChannelCalls = next;
			} else {
				if (activeChannelCalls.has(channelId)) {
					const next = new Map(activeChannelCalls);
					next.delete(channelId);
					activeChannelCalls = next;
				}
			}
		} catch {
			// Ignore errors — banner just won't show.
		}
	},

	handleWsDelta(data: ChatDelta) {
		const {
			eventType,
			dmId,
			channelId,
			callId,
			senderName,
			senderEmail,
			threadMessageId,
			participantCount
		} = data;

		if (eventType === 'chat.call.started') {
			if (channelId && callId) {
				const next = new Map(activeChannelCalls);
				next.set(channelId, {
					callId,
					startedBy: senderName || senderEmail || 'Someone',
					threadMessageId: threadMessageId ?? '',
					participantCount: participantCount ?? 1
				});
				activeChannelCalls = next;
			}
			return;
		}

		if (eventType === 'chat.call.participant_joined') {
			if (channelId) {
				const existing = activeChannelCalls.get(channelId);
				if (existing) {
					const next = new Map(activeChannelCalls);
					next.set(channelId, {
						...existing,
						participantCount: participantCount ?? existing.participantCount + 1
					});
					activeChannelCalls = next;
				}
			}
			return;
		}

		if (eventType === 'chat.call.participant_left') {
			if (channelId) {
				const existing = activeChannelCalls.get(channelId);
				if (existing) {
					const next = new Map(activeChannelCalls);
					next.set(channelId, {
						...existing,
						participantCount: participantCount ?? Math.max(0, existing.participantCount - 1)
					});
					activeChannelCalls = next;
				}
			}
			return;
		}

		if (eventType === 'chat.call.ring') {
			activeCall = {
				callId: callId ?? '',
				dmId: dmId ?? '',
				channelId: '',
				roomType: 'dm',
				direction: 'incoming',
				status: 'ringing',
				otherName: senderName ?? '',
				otherEmail: senderEmail ?? ''
			};
			return;
		}

		if (eventType === 'chat.call.accept') {
			if (activeCall && activeCall.callId === callId) {
				if (activeCall.direction === 'outgoing') {
					activeCall = { ...activeCall, status: 'connected', startedAt: new Date() };
				} else if (callId && locallyAcceptedCalls.has(callId)) {
					locallyAcceptedCalls.delete(callId);
					activeCall = { ...activeCall, status: 'connected', startedAt: new Date() };
				} else {
					// Same account accepted on another session/device: stop local ringing.
					activeCall = null;
				}
			}
			return;
		}

		if (eventType === 'chat.call.reject') {
			if (activeCall && activeCall.callId === callId) {
				if (callId) locallyAcceptedCalls.delete(callId);
				toast.info('Call was declined');
				activeCall = null;
			}
			return;
		}

		if (eventType === 'chat.call.end') {
			// Remove from channel calls map if it's a channel call end.
			if (channelId) {
				const info = activeChannelCalls.get(channelId);
				if (info && info.callId === callId) {
					const next = new Map(activeChannelCalls);
					next.delete(channelId);
					activeChannelCalls = next;
				}
			}
			if (activeCall && activeCall.callId === callId) {
				if (callId) locallyAcceptedCalls.delete(callId);
				toast.info('Call ended');
				activeCall = null;
			}
			return;
		}
	},

	reset() {
		locallyAcceptedCalls.clear();
		activeCall = null;
		activeChannelCalls = new Map();
	}
};

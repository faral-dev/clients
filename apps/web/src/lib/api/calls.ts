import { api } from './client.js';

export function getCallToken(dmId: string): Promise<{ token: string; url: string }> {
	return api.post<{ token: string; url: string }>(
		`/chat/dm/${encodeURIComponent(dmId)}/call-token`
	);
}

export function ringCall(dmId: string): Promise<{ call_id: string }> {
	return api.post<{ call_id: string }>(`/chat/dm/${encodeURIComponent(dmId)}/call/ring`);
}

export function acceptCall(dmId: string, callId: string): Promise<{ status: string }> {
	return api.post<{ status: string }>(
		`/chat/dm/${encodeURIComponent(dmId)}/call/${encodeURIComponent(callId)}/accept`
	);
}

export function rejectCall(dmId: string, callId: string): Promise<{ status: string }> {
	return api.post<{ status: string }>(
		`/chat/dm/${encodeURIComponent(dmId)}/call/${encodeURIComponent(callId)}/reject`
	);
}

export function endCall(dmId: string, callId: string): Promise<{ status: string }> {
	return api.post<{ status: string }>(
		`/chat/dm/${encodeURIComponent(dmId)}/call/${encodeURIComponent(callId)}/end`
	);
}

// --- Channel calls ---

export function getChannelCallToken(channelId: string): Promise<{ token: string; url: string }> {
	return api.post<{ token: string; url: string }>(
		`/chat/channels/${encodeURIComponent(channelId)}/call-token`
	);
}

export function startChannelCall(
	channelId: string
): Promise<{ call_id: string; thread_message_id: string }> {
	return api.post<{ call_id: string; thread_message_id: string }>(
		`/chat/channels/${encodeURIComponent(channelId)}/call/start`
	);
}

export function endChannelCall(channelId: string, callId: string): Promise<{ status: string }> {
	return api.post<{ status: string }>(
		`/chat/channels/${encodeURIComponent(channelId)}/call/${encodeURIComponent(callId)}/end`
	);
}

export function getActiveChannelCall(channelId: string): Promise<{
	active: boolean;
	call_id?: string;
	thread_message_id?: string;
	started_at?: string;
	participant_count?: number;
}> {
	return api.get(`/chat/channels/${encodeURIComponent(channelId)}/call/active`);
}

export function joinChannelCall(
	channelId: string,
	callId: string
): Promise<{ status: string; thread_message_id: string }> {
	return api.post(
		`/chat/channels/${encodeURIComponent(channelId)}/call/${encodeURIComponent(callId)}/join`
	);
}

export function leaveChannelCall(
	channelId: string,
	callId: string
): Promise<{ status: string; remaining: number }> {
	return api.post(
		`/chat/channels/${encodeURIComponent(channelId)}/call/${encodeURIComponent(callId)}/leave`
	);
}

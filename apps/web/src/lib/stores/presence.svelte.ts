import { api } from '$lib/api/client.js';

let onlineUsers = $state<Set<string>>(new Set());

export const presence = {
	isOnline(email: string): boolean {
		return onlineUsers.has(email.toLowerCase());
	},

	get onlineCount(): number {
		return onlineUsers.size;
	},

	async loadInitial() {
		try {
			const emails = await api.get<string[]>('/chat/presence');
			onlineUsers = new Set(emails.map((e) => e.toLowerCase()));
		} catch {
			// Graceful degradation — presence is non-critical.
			onlineUsers = new Set();
		}
	},

	handleWsDelta(msg: { email?: string; userId?: string; status?: string }) {
		if (!msg.email || !msg.status) return;
		const email = msg.email.toLowerCase();
		const next = new Set(onlineUsers);
		if (msg.status === 'online') {
			next.add(email);
		} else {
			next.delete(email);
		}
		onlineUsers = next;
	},

	reset() {
		onlineUsers = new Set();
	}
};

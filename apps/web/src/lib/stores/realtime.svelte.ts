import { browser } from '$app/env';
import { WS_URL } from '$lib/config.js';

let socket = $state<WebSocket | null>(null);
let connected = $state(false);
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let hasConnectedBefore = false;

const RECONNECT_MS = 3000;

type ReconnectCallback = () => void | Promise<void>;
const reconnectCallbacks = new Set<ReconnectCallback>();

function clearTimer() {
	if (reconnectTimer) {
		clearTimeout(reconnectTimer);
		reconnectTimer = null;
	}
}

function scheduleReconnect() {
	if (!browser || reconnectTimer) return;
	reconnectTimer = setTimeout(() => {
		reconnectTimer = null;
		realtime.connect();
	}, RECONNECT_MS);
}

/**
 * A mail delivered to the user's own mailbox (not a shared one), with an id the API can fetch.
 * A Stalwart-internal id contains "@" and cannot be fetched over JMAP.
 */
export function isOwnDelivery(msg: {
	eventType?: string;
	accountId?: string | null;
	emailId?: string;
}): msg is {
	eventType: string;
	emailId: string;
} {
	return (
		msg?.eventType === 'mail.delivered' &&
		!msg.accountId &&
		typeof msg.emailId === 'string' &&
		msg.emailId !== '' &&
		!msg.emailId.includes('@')
	);
}

function wsURL(): string {
	if (!browser) return '';
	let query = 'preview_mode=redacted&device_type=web';
	try {
		const mode = (localStorage.getItem('faral_notification_preview_mode') || 'redacted').trim();
		const params = new URLSearchParams({
			preview_mode: mode === 'rich' ? 'rich' : 'redacted',
			device_type: 'web'
		});
		query = params.toString();
	} catch {
		// Keep default query params.
	}
	const base = WS_URL
		? WS_URL
		: `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/ws`;
	const sep = base.includes('?') ? '&' : '?';
	return `${base}${sep}${query}`;
}

async function decodeMessage(data: unknown): Promise<string | null> {
	if (typeof data === 'string') return data;
	if (data instanceof ArrayBuffer) return new TextDecoder().decode(data);
	if (ArrayBuffer.isView(data)) return new TextDecoder().decode(data);
	if (data instanceof Blob) return data.text();
	return null;
}

export const realtime = {
	get connected() {
		return connected;
	},

	/** Register a callback to run on WebSocket reconnection. Returns an unsubscribe function. */
	onReconnect(cb: ReconnectCallback): () => void {
		reconnectCallbacks.add(cb);
		return () => {
			reconnectCallbacks.delete(cb);
		};
	},

	async connect() {
		if (!browser) return;
		if (
			socket &&
			(socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
		) {
			return;
		}

		clearTimer();
		const url = wsURL();
		if (!url) return;

		// Set session cookie for WebSocket auth (WS API can't send Bearer headers)
		try {
			const { tokens } = await import('$lib/stores/tokens.svelte.js');
			if (tokens.sessionToken) {
				await fetch('/api/auth/ws-cookie', {
					method: 'POST',
					headers: {
						Authorization: `Bearer ${tokens.sessionToken}`,
						'Content-Type': 'application/json'
					},
					credentials: 'include'
				});
			}
		} catch {
			// Best effort — WS will fail with 401 and reconnect
		}

		const ws = new WebSocket(url);
		ws.binaryType = 'arraybuffer';
		socket = ws;

		ws.onopen = () => {
			connected = true;
			void (async () => {
				try {
					const { notifications } = await import('./notifications.svelte.js');
					await notifications.ensureLoaded();
				} catch {
					// Ignore notification preferences load errors.
				}
			})();
			if (hasConnectedBefore) {
				for (const cb of reconnectCallbacks) {
					try {
						void Promise.resolve(cb());
					} catch {
						// Ignore reconnect callback errors.
					}
				}
			}
			hasConnectedBefore = true;
		};

		ws.onmessage = (event) => {
			void (async () => {
				try {
					const payload = await decodeMessage(event.data);
					if (!payload) return;
					const msg = JSON.parse(payload);
					const type = msg?.type;

					if (type === 'mail.delta') {
						const { mail } = await import('./mail.svelte.js');
						mail.handleWsDelta(msg);
						if (isOwnDelivery(msg)) {
							// Calendar mail (cancellations, updates, guests' replies) is applied in
							// the background, whatever mailbox is on screen.
							const [{ processDeliveredEmail }, { auth }] = await Promise.all([
								import('$lib/calendar/itip-inbox.js'),
								import('./auth.svelte.js')
							]);
							void processDeliveredEmail(msg.emailId, auth.user?.email);
						}
					} else if (type === 'chat.delta') {
						const { chat } = await import('./chat.svelte.js');
						chat.handleWsDelta(msg);
					} else if (type === 'calendar.delta') {
						const { calendar } = await import('./calendar.svelte.js');
						calendar.handleWsDelta(msg);
					} else if (type === 'drive.delta') {
						const { driveStore } = await import('./drive.svelte.js');
						driveStore.handleWsDelta();
					} else if (type === 'presence.delta') {
						const { presence } = await import('./presence.svelte.js');
						presence.handleWsDelta(msg);
					} else if (type === 'notification.delta') {
						const { notifications } = await import('./notifications.svelte.js');
						notifications.handleWsDelta(msg);
					} else if (type === 'notification.ack') {
						const { notifications } = await import('./notifications.svelte.js');
						notifications.handleAck(msg);
					}
				} catch (err) {
					console.warn('[realtime] dispatch error:', err);
				}
			})();
		};

		ws.onerror = () => {
			ws.close();
		};

		ws.onclose = () => {
			// Only the current socket reconnects. One that disconnect() let go of (sign-out)
			// or that a newer connection replaced must not bring the connection back, nor
			// mark the newer one as down.
			if (socket !== ws) return;
			socket = null;
			connected = false;
			scheduleReconnect();
		};
	},

	disconnect() {
		clearTimer();
		hasConnectedBefore = false;

		const ws = socket;
		socket = null;
		connected = false;

		if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
			ws.close(1000, 'client disconnect');
		}
	},

	sendNotificationAck(notificationID: string, action: 'dismiss' | 'read' | 'click') {
		const ws = socket;
		if (!ws || ws.readyState !== WebSocket.OPEN) return;
		try {
			ws.send(
				JSON.stringify({
					type: 'notification.ack',
					notification_id: notificationID,
					action
				})
			);
		} catch {
			// Ignore transient socket write errors.
		}
	}
};

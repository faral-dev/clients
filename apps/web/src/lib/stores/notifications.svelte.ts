import { browser } from '$app/env';
import { goto } from '$app/navigation';
import { toast } from './toast.svelte.js';
import { realtime } from './realtime.svelte.js';
import { accountsStore } from './accounts.svelte.js';
import { mail } from './mail.svelte.js';
import * as notificationsApi from '$lib/api/notifications.js';
import type {
	NotificationAckMessage,
	NotificationDeltaMessage,
	NotificationPreferences
} from '$lib/api/types.js';

const PREVIEW_MODE_KEY = 'faral_notification_preview_mode';
const DEDUPE_WINDOW_MS = 5 * 60 * 1000;

let loaded = $state(false);
let prefs = $state<NotificationPreferences>({
	user_email: '',
	mail_enabled: true,
	chat_enabled: true,
	meet_enabled: true,
	calendar_enabled: true,
	mail_received_enabled: true,
	chat_message_received_enabled: true,
	meet_call_ringing_enabled: true,
	delivery_mode: 'both',
	quiet_hours_enabled: false,
	quiet_hours_start: '22:00',
	quiet_hours_end: '07:00',
	hard_dnd: false
});

const dedupeByID = new Map<string, number>();
const dedupeByKey = new Map<string, number>();
const toastByNotification = new Map<string, number>();

function now() {
	return Date.now();
}

function pruneDedupeMaps() {
	const t = now();
	for (const [k, ts] of dedupeByID) {
		if (t - ts > DEDUPE_WINDOW_MS) dedupeByID.delete(k);
	}
	for (const [k, ts] of dedupeByKey) {
		if (t - ts > DEDUPE_WINDOW_MS) dedupeByKey.delete(k);
	}
}

function markSeen(msg: NotificationDeltaMessage) {
	const t = now();
	dedupeByID.set(msg.notification_id, t);
	if (msg.dedupe_key) {
		dedupeByKey.set(msg.dedupe_key, t);
	}
}

function isSeen(msg: NotificationDeltaMessage): boolean {
	const t = now();
	const byID = dedupeByID.get(msg.notification_id);
	if (byID && t - byID <= DEDUPE_WINDOW_MS) return true;
	if (msg.dedupe_key) {
		const byKey = dedupeByKey.get(msg.dedupe_key);
		if (byKey && t - byKey <= DEDUPE_WINDOW_MS) return true;
	}
	return false;
}

function previewMode(): 'redacted' | 'rich' {
	if (!browser) return 'redacted';
	try {
		const raw = localStorage.getItem(PREVIEW_MODE_KEY);
		if (raw === 'rich') return 'rich';
	} catch {
		// Ignore local storage failures.
	}
	return 'redacted';
}

function deepLinkFor(msg: NotificationDeltaMessage): string {
	return msg.deep_link || '/';
}

/**
 * The mailbox a notification is about: a shared-resource id, or null for the user's own.
 *
 * A shared mailbox raises a notification for every member who can read it, so the one that
 * arrives may well be about a mailbox the user is not currently in.
 */
function notifiedAccountID(msg: NotificationDeltaMessage): string | null {
	const raw = msg.meta?.account_id;
	return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
}

/**
 * Point the mail view at the mailbox the notification is about, before navigating.
 *
 * It has to happen first: `refreshAndSelectNewest` reads whichever account the API is
 * pointed at, so switching afterwards would open the newest message in the wrong mailbox.
 * An account the picker does not have yet — the user has never opened mail in this session —
 * is left to the mail layout, which applies `?account=` from the deep link on mount.
 */
async function switchToNotifiedAccount(msg: NotificationDeltaMessage): Promise<void> {
	const target = notifiedAccountID(msg);
	if (target === accountsStore.selectedId) return;
	if (!accountsStore.select(target)) return;
	try {
		await mail.switchAccount();
	} catch {
		// A slow mail server is not a reason to swallow the click; the view reloads on the
		// navigation below.
	}
}

/** Open what a notification points at. Shared by the in-app toast and the OS notification. */
async function openNotification(msg: NotificationDeltaMessage): Promise<void> {
	const isMail = msg.kind === 'mail.received';
	try {
		if (isMail) {
			await switchToNotifiedAccount(msg);
		}
		await goto(deepLinkFor(msg));
		if (isMail) {
			await mail.refreshAndSelectNewest();
		}
	} catch (err) {
		console.warn('[notifications] could not open the notification:', err);
	}
}

function osBodyFor(msg: NotificationDeltaMessage): string | undefined {
	if (previewMode() !== 'rich') return undefined;
	const raw = msg.meta?.subject;
	return typeof raw === 'string' && raw.trim() !== '' ? raw : undefined;
}

function shouldShowOSNotification() {
	if (!browser || typeof Notification === 'undefined') return false;
	if (Notification.permission !== 'granted') return false;
	if (prefs.delivery_mode === 'in_app_only') return false;
	return !document.hasFocus();
}

function shouldShowInApp() {
	return prefs.delivery_mode !== 'os_only';
}

function shouldRenderInAppToast(msg: NotificationDeltaMessage) {
	// Incoming/active call UX is handled by the global CallView overlay.
	if (msg.kind.startsWith('meet.call.')) return false;
	return shouldShowInApp();
}

function kindEnabled(kind: string) {
	switch (kind) {
		case 'mail.received':
			return prefs.mail_enabled && prefs.mail_received_enabled;
		case 'chat.message.received':
			return prefs.chat_enabled && prefs.chat_message_received_enabled;
		case 'meet.call.ringing':
		case 'meet.call.started':
		case 'meet.call.ended':
			return prefs.meet_enabled && prefs.meet_call_ringing_enabled;
		default:
			return true;
	}
}

function isExpired(msg: NotificationDeltaMessage): boolean {
	const ttl = typeof msg.ttl_seconds === 'number' && msg.ttl_seconds > 0 ? msg.ttl_seconds : 300;
	const occurredAt = Date.parse(msg.occurred_at);
	if (Number.isNaN(occurredAt)) return false;
	return occurredAt + ttl * 1000 <= now();
}

function dismissLocal(notificationID: string) {
	const toastID = toastByNotification.get(notificationID);
	if (toastID !== undefined) {
		toast.dismiss(toastID);
		toastByNotification.delete(notificationID);
	}
}

function showOSNotification(msg: NotificationDeltaMessage) {
	if (!shouldShowOSNotification()) return;
	const n = new Notification(msg.title, {
		body: osBodyFor(msg),
		tag: msg.dedupe_key || msg.notification_id
	});
	n.onclick = () => {
		window.focus();
		void openNotification(msg);
		realtime.sendNotificationAck(msg.notification_id, 'click');
		n.close();
	};
}

export const notifications = {
	get loaded() {
		return loaded;
	},
	get preferences() {
		return prefs;
	},

	async ensureLoaded() {
		if (loaded || !browser) return;
		try {
			prefs = await notificationsApi.getNotificationPreferences();
		} catch {
			// Keep defaults if preferences API is unavailable.
		} finally {
			loaded = true;
		}
	},

	wsParams() {
		return {
			preview_mode: previewMode(),
			device_type: 'web'
		};
	},

	async requestPermission() {
		if (!browser || typeof Notification === 'undefined') return 'denied';
		return Notification.requestPermission();
	},

	handleWsDelta(msg: NotificationDeltaMessage) {
		pruneDedupeMaps();
		if (isExpired(msg)) return;
		if (!kindEnabled(msg.kind)) return;
		if (isSeen(msg)) return;
		markSeen(msg);

		if (shouldRenderInAppToast(msg)) {
			const handler = () => {
				// Returned, not swallowed, so a caller that wants to wait for the view to
				// settle can.
				const opened = openNotification(msg);
				realtime.sendNotificationAck(msg.notification_id, 'click');
				return opened;
			};
			const id = toast.notification(msg.title, handler);
			toastByNotification.set(msg.notification_id, id);
		}

		showOSNotification(msg);
	},

	handleAck(msg: NotificationAckMessage) {
		if (msg.action === 'dismiss' || msg.action === 'read' || msg.action === 'click') {
			dismissLocal(msg.notification_id);
		}
	}
};

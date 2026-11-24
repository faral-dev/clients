// @vitest-environment jsdom
// The notifications store in a signed-in browser tab: preferences, OS notifications and the
// preview mode. (notifications.test.ts covers dedupe, expiry and opening a notification.)
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NotificationDeltaMessage, NotificationPreferences } from '$lib/api/types.js';

const h = vi.hoisted(() => ({
	toastNotification: vi.fn((_t: string, _h: () => unknown) => 7),
	dismiss: vi.fn(),
	sendAck: vi.fn(),
	goto: vi.fn(async (_p: string) => {}),
	refresh: vi.fn(async () => {}),
	getPrefs: vi.fn(),
	storage: new Map<string, string>()
}));

vi.mock('$app/env', () => ({ browser: true }));
vi.mock('$app/navigation', () => ({ goto: h.goto }));
vi.mock('./toast.svelte.js', () => ({
	toast: { notification: h.toastNotification, dismiss: h.dismiss }
}));
vi.mock('./realtime.svelte.js', () => ({ realtime: { sendNotificationAck: h.sendAck } }));
vi.mock('./mail.svelte.js', () => ({
	mail: { refreshAndSelectNewest: h.refresh, switchAccount: vi.fn() }
}));
vi.mock('./accounts.svelte.js', () => ({
	accountsStore: { selectedId: null, select: vi.fn(() => true) }
}));
vi.mock('$lib/api/notifications.js', () => ({ getNotificationPreferences: h.getPrefs }));

Object.defineProperty(globalThis, 'localStorage', {
	writable: true,
	value: {
		getItem: (k: string) => h.storage.get(k) ?? null,
		setItem: (k: string, v: string) => h.storage.set(k, v),
		removeItem: (k: string) => h.storage.delete(k),
		clear: () => h.storage.clear()
	}
});

// A controllable browser Notification API.
class FakeNotification {
	static permission: NotificationPermission = 'granted';
	static requestPermission = vi.fn(async () => 'granted' as NotificationPermission);
	static shown: FakeNotification[] = [];
	onclick: (() => void) | null = null;
	close = vi.fn();
	constructor(
		public title: string,
		public options: NotificationOptions
	) {
		FakeNotification.shown.push(this);
	}
}

function prefs(over: Partial<NotificationPreferences> = {}): NotificationPreferences {
	return {
		user_email: 'me@faral.io',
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
		hard_dnd: false,
		...over
	};
}

let seq = 0;
function delta(over: Partial<NotificationDeltaMessage> = {}): NotificationDeltaMessage {
	return {
		type: 'notification.delta',
		notification_id: `n-${++seq}`,
		kind: 'mail.received',
		title: 'New email from Bob',
		occurred_at: new Date().toISOString(),
		...over
	} as NotificationDeltaMessage;
}

async function storeWith(p: NotificationPreferences) {
	vi.resetModules();
	h.getPrefs.mockResolvedValueOnce(p);
	const { notifications } = await import('./notifications.svelte.js');
	await notifications.ensureLoaded();
	return notifications;
}

let focused = true;

beforeEach(() => {
	vi.clearAllMocks();
	h.storage.clear();
	FakeNotification.permission = 'granted';
	FakeNotification.shown = [];
	vi.stubGlobal('Notification', FakeNotification);
	focused = true;
	vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('loading preferences', () => {
	it('loads the user preferences once', async () => {
		const n = await storeWith(prefs({ delivery_mode: 'os_only' }));
		expect(n.loaded).toBe(true);
		expect(n.preferences.delivery_mode).toBe('os_only');
		await n.ensureLoaded();
		expect(h.getPrefs).toHaveBeenCalledTimes(1);
	});

	it('keeps the defaults (everything on) when the preferences cannot be loaded', async () => {
		vi.resetModules();
		h.getPrefs.mockRejectedValueOnce(new Error('offline'));
		const { notifications } = await import('./notifications.svelte.js');
		await notifications.ensureLoaded();
		expect(notifications.loaded).toBe(true);
		expect(notifications.preferences.mail_enabled).toBe(true);
		expect(notifications.preferences.delivery_mode).toBe('both');
	});
});

describe('which notifications are shown', () => {
	it.each([
		['mail.received', { mail_enabled: false }],
		['mail.received', { mail_received_enabled: false }],
		['chat.message.received', { chat_enabled: false }],
		['chat.message.received', { chat_message_received_enabled: false }],
		['meet.call.ringing', { meet_call_ringing_enabled: false }],
		['meet.call.started', { meet_enabled: false }],
		['meet.call.ended', { meet_enabled: false }]
	])('%s is silenced by %o', async (kind, off) => {
		focused = false;
		const n = await storeWith(prefs(off));
		n.handleWsDelta(delta({ kind }));
		expect(h.toastNotification).not.toHaveBeenCalled();
		expect(FakeNotification.shown).toEqual([]);
	});

	it('other kinds are always shown', async () => {
		const n = await storeWith(
			prefs({ mail_enabled: false, chat_enabled: false, meet_enabled: false })
		);
		n.handleWsDelta(delta({ kind: 'calendar.invite' }));
		expect(h.toastNotification).toHaveBeenCalledTimes(1);
	});

	it('the same dedupe key is shown once, even under different ids', async () => {
		const n = await storeWith(prefs());
		n.handleWsDelta(delta({ dedupe_key: 'thread-1' }));
		n.handleWsDelta(delta({ dedupe_key: 'thread-1' }));
		expect(h.toastNotification).toHaveBeenCalledTimes(1);
	});

	it('a notification without a parseable time or TTL is not treated as expired', async () => {
		const n = await storeWith(prefs());
		n.handleWsDelta(delta({ occurred_at: 'not a date' }));
		expect(h.toastNotification).toHaveBeenCalledTimes(1);
	});
});

describe('OS notifications', () => {
	it('show only while the app is in the background', async () => {
		const n = await storeWith(prefs());
		n.handleWsDelta(delta());
		expect(FakeNotification.shown).toEqual([]);
		expect(h.toastNotification).toHaveBeenCalledTimes(1);

		focused = false;
		n.handleWsDelta(delta({ dedupe_key: 'k1' }));
		expect(FakeNotification.shown).toHaveLength(1);
		expect(FakeNotification.shown[0].title).toBe('New email from Bob');
		expect(FakeNotification.shown[0].options.tag).toBe('k1');
	});

	it('need the browser permission', async () => {
		focused = false;
		FakeNotification.permission = 'denied';
		const n = await storeWith(prefs());
		n.handleWsDelta(delta());
		expect(FakeNotification.shown).toEqual([]);
	});

	it('"in app only" never raises one; "OS only" shows no toast', async () => {
		focused = false;
		const inApp = await storeWith(prefs({ delivery_mode: 'in_app_only' }));
		inApp.handleWsDelta(delta());
		expect(FakeNotification.shown).toEqual([]);
		expect(h.toastNotification).toHaveBeenCalledTimes(1);

		h.toastNotification.mockClear();
		const osOnly = await storeWith(prefs({ delivery_mode: 'os_only' }));
		osOnly.handleWsDelta(delta());
		expect(h.toastNotification).not.toHaveBeenCalled();
		expect(FakeNotification.shown).toHaveLength(1);
	});

	it('carry the subject only when the user chose rich previews', async () => {
		focused = false;
		const n = await storeWith(prefs());
		n.handleWsDelta(delta({ meta: { subject: 'Quarterly numbers' } }));
		expect(FakeNotification.shown[0].options.body).toBeUndefined();

		h.storage.set('faral_notification_preview_mode', 'rich');
		n.handleWsDelta(delta({ meta: { subject: 'Quarterly numbers' } }));
		n.handleWsDelta(delta({ meta: { subject: '   ' } }));
		expect(FakeNotification.shown[1].options.body).toBe('Quarterly numbers');
		expect(FakeNotification.shown[2].options.body).toBeUndefined();
	});

	it('clicking one focuses the app, opens what it points at and acks the click', async () => {
		focused = false;
		const windowFocus = vi.spyOn(window, 'focus').mockImplementation(() => {});
		const n = await storeWith(prefs());
		const msg = delta({ kind: 'chat.message.received', deep_link: '/chat/c1' });
		n.handleWsDelta(msg);
		const shown = FakeNotification.shown[0];
		shown.onclick!();
		await vi.waitFor(() => expect(h.goto).toHaveBeenCalledWith('/chat/c1'));
		expect(windowFocus).toHaveBeenCalled();
		expect(h.sendAck).toHaveBeenCalledWith(msg.notification_id, 'click');
		expect(shown.close).toHaveBeenCalled();
	});

	it('are skipped where the browser has no Notification API', async () => {
		vi.stubGlobal('Notification', undefined);
		focused = false;
		const n = await storeWith(prefs());
		n.handleWsDelta(delta());
		expect(h.toastNotification).toHaveBeenCalledTimes(1);
		await expect(n.requestPermission()).resolves.toBe('denied');
	});

	it('permission is requested from the browser', async () => {
		const n = await storeWith(prefs());
		await expect(n.requestPermission()).resolves.toBe('granted');
		expect(FakeNotification.requestPermission).toHaveBeenCalled();
	});
});

describe('acks and connection parameters', () => {
	it('an ack from another device dismisses the toast here; other actions are ignored', async () => {
		const n = await storeWith(prefs());
		const msg = delta();
		n.handleWsDelta(msg);
		n.handleAck({
			type: 'notification.ack',
			notification_id: msg.notification_id,
			action: 'snooze'
		} as never);
		expect(h.dismiss).not.toHaveBeenCalled();
		n.handleAck({
			type: 'notification.ack',
			notification_id: msg.notification_id,
			action: 'read'
		} as never);
		expect(h.dismiss).toHaveBeenCalledWith(7);
		// Already dismissed: a second ack does nothing.
		n.handleAck({
			type: 'notification.ack',
			notification_id: msg.notification_id,
			action: 'dismiss'
		} as never);
		expect(h.dismiss).toHaveBeenCalledTimes(1);
	});

	it('asks the gateway for redacted previews unless the user chose rich ones', async () => {
		const n = await storeWith(prefs());
		expect(n.wsParams()).toEqual({ preview_mode: 'redacted', device_type: 'web' });
		h.storage.set('faral_notification_preview_mode', 'rich');
		expect(n.wsParams()).toEqual({ preview_mode: 'rich', device_type: 'web' });
		h.storage.set('faral_notification_preview_mode', 'something');
		expect(n.wsParams().preview_mode).toBe('redacted');
	});
});

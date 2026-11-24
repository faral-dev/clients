import { beforeEach, describe, expect, it, vi } from 'vitest';

const notification = vi.fn(() => 101);
const incomingCall = vi.fn(() => 102);
const dismiss = vi.fn();

const gotoMock = vi.fn(async () => {});

vi.mock('$app/env', () => ({ browser: false }));
vi.mock('$app/navigation', () => ({ goto: gotoMock }));
vi.mock('./toast.svelte.js', () => ({
	toast: {
		notification,
		incomingCall,
		dismiss
	}
}));
vi.mock('./realtime.svelte.js', () => ({
	realtime: {
		sendNotificationAck: vi.fn()
	}
}));
const refreshAndSelectNewest = vi.fn(async () => {});
const switchAccount = vi.fn(async () => {});
vi.mock('./mail.svelte.js', () => ({
	mail: {
		refreshAndSelectNewest,
		switchAccount
	}
}));
// The account picker: a mail notification can be about a shared mailbox the user is not in.
const accountsState = { selectedId: null as string | null, selectable: true };
const selectAccount = vi.fn((id: string | null) => {
	if (!accountsState.selectable) return false;
	accountsState.selectedId = id;
	return true;
});
vi.mock('./accounts.svelte.js', () => ({
	accountsStore: {
		get selectedId() {
			return accountsState.selectedId;
		},
		select: selectAccount
	}
}));
vi.mock('$lib/api/notifications.js', () => ({
	getNotificationPreferences: vi.fn(async () => ({
		user_email: 'alice@faral.io',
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
	}))
}));

describe('notifications store', () => {
	beforeEach(() => {
		notification.mockClear();
		incomingCall.mockClear();
		dismiss.mockClear();
		gotoMock.mockClear();
		refreshAndSelectNewest.mockClear();
		switchAccount.mockClear();
		selectAccount.mockClear();
		accountsState.selectedId = null;
		accountsState.selectable = true;
	});

	it('drops expired deltas', async () => {
		vi.resetModules();
		const { notifications } = await import('./notifications.svelte.js');
		notifications.handleWsDelta({
			type: 'notification.delta',
			notification_id: 'n-expired',
			kind: 'mail.received',
			title: 'Old',
			occurred_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
			ttl_seconds: 60
		});
		expect(notification).not.toHaveBeenCalled();
		expect(incomingCall).not.toHaveBeenCalled();
	});

	it('dedupes repeated notification_id', async () => {
		vi.resetModules();
		const { notifications } = await import('./notifications.svelte.js');
		const msg = {
			type: 'notification.delta' as const,
			notification_id: 'n-1',
			kind: 'mail.received',
			title: 'New mail',
			occurred_at: new Date().toISOString()
		};
		notifications.handleWsDelta(msg);
		notifications.handleWsDelta(msg);
		expect(notification).toHaveBeenCalledTimes(1);
	});

	it('suppresses in-app toasts for meet.call notifications', async () => {
		vi.resetModules();
		const { notifications } = await import('./notifications.svelte.js');
		notifications.handleWsDelta({
			type: 'notification.delta',
			notification_id: 'n-call',
			kind: 'meet.call.ringing',
			title: 'Incoming call',
			occurred_at: new Date().toISOString()
		});
		expect(notification).not.toHaveBeenCalled();
		expect(incomingCall).not.toHaveBeenCalled();
	});

	it('mail notification click navigates to /mail then refreshes inbox', async () => {
		vi.resetModules();
		const { notifications } = await import('./notifications.svelte.js');
		notifications.handleWsDelta({
			type: 'notification.delta',
			notification_id: 'n-mail-nav',
			kind: 'mail.received',
			title: 'New email from Bob',
			deep_link: '/mail',
			occurred_at: new Date().toISOString()
		});
		expect(notification).toHaveBeenCalledTimes(1);
		// Invoke the click handler passed to toast.notification
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const clickHandler = (notification.mock.calls[0] as any)[1] as () => void;
		await clickHandler();
		// Must navigate first
		expect(gotoMock).toHaveBeenCalledWith('/mail');
		// Then refresh and select
		expect(refreshAndSelectNewest).toHaveBeenCalledTimes(1);
	});

	it('mail notification for a shared mailbox switches account before navigating', async () => {
		vi.resetModules();
		const { notifications } = await import('./notifications.svelte.js');
		notifications.handleWsDelta({
			type: 'notification.delta',
			notification_id: 'n-mail-shared',
			kind: 'mail.received',
			title: 'New email from Carol in Support',
			deep_link: '/mail?account=res-support',
			occurred_at: new Date().toISOString(),
			meta: { account_id: 'res-support', account_name: 'Support' }
		});
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const clickHandler = (notification.mock.calls[0] as any)[1] as () => Promise<void>;
		await clickHandler();

		expect(selectAccount).toHaveBeenCalledWith('res-support');
		// The account has to be live before the inbox is read, or the newest message is
		// selected in the mailbox the user happened to be in.
		expect(switchAccount).toHaveBeenCalledTimes(1);
		expect(switchAccount.mock.invocationCallOrder[0]).toBeLessThan(
			refreshAndSelectNewest.mock.invocationCallOrder[0]
		);
		expect(gotoMock).toHaveBeenCalledWith('/mail?account=res-support');
	});

	it('mail notification for the own mailbox switches back from a shared one', async () => {
		vi.resetModules();
		accountsState.selectedId = 'res-support';
		const { notifications } = await import('./notifications.svelte.js');
		notifications.handleWsDelta({
			type: 'notification.delta',
			notification_id: 'n-mail-own',
			kind: 'mail.received',
			title: 'New email from Bob',
			deep_link: '/mail',
			occurred_at: new Date().toISOString()
		});
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const clickHandler = (notification.mock.calls[0] as any)[1] as () => Promise<void>;
		await clickHandler();

		expect(selectAccount).toHaveBeenCalledWith(null);
		expect(switchAccount).toHaveBeenCalledTimes(1);
	});

	it('stays put when the notified mailbox is already open', async () => {
		vi.resetModules();
		accountsState.selectedId = 'res-support';
		const { notifications } = await import('./notifications.svelte.js');
		notifications.handleWsDelta({
			type: 'notification.delta',
			notification_id: 'n-mail-same',
			kind: 'mail.received',
			title: 'New email in Support',
			deep_link: '/mail?account=res-support',
			occurred_at: new Date().toISOString(),
			meta: { account_id: 'res-support' }
		});
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const clickHandler = (notification.mock.calls[0] as any)[1] as () => Promise<void>;
		await clickHandler();

		expect(selectAccount).not.toHaveBeenCalled();
		expect(switchAccount).not.toHaveBeenCalled();
		expect(refreshAndSelectNewest).toHaveBeenCalledTimes(1);
	});

	it('still opens the notification when the mailbox is not in the picker yet', async () => {
		vi.resetModules();
		// A mailbox the account list has not loaded: the mail layout applies `?account=` from
		// the deep link instead.
		accountsState.selectable = false;
		const { notifications } = await import('./notifications.svelte.js');
		notifications.handleWsDelta({
			type: 'notification.delta',
			notification_id: 'n-mail-unknown',
			kind: 'mail.received',
			title: 'New email in Support',
			deep_link: '/mail?account=res-support',
			occurred_at: new Date().toISOString(),
			meta: { account_id: 'res-support' }
		});
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const clickHandler = (notification.mock.calls[0] as any)[1] as () => Promise<void>;
		await clickHandler();

		expect(switchAccount).not.toHaveBeenCalled();
		expect(gotoMock).toHaveBeenCalledWith('/mail?account=res-support');
	});

	it('chat notification click navigates without refreshAndSelectNewest', async () => {
		vi.resetModules();
		const { notifications } = await import('./notifications.svelte.js');
		notifications.handleWsDelta({
			type: 'notification.delta',
			notification_id: 'n-chat-nav',
			kind: 'chat.message.received',
			title: 'New message',
			deep_link: '/chat?dm_id=abc',
			occurred_at: new Date().toISOString()
		});
		expect(notification).toHaveBeenCalledTimes(1);
		// eslint-disable-next-line @typescript-eslint/no-explicit-any
		const clickHandler = (notification.mock.calls[0] as any)[1] as () => void;
		await clickHandler();
		expect(gotoMock).toHaveBeenCalledWith('/chat?dm_id=abc');
		expect(refreshAndSelectNewest).not.toHaveBeenCalled();
	});

	it('dismisses local toast on ack', async () => {
		vi.resetModules();
		const { notifications } = await import('./notifications.svelte.js');
		notifications.handleWsDelta({
			type: 'notification.delta',
			notification_id: 'n-ack',
			kind: 'chat.message.received',
			title: 'New message',
			occurred_at: new Date().toISOString()
		});
		notifications.handleAck({
			type: 'notification.ack',
			notification_id: 'n-ack',
			action: 'dismiss',
			acked_at: new Date().toISOString()
		});
		expect(dismiss).toHaveBeenCalledWith(101);
	});
});

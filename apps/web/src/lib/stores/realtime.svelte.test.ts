// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	wsURL: '',
	session: 'sess-1' as string | null,
	mail: vi.fn(),
	chat: vi.fn(),
	calendar: vi.fn(),
	drive: vi.fn(),
	presence: vi.fn(),
	notificationDelta: vi.fn(),
	notificationAck: vi.fn(),
	ensureLoaded: vi.fn(async () => {}),
	processDeliveredEmail: vi.fn(async () => 'skip')
}));

vi.mock('$app/env', () => ({ browser: true }));
vi.mock('$lib/config.js', () => ({
	get WS_URL() {
		return h.wsURL;
	}
}));
vi.mock('$lib/stores/tokens.svelte.js', () => ({
	tokens: {
		get sessionToken() {
			return h.session;
		}
	}
}));
vi.mock('./mail.svelte.js', () => ({ mail: { handleWsDelta: h.mail } }));
vi.mock('$lib/calendar/itip-inbox.js', () => ({ processDeliveredEmail: h.processDeliveredEmail }));
vi.mock('./auth.svelte.js', () => ({ auth: { user: { email: 'me@faral.test' } } }));
vi.mock('./chat.svelte.js', () => ({ chat: { handleWsDelta: h.chat } }));
vi.mock('./calendar.svelte.js', () => ({ calendar: { handleWsDelta: h.calendar } }));
vi.mock('./drive.svelte.js', () => ({ driveStore: { handleWsDelta: h.drive } }));
vi.mock('./presence.svelte.js', () => ({ presence: { handleWsDelta: h.presence } }));
vi.mock('./notifications.svelte.js', () => ({
	notifications: {
		handleWsDelta: h.notificationDelta,
		handleAck: h.notificationAck,
		ensureLoaded: h.ensureLoaded
	}
}));

// Map-backed localStorage (Node's own global would shadow jsdom's).
const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
	writable: true,
	value: {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => storage.set(k, v),
		removeItem: (k: string) => storage.delete(k),
		clear: () => storage.clear()
	}
});

class FakeWebSocket {
	static CONNECTING = 0;
	static OPEN = 1;
	static CLOSING = 2;
	static CLOSED = 3;
	static instances: FakeWebSocket[] = [];

	readyState = FakeWebSocket.CONNECTING;
	binaryType = 'blob';
	sent: string[] = [];
	closedWith: [number?, string?] | null = null;
	onopen: (() => void) | null = null;
	onmessage: ((e: { data: unknown }) => void) | null = null;
	onerror: (() => void) | null = null;
	onclose: (() => void) | null = null;

	constructor(public url: string) {
		FakeWebSocket.instances.push(this);
	}
	send(data: string) {
		if (this.readyState !== FakeWebSocket.OPEN) throw new Error('not open');
		this.sent.push(data);
	}
	close(code?: number, reason?: string) {
		this.closedWith = [code, reason];
		this.readyState = FakeWebSocket.CLOSED;
		this.onclose?.();
	}
	// test helpers
	open() {
		this.readyState = FakeWebSocket.OPEN;
		this.onopen?.();
	}
	receive(data: unknown) {
		this.onmessage?.({ data });
	}
	drop() {
		this.readyState = FakeWebSocket.CLOSED;
		this.onclose?.();
	}
}

const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));

async function freshRealtime() {
	vi.resetModules();
	return (await import('./realtime.svelte.js')).realtime;
}

function lastSocket() {
	return FakeWebSocket.instances.at(-1)!;
}

beforeEach(() => {
	FakeWebSocket.instances = [];
	storage.clear();
	h.wsURL = '';
	h.session = 'sess-1';
	vi.clearAllMocks();
	vi.stubGlobal('WebSocket', FakeWebSocket);
	vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('realtime: connecting', () => {
	it('sets the WebSocket auth cookie, then connects to /ws on the page host with redacted previews', async () => {
		const realtime = await freshRealtime();
		await realtime.connect();

		expect(fetchMock).toHaveBeenCalledWith(
			'/api/auth/ws-cookie',
			expect.objectContaining({
				method: 'POST',
				credentials: 'include',
				headers: expect.objectContaining({ Authorization: 'Bearer sess-1' })
			})
		);
		const ws = lastSocket();
		expect(ws.url).toBe(`ws://${window.location.host}/ws?preview_mode=redacted&device_type=web`);
		expect(ws.binaryType).toBe('arraybuffer');
		expect(realtime.connected).toBe(false);
		ws.open();
		expect(realtime.connected).toBe(true);
	});

	it('asks for rich previews only when the user chose them', async () => {
		storage.set('faral_notification_preview_mode', ' rich ');
		const realtime = await freshRealtime();
		await realtime.connect();
		expect(lastSocket().url).toContain('preview_mode=rich');

		storage.set('faral_notification_preview_mode', 'everything');
		realtime.disconnect();
		await realtime.connect();
		expect(lastSocket().url).toContain('preview_mode=redacted');
	});

	it('uses the configured gateway URL, appending to an existing query', async () => {
		h.wsURL = 'wss://ws.example.test/ws?v=2';
		const realtime = await freshRealtime();
		await realtime.connect();
		expect(lastSocket().url).toBe(
			'wss://ws.example.test/ws?v=2&preview_mode=redacted&device_type=web'
		);
	});

	it('skips the cookie call when signed out, and still connects when it fails', async () => {
		h.session = null;
		const realtime = await freshRealtime();
		await realtime.connect();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(FakeWebSocket.instances).toHaveLength(1);

		h.session = 'sess-2';
		fetchMock.mockRejectedValueOnce(new Error('offline'));
		realtime.disconnect();
		await realtime.connect();
		expect(FakeWebSocket.instances).toHaveLength(2);
	});

	it('does not open a second socket while one is open or connecting', async () => {
		const realtime = await freshRealtime();
		await realtime.connect();
		await realtime.connect();
		expect(FakeWebSocket.instances).toHaveLength(1);
		lastSocket().open();
		await realtime.connect();
		expect(FakeWebSocket.instances).toHaveLength(1);
	});

	it('loads notification preferences once connected', async () => {
		const realtime = await freshRealtime();
		await realtime.connect();
		lastSocket().open();
		await vi.waitFor(() => expect(h.ensureLoaded).toHaveBeenCalled());
	});
});

describe('realtime: reconnecting', () => {
	it('reconnects 3 seconds after the connection drops, and runs reconnect callbacks only then', async () => {
		vi.useFakeTimers();
		const realtime = await freshRealtime();
		const onReconnect = vi.fn();
		realtime.onReconnect(onReconnect);

		await realtime.connect();
		lastSocket().open();
		expect(onReconnect).not.toHaveBeenCalled(); // the first connection is not a reconnect

		lastSocket().drop();
		expect(realtime.connected).toBe(false);
		await vi.advanceTimersByTimeAsync(2999);
		expect(FakeWebSocket.instances).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(FakeWebSocket.instances).toHaveLength(2);

		lastSocket().open();
		expect(onReconnect).toHaveBeenCalledTimes(1);
	});

	it('closes the socket on an error, which schedules a reconnect', async () => {
		vi.useFakeTimers();
		const realtime = await freshRealtime();
		await realtime.connect();
		const ws = lastSocket();
		ws.onerror!();
		expect(ws.readyState).toBe(FakeWebSocket.CLOSED);
		await vi.advanceTimersByTimeAsync(3000);
		expect(FakeWebSocket.instances).toHaveLength(2);
	});

	it('a failing reconnect callback does not stop the others', async () => {
		const realtime = await freshRealtime();
		const failingSync = vi.fn(() => {
			throw new Error('boom');
		});
		const failingAsync = vi.fn(async () => {
			throw new Error('async boom');
		});
		const ok = vi.fn();
		realtime.onReconnect(failingSync);
		realtime.onReconnect(failingAsync);
		realtime.onReconnect(ok);

		await realtime.connect();
		lastSocket().open();
		lastSocket().drop();
		await realtime.connect();
		lastSocket().open();
		await vi.waitFor(() => expect(ok).toHaveBeenCalledTimes(1));
		expect(failingSync).toHaveBeenCalledTimes(1);
		expect(failingAsync).toHaveBeenCalledTimes(1);
	});

	it('an unsubscribed callback is not run', async () => {
		const realtime = await freshRealtime();
		const cb = vi.fn();
		const off = realtime.onReconnect(cb);
		off();
		await realtime.connect();
		lastSocket().open();
		lastSocket().drop();
		await realtime.connect();
		lastSocket().open();
		expect(cb).not.toHaveBeenCalled();
	});

	it('disconnect closes cleanly and does not reconnect', async () => {
		vi.useFakeTimers();
		const realtime = await freshRealtime();
		await realtime.connect();
		const ws = lastSocket();
		ws.open();
		realtime.disconnect();
		expect(ws.closedWith).toEqual([1000, 'client disconnect']);
		expect(realtime.connected).toBe(false);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(FakeWebSocket.instances).toHaveLength(1);
	});

	it('a socket let go of by disconnect does not mark its replacement as down when it finally closes', async () => {
		const realtime = await freshRealtime();
		await realtime.connect();
		const old = lastSocket();
		old.open();
		// A browser fires onclose some time after close(); meanwhile the user signs back in.
		old.close = function (code?: number, reason?: string) {
			this.closedWith = [code, reason];
			this.readyState = FakeWebSocket.CLOSING;
		};
		realtime.disconnect();
		await realtime.connect();
		lastSocket().open();
		expect(realtime.connected).toBe(true);

		old.drop();
		expect(realtime.connected).toBe(true);
		expect(FakeWebSocket.instances).toHaveLength(2);
	});

	it('disconnect cancels a pending reconnect', async () => {
		vi.useFakeTimers();
		const realtime = await freshRealtime();
		await realtime.connect();
		lastSocket().drop();
		realtime.disconnect();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(FakeWebSocket.instances).toHaveLength(1);
	});
});

describe('realtime: messages', () => {
	async function connected() {
		const realtime = await freshRealtime();
		await realtime.connect();
		lastSocket().open();
		return realtime;
	}

	it('routes each delta type to its store', async () => {
		await connected();
		const ws = lastSocket();
		const deltas = {
			'mail.delta': h.mail,
			'chat.delta': h.chat,
			'calendar.delta': h.calendar,
			'drive.delta': h.drive,
			'presence.delta': h.presence,
			'notification.delta': h.notificationDelta,
			'notification.ack': h.notificationAck
		};
		for (const [type, handler] of Object.entries(deltas)) {
			ws.receive(JSON.stringify({ type, id: type }));
			await vi.waitFor(() => expect(handler).toHaveBeenCalledTimes(1));
		}
		expect(h.mail).toHaveBeenCalledWith({ type: 'mail.delta', id: 'mail.delta' });
		expect(h.notificationAck).toHaveBeenCalledWith({
			type: 'notification.ack',
			id: 'notification.ack'
		});
	});

	it('hands mail delivered to the own mailbox to the calendar processor, and nothing else', async () => {
		await connected();
		const ws = lastSocket();
		ws.receive(JSON.stringify({ type: 'mail.delta', eventType: 'mail.delivered', emailId: 'e1' }));
		await vi.waitFor(() =>
			expect(h.processDeliveredEmail).toHaveBeenCalledWith('e1', 'me@faral.test')
		);

		h.processDeliveredEmail.mockClear();
		const others = [
			{ eventType: 'mail.delivered', emailId: 'e2', accountId: 'shared-1' },
			{ eventType: 'mail.delivered', emailId: '<abc@host>' },
			{ eventType: 'mail.delivered' },
			{ eventType: 'mail.updated', emailId: 'e3' }
		];
		for (const [i, other] of others.entries()) {
			ws.receive(JSON.stringify({ type: 'mail.delta', ...other }));
			await vi.waitFor(() => expect(h.mail).toHaveBeenCalledTimes(i + 2));
		}
		expect(h.processDeliveredEmail).not.toHaveBeenCalled();
	});

	it('decodes binary frames', async () => {
		await connected();
		const ws = lastSocket();
		const frame = (n: number) => JSON.stringify({ type: 'mail.delta', n });
		const bytes = new TextEncoder().encode(frame(1));
		const buffer = new ArrayBuffer(bytes.length);
		new Uint8Array(buffer).set(bytes);
		ws.receive(buffer); // what binaryType "arraybuffer" delivers
		await vi.waitFor(() => expect(h.mail).toHaveBeenCalledTimes(1));
		ws.receive(new TextEncoder().encode(frame(2))); // typed array view
		await vi.waitFor(() => expect(h.mail).toHaveBeenCalledTimes(2));
		ws.receive(new Blob([frame(3)]));
		await vi.waitFor(() => expect(h.mail).toHaveBeenCalledTimes(3));
		expect(h.mail.mock.calls.map((c) => (c[0] as { n: number }).n)).toEqual([1, 2, 3]);
	});

	it('ignores malformed, unknown and undecodable messages without dropping the connection', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const realtime = await connected();
		const ws = lastSocket();
		ws.receive('not json');
		ws.receive(JSON.stringify({ type: 'something.else' }));
		ws.receive(42);
		ws.receive(JSON.stringify(null));
		await new Promise((r) => setTimeout(r, 10));
		for (const handler of [
			h.mail,
			h.chat,
			h.calendar,
			h.drive,
			h.presence,
			h.notificationDelta,
			h.notificationAck
		]) {
			expect(handler).not.toHaveBeenCalled();
		}
		expect(realtime.connected).toBe(true);
		expect(warn).toHaveBeenCalled();
	});
});

describe('realtime: notification acks', () => {
	it('sends an ack over the open socket', async () => {
		const realtime = await freshRealtime();
		await realtime.connect();
		lastSocket().open();
		realtime.sendNotificationAck('n-1', 'dismiss');
		expect(lastSocket().sent.map((s) => JSON.parse(s))).toEqual([
			{ type: 'notification.ack', notification_id: 'n-1', action: 'dismiss' }
		]);
	});

	it('drops the ack when there is no open socket', async () => {
		const realtime = await freshRealtime();
		realtime.sendNotificationAck('n-1', 'read'); // never connected
		await realtime.connect();
		realtime.sendNotificationAck('n-2', 'read'); // still connecting
		expect(lastSocket().sent).toEqual([]);
	});

	it('swallows a failing send', async () => {
		const realtime = await freshRealtime();
		await realtime.connect();
		const ws = lastSocket();
		ws.open();
		ws.send = () => {
			throw new Error('socket gone');
		};
		expect(() => realtime.sendNotificationAck('n-3', 'click')).not.toThrow();
	});
});

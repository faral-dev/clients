import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
const h = vi.hoisted(() => ({
	roomType: 'dm',
	setKey: vi.fn(),
	key: vi.fn(),
	enable: vi.fn(),
	connect: vi.fn(),
	publish: vi.fn(),
	camera: vi.fn(),
	microphone: vi.fn(),
	disconnect: vi.fn(),
	terminate: vi.fn()
}));
vi.mock('$lib/stores/call.svelte.js', () => ({
	callStore: {
		get activeCall() {
			return {
				status: 'connected',
				callId: 'call',
				roomType: h.roomType,
				dmId: 'dm',
				channelId: 'channel'
			};
		}
	}
}));
vi.mock('$lib/stores/chat.svelte.js', () => ({ chat: { clearCallChatThread: vi.fn() } }));
vi.mock('$lib/stores/auth.svelte.js', () => ({ auth: { user: null } }));
vi.mock('$lib/api/calls.js', () => ({
	getCallToken: vi.fn(async () => ({ token: 'token', url: 'url' })),
	getChannelCallToken: vi.fn(async () => ({ token: 'token', url: 'url' }))
}));
vi.mock('$lib/crypto/chat-crypto.js', () => ({ getConversationKeyRaw: h.key }));
vi.mock('livekit-client/e2ee-worker?worker', () => ({
	default: class {
		terminate = h.terminate;
	}
}));
vi.mock('./CallChatPanel.svelte', () => ({ default: () => {} }));
vi.mock('$lib/components/Avatar.svelte', () => ({ default: () => {} }));
vi.mock('livekit-client', () => ({
	RoomEvent: {},
	Track: { Kind: { Video: 'video', Audio: 'audio' } },
	ExternalE2EEKeyProvider: class {
		setKey = h.setKey;
	},
	Room: class {
		on() {}
		setE2EEEnabled = h.enable;
		connect = h.connect;
		disconnect = h.disconnect;
		remoteParticipants = new Map();
		localParticipant = {
			on() {},
			enableCameraAndMicrophone: h.publish,
			setCameraEnabled: h.camera,
			setMicrophoneEnabled: h.microphone
		};
	}
}));
import CallView from './CallView.svelte';
let component: ReturnType<typeof mount>;
beforeEach(() => {
	vi.resetAllMocks();
	h.roomType = 'dm';
	h.key.mockResolvedValue(new Uint8Array(32));
	h.setKey.mockResolvedValue(undefined);
	h.enable.mockResolvedValue(undefined);
	h.connect.mockResolvedValue(undefined);
	h.publish.mockResolvedValue(undefined);
	h.disconnect.mockResolvedValue(undefined);
	vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
	await unmount(component);
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});
it.each(['dm', 'channel'])(
	'enables encryption before connecting and publishing a %s call',
	async (type) => {
		h.roomType = type;
		component = mount(CallView, { target: document.body });
		await vi.waitFor(() => expect(h.publish).toHaveBeenCalledOnce());
		expect(h.key).toHaveBeenCalledWith(type);
		expect(h.enable).toHaveBeenCalledWith(true);
		expect(h.setKey.mock.invocationCallOrder[0]).toBeLessThan(h.enable.mock.invocationCallOrder[0]);
		expect(h.enable.mock.invocationCallOrder[0]).toBeLessThan(
			h.connect.mock.invocationCallOrder[0]
		);
		expect(h.connect.mock.invocationCallOrder[0]).toBeLessThan(
			h.publish.mock.invocationCallOrder[0]
		);
	}
);
it('waits for encryption to finish enabling before connecting', async () => {
	let ready!: () => void;
	h.enable.mockReturnValue(
		new Promise<void>((resolve) => {
			ready = resolve;
		})
	);
	component = mount(CallView, { target: document.body });
	await vi.waitFor(() => expect(h.enable).toHaveBeenCalledOnce());
	expect(h.connect).not.toHaveBeenCalled();
	expect(h.publish).not.toHaveBeenCalled();
	ready();
	await vi.waitFor(() => expect(h.publish).toHaveBeenCalledOnce());
});
it.each(['key', 'setKey', 'enable'] as const)('publishes no media when %s fails', async (step) => {
	h[step].mockRejectedValue(new Error('Encryption unavailable'));
	component = mount(CallView, { target: document.body });
	await vi.waitFor(() =>
		expect(document.querySelector('[role="alert"]')?.textContent).toContain(
			'Unable to start an encrypted call'
		)
	);
	expect(h.connect).not.toHaveBeenCalled();
	expect(h.publish).not.toHaveBeenCalled();
	expect(h.camera).not.toHaveBeenCalled();
	expect(h.microphone).not.toHaveBeenCalled();
	if (step === 'enable') {
		expect(h.disconnect).toHaveBeenCalled();
		expect(h.terminate).toHaveBeenCalled();
	}
});

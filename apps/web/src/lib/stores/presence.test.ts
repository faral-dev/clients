import { beforeEach, describe, expect, it, vi } from 'vitest';

const get = vi.hoisted(() => vi.fn());
vi.mock('$lib/api/client.js', () => ({ api: { get } }));

import { presence } from './presence.svelte.js';

describe('presence store', () => {
	beforeEach(() => {
		get.mockReset();
		presence.reset();
	});

	it('loads who is online, case-insensitively', async () => {
		get.mockResolvedValue(['Alice@Faral.io', 'bob@faral.io']);
		await presence.loadInitial();
		expect(get).toHaveBeenCalledWith('/chat/presence');
		expect(presence.isOnline('alice@faral.io')).toBe(true);
		expect(presence.isOnline('BOB@faral.io')).toBe(true);
		expect(presence.isOnline('carol@faral.io')).toBe(false);
		expect(presence.onlineCount).toBe(2);
	});

	it('treats a failed load as nobody online rather than keeping stale state', async () => {
		get.mockResolvedValue(['alice@faral.io']);
		await presence.loadInitial();
		get.mockRejectedValue(new Error('offline'));
		await presence.loadInitial();
		expect(presence.onlineCount).toBe(0);
		expect(presence.isOnline('alice@faral.io')).toBe(false);
	});

	it('applies online and offline deltas', () => {
		presence.handleWsDelta({ email: 'Carol@Faral.io', status: 'online' });
		expect(presence.isOnline('carol@faral.io')).toBe(true);
		presence.handleWsDelta({ email: 'carol@faral.io', status: 'online' });
		expect(presence.onlineCount).toBe(1);
		presence.handleWsDelta({ email: 'carol@faral.io', status: 'offline' });
		expect(presence.isOnline('carol@faral.io')).toBe(false);
	});

	it('ignores deltas missing an email or a status', () => {
		presence.handleWsDelta({ status: 'online' });
		presence.handleWsDelta({ email: 'dave@faral.io' });
		expect(presence.onlineCount).toBe(0);
	});
});

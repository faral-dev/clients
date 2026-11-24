// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	getChannelMembers: vi.fn(),
	mount: vi.fn((_c: unknown, opts: { target: HTMLElement; props: Record<string, unknown> }) => ({
		opts
	})),
	unmount: vi.fn()
}));

vi.mock('$lib/api/chat.js', () => ({ getChannelMembers: h.getChannelMembers }));
vi.mock('$lib/components/MentionList.svelte', () => ({ default: 'MentionList' }));
vi.mock('svelte', () => ({ mount: h.mount, unmount: h.unmount }));

import {
	createMentionSuggestion,
	type MentionContext,
	type MentionItem
} from './mention-suggestion.js';

const MEMBERS = [
	{ user_id: 'u1', name: 'Alice Archer', email: 'alice@faral.io', role: 'owner', status: 'active' },
	{ user_id: 'u2', name: 'Bob Baker', email: 'bob@faral.io', role: 'member', status: 'active' },
	{ user_id: 'u3', name: '', email: 'carol@faral.io', role: 'member', status: 'active' },
	{ user_id: 'u4', name: 'Dan', email: 'dan@faral.io', role: 'member', status: 'active' },
	{ user_id: 'u5', name: 'Eve', email: 'eve@faral.io', role: 'member', status: 'active' },
	{ user_id: 'u6', name: 'Fay', email: 'fay@faral.io', role: 'member', status: 'active' },
	{ user_id: 'u7', name: 'Gus', email: 'gus@faral.io', role: 'member', status: 'active' }
];

function itemsFor(ctx: MentionContext, query: string) {
	const s = createMentionSuggestion(() => ctx);
	return s.items!({ query, editor: undefined as never });
}

describe('mention suggestions', () => {
	let channel = 0;
	const nextChannel = () => `chan-${++channel}`;

	beforeEach(() => {
		h.getChannelMembers.mockReset();
		h.getChannelMembers.mockResolvedValue(MEMBERS);
	});

	it('offers channel members matching the query by name or address, never yourself', async () => {
		const ctx: MentionContext = {
			selectedId: nextChannel(),
			selectedType: 'channel',
			currentUserEmail: 'alice@faral.io'
		};
		expect(await itemsFor(ctx, 'ba')).toEqual([
			{ id: 'u2', label: 'Bob Baker', name: 'Bob Baker', email: 'bob@faral.io' }
		]);
		expect(await itemsFor(ctx, 'CAROL')).toEqual([
			{ id: 'u3', label: 'carol@faral.io', name: '', email: 'carol@faral.io' }
		]);
		expect(await itemsFor(ctx, 'alice')).toEqual([]);
	});

	it('shows at most five', async () => {
		const ctx: MentionContext = {
			selectedId: nextChannel(),
			selectedType: 'channel',
			currentUserEmail: 'nobody@faral.io'
		};
		expect(await itemsFor(ctx, '')).toHaveLength(5);
	});

	it('fetches a channel’s members once and reuses them while typing', async () => {
		const ctx: MentionContext = { selectedId: nextChannel(), selectedType: 'channel' };
		await itemsFor(ctx, 'a');
		await itemsFor(ctx, 'al');
		await itemsFor(ctx, 'ali');
		expect(h.getChannelMembers).toHaveBeenCalledTimes(1);
		expect(h.getChannelMembers).toHaveBeenCalledWith(ctx.selectedId);
	});

	it('refetches once the cache is stale', async () => {
		vi.useFakeTimers();
		try {
			const ctx: MentionContext = { selectedId: nextChannel(), selectedType: 'channel' };
			await itemsFor(ctx, 'a');
			vi.advanceTimersByTime(31_000);
			await itemsFor(ctx, 'a');
			expect(h.getChannelMembers).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('offers nothing when the member list cannot be loaded', async () => {
		h.getChannelMembers.mockRejectedValue(new Error('403'));
		expect(await itemsFor({ selectedId: nextChannel(), selectedType: 'channel' }, 'a')).toEqual([]);
	});

	it('offers the other person in a DM', async () => {
		const ctx: MentionContext = {
			selectedId: 'dm-1',
			selectedType: 'dm',
			dmOtherName: 'Bob Baker',
			dmOtherEmail: 'bob@faral.io'
		};
		const bob = {
			id: 'bob@faral.io',
			label: 'Bob Baker',
			name: 'Bob Baker',
			email: 'bob@faral.io'
		};
		expect(await itemsFor(ctx, '')).toEqual([bob]);
		expect(await itemsFor(ctx, 'bak')).toEqual([bob]);
		expect(await itemsFor(ctx, 'faral.io')).toEqual([bob]);
		expect(await itemsFor(ctx, 'zed')).toEqual([]);
		expect(await itemsFor({ ...ctx, dmOtherName: undefined }, '')).toEqual([
			{ id: 'bob@faral.io', label: 'bob@faral.io', name: 'bob@faral.io', email: 'bob@faral.io' }
		]);
		expect(await itemsFor({ ...ctx, dmOtherEmail: undefined }, '')).toEqual([]);
	});

	it('offers nothing with no conversation open', async () => {
		expect(await itemsFor({ selectedId: null, selectedType: null }, '')).toEqual([]);
		expect(await itemsFor({ selectedId: null, selectedType: 'channel' }, '')).toEqual([]);
	});
});

describe('mention popup', () => {
	const items: MentionItem[] = [
		{ id: 'u1', label: 'Alice', name: 'Alice', email: 'a@x' },
		{ id: 'u2', label: 'Bob', name: 'Bob', email: 'b@x' },
		{ id: 'u3', label: 'Carol', name: 'Carol', email: 'c@x' }
	];

	function key(k: string) {
		return { event: new KeyboardEvent('keydown', { key: k }) } as never;
	}

	function lastProps() {
		return h.mount.mock.calls.at(-1)![1].props as {
			items: MentionItem[];
			selectedIndex: number;
			command: (i: MentionItem) => void;
		};
	}

	beforeEach(() => {
		h.mount.mockClear();
		h.unmount.mockClear();
	});
	afterEach(() => {
		document.body.innerHTML = '';
	});

	async function open(command = vi.fn()) {
		const mod = await import('./mention-suggestion.js');
		const r = createMentionSuggestion(() => ({ selectedId: null, selectedType: null })).render!();
		r.onStart!({ items, command, clientRect: () => new DOMRect(40, 200, 10, 16) } as never);
		return { r, command, mod };
	}

	it('opens a positioned popup above the caret and marks itself active', async () => {
		const { mod } = await open();
		expect(mod.mentionSuggestionActive).toBe(true);
		const popup = h.mount.mock.calls[0][1].target as HTMLDivElement;
		expect(popup.parentElement).toBe(document.body);
		expect(popup.style.left).toBe('40px');
		expect(popup.style.top).toBe('196px');
		expect(lastProps().items).toEqual(items);
		expect(lastProps().selectedIndex).toBe(0);
	});

	it('moves the selection with the arrow keys, wrapping around', async () => {
		const { r } = await open();
		expect(r.onKeyDown!(key('ArrowUp'))).toBe(true);
		expect(lastProps().selectedIndex).toBe(2);
		expect(r.onKeyDown!(key('ArrowDown'))).toBe(true);
		expect(lastProps().selectedIndex).toBe(0);
		expect(r.onKeyDown!(key('ArrowDown'))).toBe(true);
		expect(lastProps().selectedIndex).toBe(1);
		expect(h.unmount).toHaveBeenCalled();
	});

	it('inserts the selected person on Enter, and from a click in the list', async () => {
		const { r, command } = await open();
		r.onKeyDown!(key('ArrowDown'));
		expect(r.onKeyDown!(key('Enter'))).toBe(true);
		expect(command).toHaveBeenCalledWith(items[1]);
		lastProps().command(items[2]);
		expect(command).toHaveBeenLastCalledWith(items[2]);
	});

	it('swallows Escape, and leaves other keys to the editor', async () => {
		const { r } = await open();
		expect(r.onKeyDown!(key('Escape'))).toBe(true);
		expect(r.onKeyDown!(key('a'))).toBe(false);
	});

	it('updates with new results and resets the selection', async () => {
		const { r } = await open();
		r.onKeyDown!(key('ArrowDown'));
		const command = vi.fn();
		r.onUpdate!({ items: items.slice(0, 1), command, clientRect: () => null } as never);
		expect(lastProps().items).toEqual(items.slice(0, 1));
		expect(lastProps().selectedIndex).toBe(0);
		r.onUpdate!({ items: [], command } as never);
		expect(r.onKeyDown!(key('ArrowDown'))).toBe(false);
		expect(r.onKeyDown!(key('Enter'))).toBe(false);
	});

	it('removes the popup on exit', async () => {
		const { r, mod } = await open();
		r.onExit!({} as never);
		expect(mod.mentionSuggestionActive).toBe(false);
		expect(document.body.children).toHaveLength(0);
		expect(h.unmount).toHaveBeenCalled();
		// Exiting twice, or updating after exit, is harmless.
		r.onExit!({} as never);
		r.onUpdate!({ items, command: vi.fn() } as never);
	});
});

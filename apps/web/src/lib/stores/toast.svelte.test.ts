import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

async function freshToast() {
	vi.resetModules();
	return (await import('./toast.svelte.js')).toast;
}

describe('toast store', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it('shows each intent with its type and removes it after its duration', async () => {
		const toast = await freshToast();
		const cases: Array<[() => number, string, number]> = [
			[() => toast.success('Saved'), 'success', 3000],
			[() => toast.error('Failed'), 'error', 5000],
			[() => toast.warning('Careful'), 'warning', 4000],
			[() => toast.info('FYI'), 'info', 3000]
		];
		for (const [show, type, duration] of cases) {
			const id = show();
			const item = toast.items.find((t) => t.id === id);
			expect(item?.type).toBe(type);
			expect(item?.action).toBeUndefined();

			vi.advanceTimersByTime(duration - 1);
			expect(toast.items.some((t) => t.id === id)).toBe(true);
			vi.advanceTimersByTime(1);
			expect(toast.items.some((t) => t.id === id)).toBe(false);
		}
	});

	it('attaches the labelled action for undo, notification and incoming call', async () => {
		const toast = await freshToast();
		const handler = vi.fn();

		const undo = toast.undo('Deleted', handler);
		const note = toast.notification('New mail', handler);
		const call = toast.incomingCall('Bob is calling', handler);

		const byId = (id: number) => toast.items.find((t) => t.id === id)!;
		expect(byId(undo).action?.label).toBe('Undo');
		expect(byId(note).action?.label).toBe('Open');
		expect(byId(call).action?.label).toBe('Answer');
		expect(byId(call).type).toBe('warning');

		byId(note).action!.handler();
		expect(handler).toHaveBeenCalledTimes(1);

		// The undo window is 7s, a notification stays 8s and a ringing call 15s.
		vi.advanceTimersByTime(7000);
		expect(toast.items.map((t) => t.id)).toEqual([note, call]);
		vi.advanceTimersByTime(1000);
		expect(toast.items.map((t) => t.id)).toEqual([call]);
		vi.advanceTimersByTime(7000);
		expect(toast.items).toEqual([]);
	});

	it('keeps only the three newest toasts', async () => {
		const toast = await freshToast();
		const ids = ['a', 'b', 'c', 'd'].map((m) => toast.info(m));
		expect(toast.items.map((t) => t.message)).toEqual(['b', 'c', 'd']);
		expect(new Set(ids).size).toBe(4);
	});

	it('dismisses a toast early, and dismissing twice or an unknown id is harmless', async () => {
		const toast = await freshToast();
		const keep = toast.info('keep');
		const drop = toast.error('drop');
		toast.dismiss(drop);
		expect(toast.items.map((t) => t.id)).toEqual([keep]);
		toast.dismiss(drop);
		toast.dismiss(9999);
		expect(toast.items.map((t) => t.id)).toEqual([keep]);
		// The pending auto-dismiss of the removed toast does not touch the others.
		vi.advanceTimersByTime(3000);
		expect(toast.items).toEqual([]);
	});
});

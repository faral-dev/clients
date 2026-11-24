import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from './toast.svelte.js';

/**
 * Toasts are how an admin learns that an action failed. An error that vanishes as fast as a
 * success message is easy to miss, so errors and warnings stay up longer.
 */

beforeEach(() => {
	vi.useFakeTimers();
	for (const t of toast.items) toast.dismiss(t.id);
});
afterEach(() => vi.useRealTimers());

describe('toast', () => {
	it('shows each message with its type, oldest first', () => {
		toast.success('Saved');
		toast.error('Could not save');
		toast.warning('Domain not verified');
		toast.info('Invite sent');

		expect(toast.items.map((t) => [t.type, t.message])).toEqual([
			['success', 'Saved'],
			['error', 'Could not save'],
			['warning', 'Domain not verified'],
			['info', 'Invite sent']
		]);
		expect(new Set(toast.items.map((t) => t.id)).size).toBe(4);
	});

	it('keeps errors up longer than warnings, and warnings longer than successes', () => {
		toast.success('Saved');
		toast.info('Heads up');
		toast.warning('Careful');
		toast.error('Failed');

		vi.advanceTimersByTime(3000);
		expect(toast.items.map((t) => t.message)).toEqual(['Careful', 'Failed']);

		vi.advanceTimersByTime(1000);
		expect(toast.items.map((t) => t.message)).toEqual(['Failed']);

		vi.advanceTimersByTime(1000);
		expect(toast.items).toEqual([]);
	});

	it('dismisses only the toast it is asked to', () => {
		toast.error('First');
		toast.error('Second');
		const [first] = toast.items;

		toast.dismiss(first.id);

		expect(toast.items.map((t) => t.message)).toEqual(['Second']);
		// Its timer firing later is harmless.
		vi.advanceTimersByTime(5000);
		expect(toast.items).toEqual([]);
	});
});

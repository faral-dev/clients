// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import Toast from './Toast.svelte';
import { toast } from '$lib/stores/toast.svelte.js';

// The toasts are the only sign that an action in the portal worked or failed.

let component: ReturnType<typeof mount> | undefined;

beforeEach(() => {
	vi.useFakeTimers();
	for (const item of toast.items) toast.dismiss(item.id);
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	vi.useRealTimers();
});

it('shows nothing while there is no message', () => {
	component = mount(Toast, { target: document.body });
	expect(document.body.textContent?.trim()).toBe('');
});

it('shows each message in the colour of its kind, and removes it when its time is over', () => {
	component = mount(Toast, { target: document.body });
	toast.success('Saved');
	toast.error('Could not save');
	flushSync();

	const shown = [...document.querySelectorAll<HTMLElement>('.fixed > div')];
	expect(shown.map((el) => el.textContent?.trim())).toEqual(['Saved', 'Could not save']);
	expect(shown[0].getAttribute('style')).toContain('var(--color-success)');
	expect(shown[1].getAttribute('style')).toContain('var(--color-danger)');

	// A success goes after 3 seconds; an error stays for 5.
	vi.advanceTimersByTime(3000);
	flushSync();
	expect(
		[...document.querySelectorAll('.fixed > div')].map((el) => el.textContent?.trim())
	).toEqual(['Could not save']);
	vi.advanceTimersByTime(2000);
	flushSync();
	expect(document.querySelector('.fixed')).toBeNull();
});

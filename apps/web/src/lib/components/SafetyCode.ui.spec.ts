import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

// The safety code under a person's address: never shown unasked, nothing looked up until
// someone chooses to look, and plain words when they do.

const h = vi.hoisted(() => ({ safetyCodeFor: vi.fn(), mark: vi.fn() }));
vi.mock('$lib/kms/key-trust.js', () => ({
	safetyCodeFor: h.safetyCodeFor,
	markSafetyCodeChecked: h.mark
}));

import SafetyCode from './SafetyCode.svelte';

let component: ReturnType<typeof mount> | undefined;
const link = () =>
	[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Safety code')!;
const text = () => document.body.textContent?.replace(/\s+/g, ' ') ?? '';

beforeEach(() => {
	h.safetyCodeFor.mockReset();
	h.mark.mockReset();
	component = mount(SafetyCode, { target: document.body, props: { email: 'anna@faral.io' } });
	flushSync();
});
afterEach(async () => {
	if (component) await unmount(component);
	document.body.innerHTML = '';
});

it('shows only a small link, and looks nothing up, until it is used', () => {
	expect(link().getAttribute('aria-expanded')).toBe('false');
	expect(document.querySelector('[role="region"]')).toBeNull();
	expect(h.safetyCodeFor).not.toHaveBeenCalled();
});

it('shows the code with what to do with it, in plain words', async () => {
	h.safetyCodeFor.mockResolvedValue({
		status: 'known',
		code: '41170 75863 06074 02363 63511 45693'
	});
	link().click();
	await vi.waitFor(() => expect(text()).toContain('41170 75863 06074 02363 63511 45693'));

	expect(link().getAttribute('aria-expanded')).toBe('true');
	expect(document.querySelector('[role="region"]')!.getAttribute('aria-label')).toBe(
		'Safety code for anna@faral.io'
	);
	expect(text()).toContain('If it is the same as this one, you are really connected to each other');
	expect(text()).toContain('in person or by phone');
	expect(text()).not.toMatch(/fingerprint|certif|Master key|PGP|public key/i);
	expect(text()).not.toContain('looks different');

	// Closing and opening again does not look it up a second time.
	link().click();
	flushSync();
	expect(document.querySelector('[role="region"]')).toBeNull();
	link().click();
	flushSync();
	expect(h.safetyCodeFor).toHaveBeenCalledTimes(1);
});

it('says so when the account looks different from last time', async () => {
	h.safetyCodeFor.mockResolvedValue({
		status: 'changed',
		code: '00000 11111 22222 33333 44444 55555'
	});
	link().click();
	await vi.waitFor(() => expect(text()).toContain('00000 11111'));
	expect(text()).toContain('This account looks different from the last time you were in touch');
});

it('explains when there is no code, and when it could not be looked up', async () => {
	h.safetyCodeFor.mockResolvedValue({ status: 'none' });
	link().click();
	await vi.waitFor(() => expect(text()).toContain('There is no safety code for this address'));
	expect(text()).toContain('people who do not use Faral');
});

it('says when the lookup failed', async () => {
	h.safetyCodeFor.mockRejectedValue(new Error('offline'));
	link().click();
	await vi.waitFor(() => expect(text()).toContain('could not be looked up right now'));
});

// Comparing is only worth something when the app remembers it. Saying so is one button; the
// app then shows that it was done instead of asking again.
it('remembers a comparison when the person says the codes were the same', async () => {
	h.safetyCodeFor.mockResolvedValue({
		status: 'new',
		code: '41170 75863 06074 02363 63511 45693',
		fingerprint: 'abc',
		checked: false
	});
	h.mark.mockResolvedValue(undefined);
	link().click();
	await vi.waitFor(() => expect(text()).toContain('41170 75863'));
	const confirm = () =>
		[...document.querySelectorAll('button')].find((b) =>
			b.textContent?.includes('We compared it and it is the same')
		);
	expect(text()).not.toContain('You compared this code');

	confirm()!.click();
	await vi.waitFor(() =>
		expect(text()).toContain('You compared this code with anna@faral.io and it was the same.')
	);
	expect(h.mark).toHaveBeenCalledWith('anna@faral.io', 'abc');
	expect(confirm()).toBeUndefined();
	expect(text()).not.toMatch(/fingerprint|certif|Master key|PGP|public key/i);
});

it('shows a comparison that was made before, and does not ask again', async () => {
	h.safetyCodeFor.mockResolvedValue({
		status: 'known',
		code: '41170 75863 06074 02363 63511 45693',
		fingerprint: 'abc',
		checked: true
	});
	link().click();
	await vi.waitFor(() =>
		expect(text()).toContain('You compared this code with anna@faral.io and it was the same.')
	);
	expect(
		[...document.querySelectorAll('button')].some((b) => b.textContent?.includes('We compared it'))
	).toBe(false);
});

it('says so when the comparison could not be saved, and keeps the button', async () => {
	h.safetyCodeFor.mockResolvedValue({
		status: 'known',
		code: '41170 75863 06074 02363 63511 45693',
		fingerprint: 'abc',
		checked: false
	});
	h.mark.mockRejectedValue(new Error('offline'));
	link().click();
	await vi.waitFor(() => expect(text()).toContain('41170 75863'));
	[...document.querySelectorAll('button')]
		.find((b) => b.textContent?.includes('We compared it'))!
		.click();
	await vi.waitFor(() =>
		expect(document.querySelector('[role="alert"]')?.textContent).toContain('could not be saved')
	);
	expect(text()).not.toContain('You compared this code');
});

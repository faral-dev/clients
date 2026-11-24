// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import KeyTrustNotice from '@faral/ui/KeyTrustNotice.svelte';

// The quiet notice for a refused key, shared by the mail app and the admin portal: one
// sentence in a bar that takes no focus, and the explanation in a modal dialog one click away.

let component: ReturnType<typeof mount> | undefined;
const button = (text: string) =>
	[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
const dialog = () => document.querySelector('dialog') as HTMLDialogElement;

beforeEach(() => {
	HTMLDialogElement.prototype.showModal = function () {
		this.setAttribute('open', '');
	};
	HTMLDialogElement.prototype.close = function () {
		this.removeAttribute('open');
	};
});
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

const base = {
	summary: "Couldn't use anna@acme.test's account. It looks different from last time.",
	title: 'Check with anna@acme.test before you continue',
	paragraphs: ['Faral remembers the people you share with.', 'Nothing was sent or shared.']
};

it('shows one sentence in a status bar and keeps the explanation closed', () => {
	component = mount(KeyTrustNotice, {
		target: document.body,
		props: { ...base, ondismiss: vi.fn() }
	});
	flushSync();
	const bar = document.querySelector('[role="status"]')!;
	expect(bar.textContent).toContain('It looks different from last time.');
	expect(bar.getAttribute('aria-live')).toBe('polite');
	expect(dialog().hasAttribute('open')).toBe(false);
	expect(button('What does this mean?')).toBeDefined();
});

it('opens the explanation in a labelled modal dialog and closes it again', async () => {
	component = mount(KeyTrustNotice, {
		target: document.body,
		props: { ...base, ondismiss: vi.fn() }
	});
	flushSync();
	const link = button('What does this mean?')!;
	link.focus();
	link.click();

	expect(dialog().hasAttribute('open')).toBe(true);
	expect(dialog().getAttribute('aria-modal')).toBe('true');
	const title = document.getElementById(dialog().getAttribute('aria-labelledby')!)!;
	expect(title.textContent).toBe('Check with anna@acme.test before you continue');
	const text = document.getElementById(dialog().getAttribute('aria-describedby')!)!;
	expect([...text.querySelectorAll('p')].map((p) => p.textContent)).toEqual(base.paragraphs);
	// Nothing to accept unless the caller offers it.
	expect(dialog().querySelectorAll('button')).toHaveLength(1);

	button('Close')!.click();
	expect(dialog().hasAttribute('open')).toBe(false);
	expect(document.activeElement).toBe(link);

	// Escape closes it too, and a click on the backdrop.
	link.click();
	dialog().dispatchEvent(new Event('cancel', { cancelable: true }));
	expect(dialog().hasAttribute('open')).toBe(false);
	link.click();
	dialog().dispatchEvent(new MouseEvent('click', { bubbles: true }));
	expect(dialog().hasAttribute('open')).toBe(false);
});

it('offers to trust the person again only when asked to, and Tab stays inside', () => {
	const ontrustagain = vi.fn();
	component = mount(KeyTrustNotice, {
		target: document.body,
		props: { ...base, trustAgainLabel: 'They confirmed it', ontrustagain, ondismiss: vi.fn() }
	});
	flushSync();
	button('What does this mean?')!.click();
	const [close, trust] = [...dialog().querySelectorAll('button')];
	expect(trust.textContent?.trim()).toBe('They confirmed it');

	trust.focus();
	const forward = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
	trust.dispatchEvent(forward);
	expect(forward.defaultPrevented).toBe(true);
	expect(document.activeElement).toBe(close);
	const back = new KeyboardEvent('keydown', {
		key: 'Tab',
		shiftKey: true,
		bubbles: true,
		cancelable: true
	});
	close.dispatchEvent(back);
	expect(document.activeElement).toBe(trust);
	// Other keys are left alone.
	const other = new KeyboardEvent('keydown', { key: 'a', bubbles: true, cancelable: true });
	trust.dispatchEvent(other);
	expect(other.defaultPrevented).toBe(false);

	trust.click();
	expect(ontrustagain).toHaveBeenCalledTimes(1);
	expect(dialog().hasAttribute('open')).toBe(false);
});

it('can be dismissed from the bar', () => {
	const ondismiss = vi.fn();
	component = mount(KeyTrustNotice, { target: document.body, props: { ...base, ondismiss } });
	flushSync();
	(document.querySelector('[aria-label="Dismiss"]') as HTMLButtonElement).click();
	expect(ondismiss).toHaveBeenCalledTimes(1);
});

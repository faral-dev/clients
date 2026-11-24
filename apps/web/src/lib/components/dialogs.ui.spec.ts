import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
import InputDialog from '@faral/ui/InputDialog.svelte';

// The app's own dialogs replace confirm() and prompt(): modal, labelled, Escape cancels, and
// focus goes back to what opened them. jsdom has no modal dialogs, so open/close only toggle the
// attribute here; the behaviour around them is what these hold.

let component: ReturnType<typeof mount> | undefined;
let trigger: HTMLButtonElement;

beforeEach(() => {
	HTMLDialogElement.prototype.showModal = function () {
		this.setAttribute('open', '');
	};
	HTMLDialogElement.prototype.close = function () {
		this.removeAttribute('open');
	};
	trigger = document.createElement('button');
	document.body.append(trigger);
	trigger.focus();
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

const field = () => document.querySelector('dialog input') as HTMLInputElement;
const buttonNamed = (name: string) =>
	[...document.querySelectorAll('dialog button')].find(
		(b) => b.textContent?.trim() === name
	) as HTMLButtonElement;
const type = (value: string) => {
	field().value = value;
	field().dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
};

it('InputDialog is labelled, starts with the given value, and submits the trimmed value', () => {
	const onconfirm = vi.fn();
	component = mount(InputDialog, {
		target: document.body,
		props: { title: 'Link', label: 'Address', value: 'https://old.test', onconfirm }
	});
	flushSync();
	const dialog = document.querySelector('dialog')!;
	expect(dialog.getAttribute('role')).toBe('dialog');
	expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe(
		'Link'
	);
	expect(field().labels?.[0]?.textContent).toBe('Address');
	expect(field().value).toBe('https://old.test');

	type('  https://new.test  ');
	field().dispatchEvent(
		new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
	);
	expect(onconfirm).toHaveBeenCalledWith('https://new.test');
});

it('InputDialog shows the validation message and does not submit an invalid value', () => {
	const onconfirm = vi.fn();
	component = mount(InputDialog, {
		target: document.body,
		props: {
			title: 'Link',
			label: 'Address',
			validate: (v: string) => (v.startsWith('https://') ? null : 'Use https.'),
			onconfirm
		}
	});
	flushSync();
	type('javascript:alert(1)');
	buttonNamed('OK').click();
	flushSync();
	expect(onconfirm).not.toHaveBeenCalled();
	expect(document.querySelector('[role="alert"]')?.textContent).toBe('Use https.');
	expect(field().getAttribute('aria-invalid')).toBe('true');
});

it('InputDialog refuses an empty value when there is no validator', () => {
	const onconfirm = vi.fn();
	component = mount(InputDialog, {
		target: document.body,
		props: { title: 'Name', label: 'Name', onconfirm }
	});
	flushSync();
	buttonNamed('OK').click();
	flushSync();
	expect(onconfirm).not.toHaveBeenCalled();
	expect(document.querySelector('[role="alert"]')?.textContent).toBe('Enter a value.');
});

it('InputDialog cancels on Escape and returns focus to its trigger', async () => {
	const oncancel = vi.fn();
	component = mount(InputDialog, {
		target: document.body,
		props: { title: 'Link', label: 'Address', onconfirm: vi.fn(), oncancel }
	});
	flushSync();
	document.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true }));
	flushSync();
	expect(oncancel).toHaveBeenCalledOnce();
	expect(document.querySelector('dialog')!.hasAttribute('open')).toBe(false);
	expect(document.activeElement).toBe(trigger);
});

it('ConfirmDialog with bind:open-style use: closes itself, confirms once, focus returns', () => {
	const onconfirm = vi.fn();
	component = mount(ConfirmDialog, {
		target: document.body,
		props: { title: 'Delete contact', message: 'Gone for good.', confirmLabel: 'Delete', onconfirm }
	});
	flushSync();
	const dialog = document.querySelector('dialog')!;
	expect(dialog.getAttribute('role')).toBe('alertdialog');
	expect(document.getElementById(dialog.getAttribute('aria-describedby')!)?.textContent).toBe(
		'Gone for good.'
	);
	buttonNamed('Delete').click();
	flushSync();
	expect(onconfirm).toHaveBeenCalledOnce();
	expect(dialog.hasAttribute('open')).toBe(false);
	expect(document.activeElement).toBe(trigger);
});

it('ConfirmDialog cancels when the backdrop is clicked', () => {
	const oncancel = vi.fn();
	component = mount(ConfirmDialog, {
		target: document.body,
		props: { title: 'Delete?', onconfirm: vi.fn(), oncancel }
	});
	flushSync();
	document.querySelector('dialog')!.click();
	flushSync();
	expect(oncancel).toHaveBeenCalledOnce();
});

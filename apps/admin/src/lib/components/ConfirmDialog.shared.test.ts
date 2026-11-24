// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
it('contains keyboard focus, confirms explicitly and returns focus to the trigger', async () => {
	HTMLDialogElement.prototype.showModal = function () {
		this.setAttribute('open', '');
	};
	HTMLDialogElement.prototype.close = function () {
		this.removeAttribute('open');
	};
	const trigger = document.createElement('button');
	document.body.append(trigger);
	trigger.focus();
	const confirm = vi.fn(),
		cancel = vi.fn();
	const c = mount(ConfirmDialog, {
		target: document.body,
		props: { title: 'Delete group?', message: 'Permanent', onconfirm: confirm, oncancel: cancel }
	});
	await new Promise((r) => setTimeout(r, 0));
	const dialog = document.querySelector('dialog')!;
	const buttons = dialog.querySelectorAll('button');
	buttons[0].focus();
	buttons[0].dispatchEvent(
		new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
	);
	expect(document.activeElement).toBe(buttons[1]);
	buttons[1].dispatchEvent(
		new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
	);
	expect(document.activeElement).toBe(buttons[0]);
	buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
	expect(confirm).not.toHaveBeenCalled();
	buttons[0].click();
	expect(cancel).toHaveBeenCalledOnce();
	buttons[1].click();
	expect(confirm).toHaveBeenCalledOnce();
	await unmount(c);
	expect(document.activeElement).toBe(trigger);
	trigger.remove();
});

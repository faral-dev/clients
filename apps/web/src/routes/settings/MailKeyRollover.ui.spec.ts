import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

// The card asks before it replaces the keys, with the app's own dialog, and says what
// happened. The work itself is a stand-in here (mail-key-rollover.test.ts covers it).

const h = vi.hoisted(() => ({ blocked: vi.fn(), rollOver: vi.fn() }));
vi.mock('$lib/kms/mail-key-rollover.js', () => ({
	rolloverBlockedReason: h.blocked,
	rollOverMailKeys: h.rollOver,
	rolloverMessage: (o: { replaced: string[] }) => ({
		ok: o.replaced.length > 0,
		text: `replaced ${o.replaced.length}`
	})
}));

import MailKeyRollover from './MailKeyRollover.svelte';

let component: ReturnType<typeof mount> | undefined;
beforeEach(() => {
	// jsdom has no modal dialogs.
	HTMLDialogElement.prototype.showModal = function () {
		this.setAttribute('open', '');
	};
	HTMLDialogElement.prototype.close = function () {
		this.removeAttribute('open');
	};
	h.blocked.mockReset().mockResolvedValue(null);
	h.rollOver.mockReset().mockResolvedValue({ replaced: ['anna@acme.test', 'sales@acme.test'] });
	component = mount(MailKeyRollover, { target: document.body });
	flushSync();
});
afterEach(async () => {
	if (component) await unmount(component);
	document.body.innerHTML = '';
});

const settle = async () => {
	await new Promise((r) => setTimeout(r, 0));
	flushSync();
};
const startButton = () =>
	document.querySelector<HTMLButtonElement>('[data-testid="mail-key-rollover"] button')!;
const dialog = () =>
	document.querySelector<HTMLElement>('[role="alertdialog"], [role="dialog"], dialog');
const dialogButton = (label: string) =>
	[...(dialog()?.querySelectorAll('button') ?? [])].find((b) => b.textContent?.trim() === label)!;

it('asks first, and replaces nothing when the user cancels', async () => {
	startButton().click();
	await settle();
	expect(dialog()?.textContent).toContain('Replace your mail keys?');
	dialogButton('Cancel').click();
	await settle();
	expect(h.rollOver).not.toHaveBeenCalled();
	expect(document.querySelector('.msg')).toBeNull();
});

it('replaces the keys after the user confirms, and says what happened', async () => {
	startButton().click();
	await settle();
	dialogButton('Replace keys').click();
	await settle();
	expect(h.rollOver).toHaveBeenCalledTimes(1);
	const message = document.querySelector('.msg')!;
	expect(message.textContent).toBe('replaced 2');
	expect(message.classList.contains('msg--success')).toBe(true);
	expect(startButton().disabled).toBe(false);
});

it('says why when the account cannot replace its keys now, without asking', async () => {
	h.blocked.mockResolvedValue('Unlock your keys first.');
	startButton().click();
	await settle();
	expect(dialog()).toBeNull();
	expect(document.querySelector('.msg--error')?.textContent).toBe('Unlock your keys first.');
	expect(h.rollOver).not.toHaveBeenCalled();
});

// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { KeyTrustError } from '@faral/keys/trust';

// The admin portal's notice for a refused key: nothing while all is well, one sentence when a
// key was refused, and "trust again" only for an account that looks different from last time.

const h = vi.hoisted(() => ({ acceptIdentity: vi.fn() }));
vi.mock('$lib/crypto/key-trust.js', () => ({ acceptIdentity: h.acceptIdentity }));

import TrustNoticeHost from './TrustNoticeHost.svelte';
import { reporting, trustNotice } from '$lib/crypto/trust-notice.svelte.js';

let component: ReturnType<typeof mount> | undefined;
const button = (text: string) =>
	[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);

beforeEach(() => {
	h.acceptIdentity.mockReset();
	trustNotice.dismiss();
	HTMLDialogElement.prototype.showModal = function () {
		this.setAttribute('open', '');
	};
	HTMLDialogElement.prototype.close = function () {
		this.removeAttribute('open');
	};
	component = mount(TrustNoticeHost, { target: document.body });
});
afterEach(async () => {
	if (component) await unmount(component);
	document.body.innerHTML = '';
});

it('shows nothing until a key is refused, and ignores other errors', async () => {
	expect(document.querySelector('[role="status"]')).toBeNull();
	await expect(
		reporting(async () => {
			throw new Error('network');
		})
	).rejects.toThrow('network');
	flushSync();
	expect(document.querySelector('[role="status"]')).toBeNull();
	expect(await reporting(async () => 7)).toBe(7);
});

it('tells the user in one sentence, and lets them trust a changed account again', async () => {
	const refusal = new KeyTrustError(
		'anna@acme.test',
		'identity changed',
		'identity-changed',
		'ab'.repeat(20)
	);
	await expect(
		reporting(async () => {
			throw refusal;
		})
	).rejects.toBe(refusal);
	flushSync();
	expect(document.querySelector('[role="status"]')!.textContent).toContain(
		"Couldn't use anna@acme.test's account. It looks different from last time."
	);

	button('What does this mean?')!.click();
	button('They confirmed it')!.click();
	flushSync();
	expect(h.acceptIdentity).toHaveBeenCalledWith('anna@acme.test', 'ab'.repeat(20));
	expect(document.querySelector('[role="status"]')).toBeNull();
});

it('offers nothing to accept when a key simply could not be confirmed', () => {
	trustNotice.report(new KeyTrustError('org-1', 'no valid certification', 'org-unverifiable'));
	flushSync();
	expect(document.querySelector('[role="status"]')!.textContent).toContain(
		"Couldn't confirm your organization's key"
	);
	button('What does this mean?')!.click();
	expect(button('They confirmed it')).toBeUndefined();

	(document.querySelector('[aria-label="Dismiss"]') as HTMLButtonElement).click();
	flushSync();
	expect(document.querySelector('[role="status"]')).toBeNull();
	expect(h.acceptIdentity).not.toHaveBeenCalled();
});

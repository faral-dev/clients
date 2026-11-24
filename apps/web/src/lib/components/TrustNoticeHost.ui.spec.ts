import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { KeyTrustError } from '@faral/keys/trust';

// The mail app's notice for a refused key: nothing while all is well, one calm sentence when
// a key was refused, and "trust again" only for an account that looks different from last time.

const h = vi.hoisted(() => ({
	acceptIdentity: vi.fn(),
	invalidateCachedKey: vi.fn(),
	safetyCodeFor: vi.fn()
}));
vi.mock('$lib/kms/key-trust.js', () => ({
	acceptIdentity: h.acceptIdentity,
	safetyCodeFor: h.safetyCodeFor
}));
vi.mock('$lib/vault/keys.js', () => ({ invalidateCachedKey: h.invalidateCachedKey }));

import TrustNoticeHost from './TrustNoticeHost.svelte';
import { reporting, trustNotice } from '$lib/kms/trust-notice.svelte.js';

let component: ReturnType<typeof mount> | undefined;
const button = (text: string) =>
	[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);

beforeEach(() => {
	vi.clearAllMocks();
	h.safetyCodeFor.mockResolvedValue({ status: 'none' });
	trustNotice.dismiss();
	HTMLDialogElement.prototype.showModal = function () {
		this.setAttribute('open', '');
	};
	HTMLDialogElement.prototype.close = function () {
		this.removeAttribute('open');
	};
	component = mount(TrustNoticeHost, { target: document.body });
	flushSync();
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
	expect(await reporting(async () => 'ok')).toBe('ok');
});

it('explains in plain words, and trusts a changed account again when the user says so', async () => {
	const refusal = new KeyTrustError(
		'anna@faral.io',
		'identity changed',
		'identity-changed',
		'cd'.repeat(20)
	);
	await expect(
		reporting(async () => {
			throw refusal;
		})
	).rejects.toBe(refusal);
	flushSync();
	expect(document.querySelector('[role="status"]')!.textContent).toContain(
		"Couldn't use anna@faral.io's account. It looks different from last time."
	);

	button('What does this mean?')!.click();
	const text = document.querySelector('dialog')!.textContent!;
	expect(text).toContain('Check with anna@faral.io before you continue');
	expect(text).toContain('Nothing was sent or shared');
	expect(text).not.toMatch(/fingerprint|certif|Master key|PGP/i);

	button('They confirmed it')!.click();
	flushSync();
	expect(h.acceptIdentity).toHaveBeenCalledWith('anna@faral.io', 'cd'.repeat(20));
	// A recipient that was blocked is looked up again.
	expect(h.invalidateCachedKey).toHaveBeenCalledWith('anna@faral.io');
	expect(document.querySelector('[role="status"]')).toBeNull();
});

it('offers nothing to accept when a key simply could not be confirmed', () => {
	trustNotice.report(new KeyTrustError('bob@faral.io', 'no certification for this key'));
	flushSync();
	expect(document.querySelector('[role="status"]')!.textContent).toContain(
		"Couldn't confirm bob@faral.io's account right now"
	);
	button('What does this mean?')!.click();
	expect(button('They confirmed it')).toBeUndefined();
	expect(document.querySelector('dialog')!.textContent).toContain('Try again later');

	(document.querySelector('[aria-label="Dismiss"]') as HTMLButtonElement).click();
	flushSync();
	expect(document.querySelector('[role="status"]')).toBeNull();
	expect(h.acceptIdentity).not.toHaveBeenCalled();
});

// "Ask them" is something two people can actually check: the explanation for a changed
// account gives the safety code they can compare.
it('gives the safety code to compare when an account looks different', async () => {
	h.safetyCodeFor.mockResolvedValue({
		status: 'changed',
		code: '41170 75863 06074 02363 63511 45693'
	});
	trustNotice.report(
		new KeyTrustError('anna@faral.io', 'identity changed', 'identity-changed', 'cd'.repeat(20))
	);
	flushSync();
	await vi.waitFor(() =>
		expect(document.querySelector('dialog')!.textContent).toContain(
			'41170 75863 06074 02363 63511 45693'
		)
	);
	expect(h.safetyCodeFor).toHaveBeenCalledWith('anna@faral.io');
	expect(document.querySelector('dialog')!.textContent).toContain('reads you the same code');

	// Not for a key that simply could not be confirmed, and a failed lookup changes nothing.
	h.safetyCodeFor.mockClear();
	trustNotice.report(new KeyTrustError('bob@faral.io', 'no certification'));
	flushSync();
	expect(h.safetyCodeFor).not.toHaveBeenCalled();
	h.safetyCodeFor.mockRejectedValue(new Error('offline'));
	trustNotice.report(
		new KeyTrustError('carol@faral.io', 'identity changed', 'identity-changed', 'ab'.repeat(20))
	);
	flushSync();
	await vi.waitFor(() => expect(h.safetyCodeFor).toHaveBeenCalledWith('carol@faral.io'));
	expect(document.querySelector('dialog')!.textContent).not.toContain('safety code');
});

// Asked for from the compose form: the explanation opens without a click on the notice, and a
// refusal that is only reported afterwards does not open by itself.
it('opens the explanation at once when it is asked for elsewhere', () => {
	const refusal = new KeyTrustError(
		'anna@faral.io',
		'identity changed',
		'identity-changed',
		'cd'.repeat(20)
	);
	trustNotice.explain(refusal);
	flushSync();
	const dialog = document.querySelector('dialog')!;
	expect(dialog.hasAttribute('open')).toBe(true);
	expect(dialog.textContent).toContain('Check with anna@faral.io before you continue');
	expect(button('They confirmed it')).toBeDefined();

	trustNotice.dismiss();
	flushSync();
	expect(trustNotice.explaining).toBe(false);
	trustNotice.report(new KeyTrustError('bob@faral.io', 'no certification for this key'));
	flushSync();
	expect(document.querySelector('dialog')!.hasAttribute('open')).toBe(false);
});

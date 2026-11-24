// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

// The password fallback for unlocking the admin vault. The account's address goes with the
// password: the key blob is bound to the account, so the vault needs to know whose it is.
const h = vi.hoisted(() => ({
	unlock: vi.fn(),
	user: { email: 'admin@acme.test' } as { email: string } | null
}));
vi.mock('$lib/crypto/vault.svelte.js', () => ({ vault: { unlock: h.unlock, unlocking: false } }));
vi.mock('$lib/stores/session.svelte.js', () => ({
	session: {
		get user() {
			return h.user;
		}
	}
}));

import UnlockKeys from './UnlockKeys.svelte';

let component: ReturnType<typeof mount> | undefined;
beforeEach(() => {
	h.unlock.mockReset();
	h.user = { email: 'admin@acme.test' };
});
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

async function submit(password: string) {
	const input = document.querySelector('input[type="password"]') as HTMLInputElement;
	input.value = password;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
	(document.querySelector('button') as HTMLButtonElement).click();
	await vi.waitFor(() => expect(h.unlock).toHaveBeenCalled());
	await Promise.resolve();
	flushSync();
	return input;
}

it('unlocks with the password and the signed-in account, then clears the password', async () => {
	const onunlocked = vi.fn();
	h.unlock.mockResolvedValue(undefined);
	component = mount(UnlockKeys, { target: document.body, props: { onunlocked } });
	expect((document.querySelector('button') as HTMLButtonElement).disabled).toBe(true);

	const input = await submit('correct horse');
	expect(h.unlock).toHaveBeenCalledWith('correct horse', 'admin@acme.test');
	await vi.waitFor(() => expect(onunlocked).toHaveBeenCalledTimes(1));
	flushSync();
	expect(input.value).toBe('');
	expect(document.querySelector('.msg--error')).toBeNull();
});

it('shows why unlocking failed and keeps the form usable', async () => {
	h.unlock.mockRejectedValue(new Error('That password did not unlock your keys.'));
	component = mount(UnlockKeys, { target: document.body });
	await submit('wrong');
	await vi.waitFor(() =>
		expect(document.querySelector('.msg--error')?.textContent).toBe(
			'That password did not unlock your keys.'
		)
	);
});

it('submits on Enter, and passes an empty account when there is no session', async () => {
	h.user = null;
	h.unlock.mockRejectedValue('not an Error');
	component = mount(UnlockKeys, { target: document.body });
	const input = document.querySelector('input[type="password"]') as HTMLInputElement;
	input.value = 'pw';
	input.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
	input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	await vi.waitFor(() => expect(h.unlock).toHaveBeenCalledWith('pw', ''));
	await vi.waitFor(() =>
		expect(document.querySelector('.msg--error')?.textContent).toBe('Could not unlock your keys')
	);
});

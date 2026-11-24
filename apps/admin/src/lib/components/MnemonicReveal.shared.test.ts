// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import MnemonicReveal from '@faral/ui/MnemonicReveal.svelte';

const PHRASE =
	'abandon ability able about above absent absorb abstract absurd abuse access accident';

/** A storage that records everything written to it. */
function memoryStorage() {
	const items = new Map<string, string>();
	return {
		items,
		getItem: (k: string) => items.get(k) ?? null,
		setItem: (k: string, v: string) => void items.set(k, String(v)),
		removeItem: (k: string) => void items.delete(k),
		clear: () => items.clear()
	};
}
let session = memoryStorage();
let local = memoryStorage();

function everythingStored(): string {
	return [...session.items, ...local.items].flat().join('\n');
}

beforeEach(() => {
	session = memoryStorage();
	local = memoryStorage();
	vi.stubGlobal('sessionStorage', session);
	vi.stubGlobal('localStorage', local);
	document.body.innerHTML = '';
});

it('shows the recovery phrase and writes it to no storage', async () => {
	const done = vi.fn();
	const c = mount(MnemonicReveal, {
		target: document.body,
		props: { phrase: PHRASE, onContinue: done }
	});
	await new Promise((r) => setTimeout(r, 0));
	expect(document.body.textContent).toContain('abandon');
	expect(everythingStored()).toBe('');

	// Continue works only after the confirmation, and still stores nothing.
	(document.querySelector('input[type="checkbox"]') as HTMLInputElement).click();
	await new Promise((r) => setTimeout(r, 0));
	const buttons = Array.from(document.querySelectorAll('button'));
	buttons[buttons.length - 1].click();
	expect(done).toHaveBeenCalledOnce();
	expect(everythingStored()).toBe('');
	await unmount(c);
});

it('removes a copy that an earlier version left in session storage', async () => {
	session.setItem('faral:pending-mnemonic:invite', PHRASE);
	session.setItem('faral:pending-mnemonic:rotate', PHRASE);
	const c = mount(MnemonicReveal, {
		target: document.body,
		props: { phrase: PHRASE, onContinue: () => {} }
	});
	await new Promise((r) => setTimeout(r, 0));
	expect(everythingStored()).not.toContain('abandon');
	await unmount(c);
});

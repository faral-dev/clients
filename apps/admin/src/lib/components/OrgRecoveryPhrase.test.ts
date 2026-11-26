// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import { setLocale } from '@faral/i18n';

// The organization recovery phrase card: the owner makes the phrase, tests it and makes a
// new one; an administrator sees that there is one. The crypto and the server are stand-ins;
// they have their own tests.

const h = vi.hoisted(() => ({
	getOrgOwnership: vi.fn(),
	putOrgOwnership: vi.fn(),
	testOrgOwnership: vi.fn(),
	buildOwnershipKit: vi.fn(),
	phraseProof: vi.fn(),
	isPhrase: vi.fn(),
	unlock: vi.fn(),
	vault: { unlocked: true, unlocking: false, unlock: (..._args: unknown[]) => Promise.resolve() },
	session: {
		isOwner: true,
		isAdmin: true,
		user: { email: 'owner@acme.test', tenantId: 'org-1', tenantSlug: 'acme' } as {
			email?: string;
			tenantId?: string;
			tenantSlug?: string;
		} | null
	}
}));
vi.mock('$lib/stores/session.svelte.js', () => ({ session: h.session }));
vi.mock('$lib/api/org-ownership.js', () => ({
	getOrgOwnership: h.getOrgOwnership,
	putOrgOwnership: h.putOrgOwnership,
	testOrgOwnership: h.testOrgOwnership
}));
vi.mock('$lib/crypto/org-ownership.js', () => ({
	buildOwnershipKit: h.buildOwnershipKit,
	phraseProof: h.phraseProof,
	isPhrase: h.isPhrase
}));
vi.mock('$lib/crypto/vault.svelte.js', () => ({ vault: h.vault }));

import OrgRecoveryPhrase from './OrgRecoveryPhrase.svelte';
import { orgOwnership } from '$lib/stores/org-ownership.svelte.js';

const PHRASE = Array.from({ length: 24 }, (_, i) => `word${i + 1}`).join(' ');
const KIT = { phrase: PHRASE, upload: { public_key: 'OWNERSHIP-PUB', org_key_version: 0 } };
const NONE = {
	exists: false,
	version: 0,
	created_at: null,
	created_by: '',
	key_holders: 1,
	copy_current: false
};
const EXISTS = {
	exists: true,
	version: 1,
	created_at: '2026-11-25T10:00:00Z',
	created_by: 'owner@acme.test',
	key_holders: 1,
	copy_current: true,
	salt: 'SALT',
	params: { time: 3, mem: 65536, parallelism: 1 }
};

let component: ReturnType<typeof mount> | undefined;
const text = () => document.body.textContent?.replace(/\s+/g, ' ') ?? '';
const button = (label: string) =>
	[...document.querySelectorAll<HTMLButtonElement>('button')].find(
		(b) => b.textContent?.replace(/\s+/g, ' ').trim() === label
	);
const openDialog = (role: string) =>
	[...document.querySelectorAll<HTMLDialogElement>(`dialog[role="${role}"]`)].find((d) =>
		d.hasAttribute('open')
	);
const state = () =>
	document.querySelector<HTMLElement>('[data-phrase-state]')?.dataset.phraseState ?? null;

async function show(status: object) {
	h.getOrgOwnership.mockResolvedValue(status);
	component = mount(OrgRecoveryPhrase, { target: document.body });
	await vi.waitFor(() => expect(orgOwnership.loaded).toBe(true));
	await tick();
}

/** Tick the "I saved it" box of the phrase and press the button that stores it. */
async function confirmSaved() {
	const box = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
	box.click();
	await tick();
	button('Store the phrase')!.click();
}

async function typeAndTest(words: string) {
	button('Test the phrase')!.click();
	await vi.waitFor(() => expect(openDialog('dialog')).toBeDefined());
	const dialog = openDialog('dialog')!;
	const input = dialog.querySelector<HTMLInputElement>('input')!;
	input.value = words;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	await tick();
	[...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Test')!.click();
	await tick();
	return dialog;
}

beforeEach(() => {
	setLocale('en');
	vi.resetAllMocks();
	orgOwnership.reset();
	HTMLDialogElement.prototype.showModal = function () {
		this.setAttribute('open', '');
	};
	HTMLDialogElement.prototype.close = function () {
		this.removeAttribute('open');
	};
	h.session.isOwner = true;
	h.session.isAdmin = true;
	h.session.user = { email: 'owner@acme.test', tenantId: 'org-1', tenantSlug: 'acme' };
	h.vault.unlocked = true;
	h.vault.unlock = h.unlock;
	h.isPhrase.mockReturnValue(true);
	h.buildOwnershipKit.mockResolvedValue(KIT);
});
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

it('lets the owner make a phrase: shown once, and stored only after it was saved', async () => {
	await show(NONE);
	expect(state()).toBe('none');
	expect(text()).toContain('This organization has no recovery phrase.');
	expect(text()).toContain('The phrase is the ownership of the organization on paper.');

	button('Make a recovery phrase')!.click();
	await vi.waitFor(() => expect(text()).toContain('Save the organization recovery phrase'));
	expect(h.buildOwnershipKit).toHaveBeenCalledWith('org-1', 'acme', 'owner@acme.test');
	// Every word is on the page, and nothing was sent.
	expect(text()).toContain('word1');
	expect(text()).toContain('word24');
	expect(h.putOrgOwnership).not.toHaveBeenCalled();

	// The button does nothing until the owner says that the phrase was saved.
	const store = button('Store the phrase')!;
	expect(store.disabled).toBe(true);
	store.click();
	expect(h.putOrgOwnership).not.toHaveBeenCalled();

	h.putOrgOwnership.mockResolvedValue({ version: 1 });
	h.getOrgOwnership.mockResolvedValue(EXISTS);
	await confirmSaved();
	await vi.waitFor(() => expect(text()).toContain('The recovery phrase is stored.'));
	expect(h.putOrgOwnership).toHaveBeenCalledTimes(1);
	expect(h.putOrgOwnership).toHaveBeenCalledWith(KIT.upload);
	// The words are gone from the page, and the card shows the stored phrase.
	expect(text()).not.toContain('word1');
	await vi.waitFor(() => expect(state()).toBe('exists'));
	expect(text()).toContain('Made on November 25, 2026 by owner@acme.test.');
	expect(button('Test the phrase')).toBeDefined();
	expect(button('Make a new phrase')).toBeDefined();
});

it('stores nothing when the owner discards the phrase or leaves', async () => {
	await show(NONE);
	button('Make a recovery phrase')!.click();
	await vi.waitFor(() => expect(button('Discard this phrase')).toBeDefined());
	button('Discard this phrase')!.click();
	await vi.waitFor(() => expect(text()).not.toContain('word1'));
	expect(state()).toBe('none');

	button('Make a recovery phrase')!.click();
	await vi.waitFor(() => expect(text()).toContain('word1'));
	await unmount(component!);
	component = undefined;
	expect(h.putOrgOwnership).not.toHaveBeenCalled();
});

it('asks for the keys first when they are locked, and then makes the phrase', async () => {
	h.vault.unlocked = false;
	await show(NONE);
	button('Make a recovery phrase')!.click();
	await vi.waitFor(() => expect(text()).toContain('Unlock your keys to make the recovery phrase.'));
	expect(h.buildOwnershipKit).not.toHaveBeenCalled();

	h.unlock.mockImplementation(async () => {
		h.vault.unlocked = true;
	});
	const password = document.querySelector<HTMLInputElement>('input[type="password"]')!;
	password.value = 'correct horse';
	password.dispatchEvent(new Event('input', { bubbles: true }));
	await tick();
	password.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
	await vi.waitFor(() => expect(text()).toContain('Save the organization recovery phrase'));
	expect(h.unlock).toHaveBeenCalledWith('correct horse', 'owner@acme.test');
	expect(h.buildOwnershipKit).toHaveBeenCalledTimes(1);
});

it('says so, without the reason, when the phrase cannot be made', async () => {
	h.buildOwnershipKit.mockRejectedValue(new Error('pq: relation secret_internal_table'));
	await show(NONE);
	button('Make a recovery phrase')!.click();
	await vi.waitFor(() =>
		expect(document.querySelector('[role="alert"]')?.textContent).toContain(
			'The recovery phrase could not be made, so nothing was changed.'
		)
	);
	expect(text()).not.toContain('secret_internal_table');
	expect(h.putOrgOwnership).not.toHaveBeenCalled();

	// A session without an organization or an address makes nothing.
	h.session.user = { tenantSlug: 'acme' };
	h.buildOwnershipKit.mockClear();
	button('Make a recovery phrase')!.click();
	await tick();
	expect(h.buildOwnershipKit).not.toHaveBeenCalled();
	expect(text()).toContain('The recovery phrase could not be made');
});

it('keeps the phrase on the page when storing fails, so that it can be stored again', async () => {
	await show(NONE);
	button('Make a recovery phrase')!.click();
	await vi.waitFor(() => expect(text()).toContain('word1'));

	h.putOrgOwnership.mockRejectedValueOnce(
		Object.assign(new Error('key service unavailable'), { status: 502 })
	);
	await confirmSaved();
	await vi.waitFor(() =>
		expect(text()).toContain(
			'The recovery phrase could not be stored. The words on this page do not work yet.'
		)
	);
	expect(text()).not.toContain('key service unavailable');
	expect(text()).toContain('word1');

	h.putOrgOwnership.mockResolvedValue({ version: 1 });
	h.getOrgOwnership.mockResolvedValue(EXISTS);
	button('Store the phrase')!.click();
	await vi.waitFor(() => expect(text()).toContain('The recovery phrase is stored.'));
	expect(h.putOrgOwnership).toHaveBeenCalledTimes(2);
	expect(h.putOrgOwnership).toHaveBeenLastCalledWith(KIT.upload);
});

it('drops the phrase when the organization key changed while it was made', async () => {
	await show(NONE);
	button('Make a recovery phrase')!.click();
	await vi.waitFor(() => expect(text()).toContain('word1'));
	h.putOrgOwnership.mockRejectedValue(Object.assign(new Error('changed'), { status: 409 }));
	await confirmSaved();
	await vi.waitFor(() =>
		expect(text()).toContain('The organization key changed while you made the phrase.')
	);
	expect(text()).not.toContain('word1');
	expect(state()).toBe('none');
});

it('tests the phrase in a dialog and answers yes or no', async () => {
	await show(EXISTS);
	h.phraseProof.mockResolvedValue('PROOF');
	h.testOrgOwnership.mockResolvedValue({ ok: true });

	const dialog = await typeAndTest(PHRASE);
	// The dialog is the app's own: modal, and named by its title.
	expect(dialog.getAttribute('aria-modal')).toBe('true');
	expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent).toBe(
		'Test the recovery phrase'
	);
	await vi.waitFor(() =>
		expect(document.querySelector('[data-phrase-test="yes"]')?.textContent).toContain(
			'Yes. These words are the recovery phrase of this organization.'
		)
	);
	expect(h.phraseProof).toHaveBeenCalledWith(PHRASE, expect.objectContaining({ salt: 'SALT' }));
	expect(h.testOrgOwnership).toHaveBeenCalledWith('PROOF');
	// Only the proof left the browser, and the words are not on the page.
	expect(JSON.stringify(h.testOrgOwnership.mock.calls)).not.toContain('word1');
	expect(text()).not.toContain('word1');

	h.testOrgOwnership.mockResolvedValue({ ok: false });
	await typeAndTest(PHRASE);
	await vi.waitFor(() =>
		expect(document.querySelector('[data-phrase-test="no"]')?.textContent).toContain(
			'No. These words are not the recovery phrase of this organization.'
		)
	);
	expect(document.querySelector('[data-phrase-test="yes"]')).toBeNull();
});

it('does not test text that is not a phrase, and closes on Cancel without a test', async () => {
	await show(EXISTS);
	h.isPhrase.mockReturnValue(false);
	const dialog = await typeAndTest('three small words');
	expect(dialog.querySelector('[role="alert"]')?.textContent).toContain(
		'This is not a phrase of 24 words from the word list.'
	);
	expect(dialog.hasAttribute('open')).toBe(true);
	expect(h.testOrgOwnership).not.toHaveBeenCalled();

	[...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Cancel')!.click();
	await vi.waitFor(() => expect(dialog.hasAttribute('open')).toBe(false));
	expect(h.phraseProof).not.toHaveBeenCalled();
});

it('says when the phrase was tested wrongly too often, and when the test failed', async () => {
	await show(EXISTS);
	h.phraseProof.mockResolvedValue('PROOF');
	h.testOrgOwnership.mockRejectedValue(
		Object.assign(new Error('raw server text'), { status: 429, code: 'too_many_attempts' })
	);
	await typeAndTest(PHRASE);
	await vi.waitFor(() =>
		expect(text()).toContain(
			'The phrase was tested wrongly too many times. Try again in 15 minutes.'
		)
	);
	expect(text()).not.toContain('raw server text');

	h.testOrgOwnership.mockRejectedValue(new Error('raw server text'));
	await typeAndTest(PHRASE);
	await vi.waitFor(() => expect(text()).toContain('The phrase could not be tested. Try again.'));
	expect(text()).not.toContain('raw server text');
	expect(document.querySelector('[data-phrase-test]')).toBeNull();
});

it('asks before it makes a new phrase, and makes none on Cancel', async () => {
	await show(EXISTS);
	button('Make a new phrase')!.click();
	await vi.waitFor(() => expect(openDialog('alertdialog')).toBeDefined());
	let dialog = openDialog('alertdialog')!;
	expect(dialog.textContent).toContain('Make a new recovery phrase?');
	expect(dialog.textContent).toContain('the earlier phrase stops working at once');
	dialog.querySelector<HTMLButtonElement>('button.cancel')!.click();
	await vi.waitFor(() => expect(openDialog('alertdialog')).toBeUndefined());
	expect(h.buildOwnershipKit).not.toHaveBeenCalled();

	button('Make a new phrase')!.click();
	await vi.waitFor(() => expect(openDialog('alertdialog')).toBeDefined());
	dialog = openDialog('alertdialog')!;
	dialog.querySelector<HTMLButtonElement>('button.confirm')!.click();
	await vi.waitFor(() => expect(text()).toContain('word1'));
	// The earlier phrase is still the stored one until the new one is saved and stored.
	expect(h.putOrgOwnership).not.toHaveBeenCalled();

	h.putOrgOwnership.mockResolvedValue({ version: 2 });
	h.getOrgOwnership.mockResolvedValue({ ...EXISTS, version: 2 });
	await confirmSaved();
	await vi.waitFor(() =>
		expect(text()).toContain(
			'The new recovery phrase is stored. The earlier phrase does not work any more.'
		)
	);
});

it('shows an administrator that there is a phrase and when it was made, with no buttons', async () => {
	h.session.isOwner = false;
	await show({ ...EXISTS, salt: undefined, params: undefined });
	expect(state()).toBe('exists');
	expect(text()).toContain('Made on November 25, 2026 by owner@acme.test.');
	expect(text()).toContain('Only the owner can make, test or renew the recovery phrase.');
	expect(document.querySelectorAll('.card button')).toHaveLength(0);

	await unmount(component!);
	orgOwnership.reset();
	await show(NONE);
	expect(state()).toBe('none');
	expect(text()).toContain('This organization has no recovery phrase.');
	expect(text()).not.toContain('The phrase is the ownership of the organization on paper.');
	expect(document.querySelectorAll('.card button')).toHaveLength(0);
});

it('says when the organization key was replaced after the phrase was made', async () => {
	await show({ ...EXISTS, copy_current: false });
	expect(text()).toContain('The organization key was replaced after this phrase was made.');
	expect(document.querySelector('[data-phrase-copy]')?.getAttribute('data-phrase-copy')).toBe(
		'stale'
	);
	expect(text()).not.toContain('The phrase gives the present organization key.');
});

it('says that the phrase gives the present organization key when the copy is current', async () => {
	await show({ ...EXISTS, copy_current: true });
	expect(document.querySelector('[data-phrase-copy]')?.getAttribute('data-phrase-copy')).toBe(
		'current'
	);
	expect(text()).toContain('The phrase gives the present organization key.');
	expect(text()).not.toContain('The organization key was replaced after this phrase was made.');
});

it('offers nothing to make for an organization without a key, and says when the status failed', async () => {
	await show({ ...NONE, key_holders: 0 });
	expect(state()).toBe('no-key');
	expect(text()).toContain('Create the organization key first.');
	expect(document.querySelectorAll('.card button')).toHaveLength(0);

	await unmount(component!);
	orgOwnership.reset();
	h.getOrgOwnership.mockRejectedValue(new Error('raw server text'));
	component = mount(OrgRecoveryPhrase, { target: document.body });
	await vi.waitFor(() =>
		expect(text()).toContain('Could not load the status of the recovery phrase.')
	);
	expect(text()).not.toContain('raw server text');
});

it('shows that it is loading until the status is there', async () => {
	let answer!: (value: unknown) => void;
	h.getOrgOwnership.mockReturnValue(new Promise((resolve) => (answer = resolve)));
	component = mount(OrgRecoveryPhrase, { target: document.body });
	await tick();
	expect(text()).toContain('Loading…');
	answer(NONE);
	await vi.waitFor(() => expect(state()).toBe('none'));
});

it('follows the chosen language, with the date in that language', async () => {
	setLocale('nl-NL');
	await show(EXISTS);
	expect(text()).toContain('Herstelzin van de organisatie');
	expect(text()).toContain('Gemaakt op 25 november 2026 door owner@acme.test.');
	expect(button('De zin testen')).toBeDefined();
	setLocale('fr-FR');
	await vi.waitFor(() =>
		expect(text()).toContain('Créée le 25 novembre 2026 par owner@acme.test.')
	);
	expect(button('Créer une nouvelle phrase')).toBeDefined();
});

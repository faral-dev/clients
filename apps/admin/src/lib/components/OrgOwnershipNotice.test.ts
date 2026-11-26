// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import { setLocale } from '@faral/i18n';

// The notice for an organization whose key has one holder and no recovery phrase (decision 3
// of the design, its test 11): shown to the owner and to administrators, gone with a phrase
// or with a second holder.

const h = vi.hoisted(() => ({
	getOrgOwnership: vi.fn(),
	session: { isOwner: true, isAdmin: true }
}));
vi.mock('$lib/stores/session.svelte.js', () => ({ session: h.session }));
vi.mock('$lib/api/org-ownership.js', () => ({ getOrgOwnership: h.getOrgOwnership }));

import OrgOwnershipNotice from './OrgOwnershipNotice.svelte';
import { orgOwnership } from '$lib/stores/org-ownership.svelte.js';

let component: ReturnType<typeof mount> | undefined;
const notice = () => document.querySelector<HTMLElement>('aside[role="status"]');
const links = () => [...document.querySelectorAll('aside a')].map((a) => a.getAttribute('href'));
const status = (over: object) => ({
	exists: false,
	version: 0,
	created_at: null,
	created_by: '',
	key_holders: 1,
	copy_current: false,
	...over
});

async function show(answer: object) {
	h.getOrgOwnership.mockResolvedValue(answer);
	component = mount(OrgOwnershipNotice, { target: document.body });
	await vi.waitFor(() => expect(orgOwnership.loaded).toBe(true));
}

beforeEach(() => {
	setLocale('en');
	vi.resetAllMocks();
	orgOwnership.reset();
	h.session.isOwner = true;
	h.session.isAdmin = true;
});
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

it('tells the owner to make a recovery phrase and to add a second administrator', async () => {
	await show(status({}));
	await vi.waitFor(() => expect(notice()).not.toBeNull());
	expect(notice()!.textContent).toContain(
		'The organization key has one holder and no recovery phrase'
	);
	expect(notice()!.textContent).toContain('If you lose your password');
	expect(links()).toEqual(['/settings#org-recovery-phrase', '/invites']);
	// The notice is named by its title for a screen reader.
	const title = document.getElementById(notice()!.getAttribute('aria-labelledby')!);
	expect(title?.textContent).toContain('one holder and no recovery phrase');
});

it('tells an administrator the same, without the link to make the phrase', async () => {
	h.session.isOwner = false;
	await show(status({}));
	await vi.waitFor(() => expect(notice()).not.toBeNull());
	expect(notice()!.textContent).toContain('Ask the owner to make an organization recovery phrase');
	expect(links()).toEqual(['/invites']);
});

it('is gone with a phrase, with a second holder, and for an organization without a key', async () => {
	for (const answer of [
		status({ exists: true, version: 1 }),
		status({ key_holders: 2 }),
		status({ key_holders: 0 })
	]) {
		orgOwnership.reset();
		await show(answer);
		expect(notice()).toBeNull();
		await unmount(component!);
		component = undefined;
	}
});

it('goes away at the moment a phrase is stored, and comes back when it is needed again', async () => {
	await show(status({}));
	await vi.waitFor(() => expect(notice()).not.toBeNull());

	h.getOrgOwnership.mockResolvedValue(status({ exists: true, version: 1 }));
	await orgOwnership.refresh();
	await vi.waitFor(() => expect(notice()).toBeNull());

	h.getOrgOwnership.mockResolvedValue(status({}));
	await orgOwnership.refresh();
	await vi.waitFor(() => expect(notice()).not.toBeNull());
});

it('asks nothing and shows nothing for a person who is not an administrator', async () => {
	h.session.isOwner = false;
	h.session.isAdmin = false;
	h.getOrgOwnership.mockResolvedValue(status({}));
	component = mount(OrgOwnershipNotice, { target: document.body });
	await new Promise((r) => setTimeout(r, 0));
	expect(h.getOrgOwnership).not.toHaveBeenCalled();
	expect(notice()).toBeNull();
});

it('shows nothing when the status cannot be read', async () => {
	h.getOrgOwnership.mockRejectedValue(new Error('offline'));
	component = mount(OrgOwnershipNotice, { target: document.body });
	await vi.waitFor(() => expect(orgOwnership.loaded).toBe(true));
	expect(notice()).toBeNull();
});

it('follows the chosen language', async () => {
	await show(status({}));
	await vi.waitFor(() => expect(notice()).not.toBeNull());
	setLocale('nl-NL');
	await vi.waitFor(() =>
		expect(notice()!.textContent).toContain(
			'De organisatiesleutel heeft één houder en geen herstelzin'
		)
	);
	expect(notice()!.textContent).toContain('Een beheerder uitnodigen');
	setLocale('de-DE');
	await vi.waitFor(() => expect(notice()!.textContent).toContain('Administrator einladen'));
});

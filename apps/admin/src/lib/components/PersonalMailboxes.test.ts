// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
import { choices, choose } from '../../test/select';

// Deleting an extra mailbox deletes everything in it, so it asks first, in the app's own dialog
// (never the browser's confirm()), and does nothing until the administrator confirms.

const h = vi.hoisted(() => ({
	listPersonalMailboxes: vi.fn(),
	createPersonalMailbox: vi.fn(),
	deletePersonalMailbox: vi.fn(),
	listMailDomains: vi.fn(),
	getShareCandidates: vi.fn(),
	createKeyMaterial: vi.fn(),
	certify: vi.fn()
}));
vi.mock('$lib/api/personal-mailboxes.js', () => ({
	listPersonalMailboxes: h.listPersonalMailboxes,
	createPersonalMailbox: h.createPersonalMailbox,
	deletePersonalMailbox: h.deletePersonalMailbox
}));
vi.mock('$lib/api/mail-domains.js', () => ({ listMailDomains: h.listMailDomains }));
vi.mock('$lib/api/shared-resources.js', () => ({ getShareCandidates: h.getShareCandidates }));
vi.mock('$lib/crypto/personal-mailbox-crypto.js', () => ({
	createPersonalMailboxKeyMaterial: h.createKeyMaterial
}));
vi.mock('$lib/crypto/org-certify.js', () => ({
	certifyMailboxKey: h.certify,
	mailboxKeyNote: () => ''
}));
vi.mock('$lib/stores/session.svelte.js', () => ({ session: { user: { tenantId: 'tenant-1' } } }));

import PersonalMailboxes from './PersonalMailboxes.svelte';

let component: ReturnType<typeof mount> | undefined;
const box = {
	id: 'pm1',
	name: 'Side',
	address: 'side@acme.test',
	owner_email: 'ann@acme.test',
	provisioning_status: 'ready'
};
const button = (text: string) =>
	[...document.querySelectorAll('button')].find(
		(b) => b.textContent?.replace(/\s+/g, ' ').trim() === text
	);

beforeEach(() => {
	vi.resetAllMocks();
	h.listPersonalMailboxes.mockResolvedValue([box]);
	h.getShareCandidates.mockResolvedValue({ members: [] });
	h.listMailDomains.mockResolvedValue([]);
	vi.stubGlobal(
		'confirm',
		vi.fn(() => {
			throw new Error('native confirm() must not be used');
		})
	);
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
	vi.unstubAllGlobals();
});

it('asks in its own dialog, naming the mailbox, and deletes nothing on cancel', async () => {
	component = mount(PersonalMailboxes, { target: document.body });
	await vi.waitFor(() => expect(button('Delete')).toBeDefined());
	button('Delete')!.click();

	await vi.waitFor(() =>
		expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
			'Delete side@acme.test?'
		)
	);
	expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain('cannot be undone');
	button('Cancel')!.click();
	await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
	expect(h.deletePersonalMailbox).not.toHaveBeenCalled();
});

it('deletes the mailbox once confirmed and reloads the list', async () => {
	h.deletePersonalMailbox.mockResolvedValue(undefined);
	component = mount(PersonalMailboxes, { target: document.body });
	await vi.waitFor(() => expect(button('Delete')).toBeDefined());
	button('Delete')!.click();
	await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());

	const confirmButton = [...document.querySelectorAll('[role="alertdialog"] button')].find(
		(b) => b.textContent?.trim() === 'Delete'
	) as HTMLButtonElement;
	h.listPersonalMailboxes.mockResolvedValue([]);
	confirmButton.click();

	await vi.waitFor(() => expect(h.deletePersonalMailbox).toHaveBeenCalledWith('pm1'));
	await vi.waitFor(() =>
		expect(document.body.textContent).toContain('Nobody has an extra mailbox yet.')
	);
});

it('says so when the delete fails', async () => {
	h.deletePersonalMailbox.mockRejectedValue(new Error('server said no'));
	component = mount(PersonalMailboxes, { target: document.body });
	await vi.waitFor(() => expect(button('Delete')).toBeDefined());
	button('Delete')!.click();
	await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
	(
		[...document.querySelectorAll('[role="alertdialog"] button')].find(
			(b) => b.textContent?.trim() === 'Delete'
		) as HTMLButtonElement
	).click();
	await vi.waitFor(() => expect(document.body.textContent).toContain('server said no'));
});

// The owner's address goes with their key, so the key can be checked against the identity
// that owner published before the mailbox key is wrapped to it; a refused key creates nothing.
it('creates a mailbox for the chosen owner, and creates nothing when the owner key is refused', async () => {
	h.getShareCandidates.mockResolvedValue({
		members: [{ user_id: 'u-ann', email: 'ann@acme.test', wrapping_public_key: 'ANN-MAIL-KEY' }]
	});
	h.listMailDomains.mockResolvedValue(['acme.test']);
	component = mount(PersonalMailboxes, { target: document.body });
	await vi.waitFor(async () =>
		expect((await choices('#pm-owner')).map((o) => o.value)).toContain('u-ann')
	);

	const set = (selector: string, value: string, event: string) => {
		const el = document.querySelector(selector) as HTMLInputElement | HTMLSelectElement;
		el.value = value;
		el.dispatchEvent(new Event(event, { bubbles: true }));
	};
	const fill = async () => {
		await choose('#pm-owner', 'u-ann');
		set('#pm-address', 'Private', 'input');
	};
	const create = () => button('Add mailbox')!;

	h.createKeyMaterial.mockRejectedValueOnce(
		new Error('The key served for ann@acme.test is not the one they certified')
	);
	await fill();
	await vi.waitFor(() => expect(create().disabled).toBe(false));
	create().click();
	await vi.waitFor(() => expect(document.body.textContent).toContain('not the one they certified'));
	expect(h.createPersonalMailbox).not.toHaveBeenCalled();

	h.createKeyMaterial.mockResolvedValueOnce({
		owner_user_id: 'u-ann',
		name: 'private',
		address: 'private@acme.test',
		public_key: 'PUB',
		owner_encrypted_private_key: 'A',
		encrypted_private_key: 'B',
		privateKeyArmor: 'PRIV'
	});
	h.createPersonalMailbox.mockResolvedValue({ id: 'pm-new' });
	h.certify.mockResolvedValue({ status: 'certified' });
	await fill();
	create().click();
	await vi.waitFor(() => expect(h.createPersonalMailbox).toHaveBeenCalledTimes(1));
	// The organization vouches for the new mailbox's key, with the key made here.
	await vi.waitFor(() =>
		expect(h.certify).toHaveBeenCalledWith({
			orgId: 'tenant-1',
			resourceId: 'pm-new',
			address: 'private@acme.test',
			publicKeyArmor: 'PUB'
		})
	);
	expect(h.createKeyMaterial).toHaveBeenLastCalledWith({
		ownerUserId: 'u-ann',
		ownerEmail: 'ann@acme.test',
		ownerMailPublicKey: 'ANN-MAIL-KEY',
		name: 'private',
		address: 'private@acme.test'
	});
});

it('shows provisioning states and a domain choice without changing stored addresses', async () => {
	h.listPersonalMailboxes.mockResolvedValue([
		{ ...box, provisioning_status: 'error' },
		{ ...box, id: 'pm2', provisioning_status: 'pending' }
	]);
	h.getShareCandidates.mockResolvedValue({
		members: [{ user_id: 'ann', email: 'ann@acme.test', wrapping_public_key: 'KEY' }]
	});
	h.listMailDomains.mockResolvedValue(['acme.test', 'other.test']);
	component = mount(PersonalMailboxes, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('#pm-name')).not.toBeNull());
	expect(await choices('button[role="combobox"][aria-label]')).toHaveLength(2);
	// The administrator can choose the other domain for the new address.
	await choose('button[role="combobox"][aria-label]', 'other.test');
	expect(
		document.querySelector<HTMLElement>('button[role="combobox"][aria-label]')!.dataset.value
	).toBe('other.test');
	expect(document.body.textContent).toContain('side@acme.test');
});
it('explains the per-member limit when every eligible owner already has three mailboxes', async () => {
	h.listPersonalMailboxes.mockResolvedValue(
		[0, 1, 2].map((i) => ({ ...box, id: 'pm' + i, owner_user_id: 'ann' }))
	);
	h.getShareCandidates.mockResolvedValue({
		members: [{ user_id: 'ann', email: 'ann@acme.test', wrapping_public_key: 'KEY' }]
	});
	h.listMailDomains.mockResolvedValue(['acme.test']);
	component = mount(PersonalMailboxes, { target: document.body });
	await vi.waitFor(() => expect(document.body.textContent).toMatch(/3/));
	expect(document.querySelector('#pm-owner')).toBeNull();
});

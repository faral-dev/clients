// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import { setLocale } from '@faral/i18n';

// The organization key screen: creating the key and replacing it. Both make a new key in this
// browser, which is the moment the administrator vouches for it, and the screen says whether
// that worked. The crypto and the server are stand-ins; they have their own tests.

const h = vi.hoisted(() => ({
	getOrgKeyStatus: vi.fn(),
	getOrgRotationBundle: vi.fn(),
	rotateOrgKey: vi.fn(),
	provisionOrgKey: vi.fn(),
	buildOrgRotation: vi.fn(),
	buildInitialOrgKey: vi.fn(),
	certifyOrgKey: vi.fn(),
	storeMailboxStatements: vi.fn(),
	rekeySharedResources: vi.fn(),
	session: {
		isOwner: true,
		user: { tenantId: 'org-1', tenantSlug: 'acme' } as {
			tenantId?: string;
			tenantSlug?: string;
		} | null
	}
}));

vi.mock('$lib/stores/session.svelte.js', () => ({ session: h.session }));
vi.mock('$lib/api/org-key.js', () => ({
	getOrgKeyStatus: h.getOrgKeyStatus,
	getOrgRotationBundle: h.getOrgRotationBundle,
	rotateOrgKey: h.rotateOrgKey,
	provisionOrgKey: h.provisionOrgKey
}));
vi.mock('$lib/crypto/org-rotation.js', () => ({
	buildOrgRotation: h.buildOrgRotation,
	buildInitialOrgKey: h.buildInitialOrgKey,
	departingKeyHolders: () => ['left@acme.test']
}));
vi.mock('$lib/crypto/vault.svelte.js', () => ({ vault: { unlocked: true } }));
// The status of the recovery phrase is read again after a replacement; it has its own tests.
vi.mock('$lib/stores/org-ownership.svelte.js', () => ({
	orgOwnership: { refresh: vi.fn(async () => {}) }
}));
vi.mock('$lib/crypto/org-certify.js', () => ({
	certifyOrgKey: h.certifyOrgKey,
	storeMailboxStatements: h.storeMailboxStatements
}));
// Replacing the shared keys after a rotation has its own tests (crypto/access.test.ts).
vi.mock('$lib/crypto/access.js', () => ({
	rekeySharedResources: h.rekeySharedResources,
	rekeyNote: (o: { replaced: string[]; failed: { name: string }[] }) =>
		(o.replaced.length ? ` ${o.replaced.length} shared keys replaced.` : '') +
		o.failed.map((f) => ` ${f.name} still has its old key.`).join('')
}));

import OrgKey from './OrgKey.svelte';

let component: ReturnType<typeof mount> | undefined;
const button = (text: string) =>
	[...document.querySelectorAll('button')].find(
		(b) => b.textContent?.replace(/\s+/g, ' ').trim() === text
	);
const text = () => document.body.textContent?.replace(/\s+/g, ' ') ?? '';

beforeEach(() => {
	setLocale('en');
	vi.resetAllMocks();
	h.session.isOwner = true;
	h.session.user = { tenantId: 'org-1', tenantSlug: 'acme' };
	h.certifyOrgKey.mockResolvedValue({ status: 'certified' });
	h.storeMailboxStatements.mockResolvedValue({ stored: 0, failed: 0 });
	h.rekeySharedResources.mockResolvedValue({ replaced: [], failed: [] });
});
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

async function openCreate() {
	h.getOrgKeyStatus.mockResolvedValue({ has_org_key: false });
	component = mount(OrgKey, { target: document.body });
	await vi.waitFor(() => expect(button('Create the organization key')).toBeDefined());
	button('Create the organization key')!.click();
	await vi.waitFor(() =>
		expect(document.body.textContent).toContain('Create the organization key?')
	);
}
const confirmCreate = () =>
	[...document.querySelectorAll('.org-confirm button.btn--primary')][0] as HTMLButtonElement;

it('creates the key, vouches for the key it made, and says so', async () => {
	h.buildInitialOrgKey.mockResolvedValue({
		public_key: 'NEW-ORG-PUB',
		encrypted_org_private_key: 'A',
		org_encrypted_private_key: 'B'
	});
	h.provisionOrgKey.mockResolvedValue({ status: 'created' });
	await openCreate();
	confirmCreate().click();

	await vi.waitFor(() => expect(text()).toContain('Organization key created.'));
	expect(h.buildInitialOrgKey).toHaveBeenCalledWith('org-1', 'acme');
	// The public key that was generated here, not one fetched afterwards.
	expect(h.certifyOrgKey).toHaveBeenCalledWith('org-1', 'NEW-ORG-PUB');
	expect(text()).toContain('You have certified the key');
});

it('says when the new key could not be certified, and why', async () => {
	h.buildInitialOrgKey.mockResolvedValue({
		public_key: 'NEW-ORG-PUB',
		encrypted_org_private_key: 'A',
		org_encrypted_private_key: 'B'
	});
	h.provisionOrgKey.mockResolvedValue({ status: 'created' });
	h.certifyOrgKey.mockResolvedValue({ status: 'skipped', reason: 'Your keys are locked' });
	await openCreate();
	confirmCreate().click();

	await vi.waitFor(() => expect(text()).toContain('Organization key created.'));
	expect(text()).toContain('The key is not certified yet (Your keys are locked)');
});

it('creates nothing and vouches for nothing when the server refuses the key', async () => {
	h.buildInitialOrgKey.mockResolvedValue({
		public_key: 'NEW-ORG-PUB',
		encrypted_org_private_key: 'A',
		org_encrypted_private_key: 'B'
	});
	h.provisionOrgKey.mockRejectedValue(new Error('the organization already has a key'));
	await openCreate();
	confirmCreate().click();

	await vi.waitFor(() => expect(text()).toContain('the organization already has a key'));
	expect(h.certifyOrgKey).not.toHaveBeenCalled();

	// No organization on the session: nothing is generated.
	h.session.user = null;
	confirmCreate().click();
	await vi.waitFor(() => expect(text()).toContain('No organization on this session'));
	expect(h.buildInitialOrgKey).toHaveBeenCalledTimes(1);
});

async function openRotation() {
	h.getOrgKeyStatus.mockResolvedValue({
		has_org_key: true,
		rotation_count: 0,
		key_holders: ['owner@acme.test'],
		escrowed_users: 2
	});
	h.getOrgRotationBundle.mockResolvedValue({
		org_id: 'org-1',
		new_admins: [{ email: 'owner@acme.test' }],
		recovery_keys: [{}, {}],
		resource_keys: [{}]
	});
	component = mount(OrgKey, { target: document.body });
	await vi.waitFor(() => expect(document.querySelectorAll('button').length).toBeGreaterThan(0));
	const start = [...document.querySelectorAll('button')].find((b) =>
		/replace|rotate/i.test(b.textContent ?? '')
	)!;
	start.click();
	await vi.waitFor(() =>
		expect(document.body.textContent).toContain('Replace the organization key?')
	);
}

// A statement the rotation could not make again is reported like one the server refused: in
// both cases the mailbox is no longer confirmed.
it('says so when a mailbox loses its confirmation in the rotation', async () => {
	h.buildOrgRotation.mockResolvedValue({
		payload: { public_key: 'ROTATED-PUB' },
		counts: { admins: 1, members: 2, resourceVersions: 1 },
		mailboxStatements: [],
		mailboxStatementsLost: ['mbx-lost']
	});
	h.rotateOrgKey.mockResolvedValue({ status: 'rotated', admins: 1 });
	await openRotation();
	button('Replace the key')!.click();
	await vi.waitFor(() => expect(text()).toContain('Organization key replaced.'));
	expect(text()).toContain(
		'Mailboxes that could not be confirmed again: 1. Replace their keys to confirm them.'
	);
});

// Whoever held the old organization key could open the shared keys, so a rotation replaces
// them too. A mailbox that got a new key needs no statement about its old one.
it('replaces every shared key after the rotation and reports each outcome', async () => {
	h.buildOrgRotation.mockResolvedValue({
		payload: { public_key: 'ROTATED-PUB' },
		counts: { admins: 1, members: 2, resourceVersions: 3 },
		mailboxStatements: [
			{ resource_id: 'mbx-rekeyed', version: 2, certification: 'QQ==' },
			{ resource_id: 'mbx-personal', version: 1, certification: 'Qg==' }
		],
		mailboxStatementsLost: ['mbx-rekeyed', 'mbx-stuck']
	});
	h.rotateOrgKey.mockResolvedValue({ status: 'rotated', admins: 1 });
	h.rekeySharedResources.mockResolvedValue({
		replaced: ['mbx-rekeyed', 'cal-1'],
		failed: [{ id: 'mbx-stuck', name: 'Support', reason: 'offline' }]
	});
	await openRotation();
	button('Replace the key')!.click();

	await vi.waitFor(() => expect(text()).toContain('Organization key replaced.'));
	expect(h.rekeySharedResources).toHaveBeenCalledWith('org-1');
	expect(text()).toContain('2 shared keys replaced.');
	expect(text()).toContain('Support still has its old key.');
	// Only what was not re-keyed has its old statement stored again...
	expect(h.storeMailboxStatements).toHaveBeenCalledWith([
		{ resource_id: 'mbx-personal', version: 1, certification: 'Qg==' }
	]);
	// ...and only a mailbox that was not re-keyed counts as having lost its confirmation.
	expect(text()).toContain(
		'Mailboxes that could not be confirmed again: 1. Replace their keys to confirm them.'
	);
});

it('replaces the key, vouches for the new one, and reports what moved', async () => {
	h.buildOrgRotation.mockResolvedValue({
		payload: { public_key: 'ROTATED-PUB' },
		counts: { admins: 1, members: 2, resourceVersions: 1 },
		mailboxStatements: [{ resource_id: 'mbx', version: 2, certification: 'Qw==' }],
		mailboxStatementsLost: []
	});
	h.rotateOrgKey.mockResolvedValue({ status: 'rotated', admins: 1 });
	await openRotation();
	button('Replace the key')!.click();

	await vi.waitFor(() => expect(text()).toContain('Organization key replaced.'));
	expect(h.certifyOrgKey).toHaveBeenCalledWith('org-1', 'ROTATED-PUB');
	expect(text()).toContain(
		'Administrators holding the new key: 1. Accounts whose keys were re-encrypted for it: 2. Shared keys re-encrypted for it: 1.'
	);
	expect(text()).toContain('You have certified the key');
	// Mailboxes the old key vouched for are vouched for again, with the statements the
	// rotation made.
	expect(h.storeMailboxStatements).toHaveBeenCalledWith([
		{ resource_id: 'mbx', version: 2, certification: 'Qw==' }
	]);
	expect(text()).not.toContain('could not be confirmed again');
});

it('says when a shared mailbox could not be confirmed again after the rotation', async () => {
	h.buildOrgRotation.mockResolvedValue({
		payload: { public_key: 'ROTATED-PUB' },
		counts: { admins: 1, members: 2, resourceVersions: 1 },
		mailboxStatements: [],
		mailboxStatementsLost: []
	});
	h.rotateOrgKey.mockResolvedValue({ status: 'rotated', admins: 1 });
	h.storeMailboxStatements.mockResolvedValue({ stored: 1, failed: 2 });
	await openRotation();
	button('Replace the key')!.click();
	await vi.waitFor(() => expect(text()).toContain('Organization key replaced.'));
	expect(text()).toContain('Mailboxes that could not be confirmed again: 2');
});

it('does not vouch for a key the server did not accept', async () => {
	h.buildOrgRotation.mockResolvedValue({
		payload: { public_key: 'ROTATED-PUB' },
		counts: { admins: 1, members: 2, resourceVersions: 1 },
		mailboxStatements: [],
		mailboxStatementsLost: []
	});
	h.rotateOrgKey.mockRejectedValue(new Error('the rotation bundle is out of date'));
	await openRotation();
	button('Replace the key')!.click();

	await vi.waitFor(() => expect(text()).toContain('the rotation bundle is out of date'));
	expect(h.certifyOrgKey).not.toHaveBeenCalled();
});

// The ownership key that the server showed did not pass its check: the browser stops before a
// new key exists, and the administrator reads why in their own language.
it.each([
	['en', 'The ownership key of the organization could not be verified'],
	['nl-NL', 'De eigendomssleutel van de organisatie kon niet worden gecontroleerd'],
	['de-DE', 'Der Eigentumsschlüssel der Organisation konnte nicht überprüft werden']
] as const)(
	'says that nothing was changed when the ownership key is refused (%s)',
	async (locale, sentence) => {
		const { OwnershipKeyError } = await import('@faral/keys/trust');
		await openRotation();
		setLocale(locale);
		await tick();
		h.buildOrgRotation.mockImplementation(async () => {
			throw new OwnershipKeyError('the owner changed');
		});
		(document.querySelector('.org-confirm button.btn--primary') as HTMLButtonElement).click();

		await vi.waitFor(() => expect(document.querySelector('.msg--error')).not.toBeNull());
		expect(document.querySelector('.msg--error')!.textContent).toContain(sentence);
		expect(text()).not.toContain('the owner changed');
		expect(h.rotateOrgKey).not.toHaveBeenCalled();
		expect(h.certifyOrgKey).not.toHaveBeenCalled();
		expect(h.rekeySharedResources).not.toHaveBeenCalled();
	}
);

for (const failed of [0, 1, 2]) {
	it(`preserves the mailbox-warning condition in Dutch with ${failed} failures`, async () => {
		h.buildOrgRotation.mockResolvedValue({
			payload: { public_key: 'ROTATED-PUB' },
			counts: { admins: 1, members: 2, resourceVersions: 1 },
			mailboxStatements: [],
			mailboxStatementsLost: []
		});
		h.rotateOrgKey.mockResolvedValue({ status: 'rotated', admins: 1 });
		h.storeMailboxStatements.mockResolvedValue({ stored: 1, failed });
		await openRotation();
		setLocale('nl-NL');
		await tick();
		(document.querySelector('.org-confirm button.btn--primary') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(text()).toContain('Organisatiesleutel vervangen.'));
		if (failed)
			expect(text()).toContain(`Postvakken die niet opnieuw konden worden bevestigd: ${failed}.`);
		else expect(text()).not.toContain('Postvakken die niet opnieuw konden worden bevestigd');
	});
}

it.each([false, true])(
	'explains recovery to a non-owner with existing key=%s',
	async (has_org_key) => {
		h.session.isOwner = false;
		h.getOrgKeyStatus.mockResolvedValue({
			has_org_key,
			rotation_count: 2,
			escrowed_users: 1,
			key_holders: ['owner@acme.test']
		});
		component = mount(OrgKey, { target: document.body });
		await vi.waitFor(() => expect(h.getOrgKeyStatus).toHaveBeenCalled());
		await tick();
		await tick();
		expect(button('Create the organization key')).toBeUndefined();
		expect(document.querySelector('.org-text')).not.toBeNull();
	}
);

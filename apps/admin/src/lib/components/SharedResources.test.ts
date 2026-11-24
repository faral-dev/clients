// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import { chosen, choices, choose } from '../../test/select';

/** Give ann the lowest access level that is not "none". */
async function giveAccess() {
	const access = '[aria-label="Access for ann@acme.test"]';
	await choose(access, (await choices(access)).find((o) => o.value && o.value !== 'none')!.value);
}

const h = vi.hoisted(() => ({
	get: vi.fn(),
	post: vi.fn(),
	wrap: vi.fn(),
	history: vi.fn(),
	del: vi.fn(),
	create: vi.fn(),
	certify: vi.fn(),
	replace: vi.fn(),
	domains: vi.fn()
}));
vi.mock('$lib/api.js', () => ({ api: { get: h.get, post: h.post, delete: h.del } }));
vi.mock('$lib/stores/session.svelte.js', () => ({ session: { user: { tenantId: 'tenant' } } }));
vi.mock('$lib/crypto/vault.svelte.js', () => ({ vault: { unlocked: true } }));
vi.mock('$lib/crypto/resource-crypto.js', () => ({
	wrapForMember: h.wrap,
	allowOlderMessages: h.history,
	createResourceKeyMaterial: h.create
}));
vi.mock('$lib/api/mail-domains.js', () => ({ listMailDomains: h.domains }));
vi.mock('$lib/crypto/org-certify.js', () => ({
	certifyMailboxKey: h.certify,
	mailboxKeyNote: (o: { status: string; reason?: string } | null) =>
		!o || o.status === 'certified' ? '' : ` Its key is not confirmed (${o.reason}).`,
	calendarKeyNote: (o: { status: string; reason?: string } | null) =>
		o?.status === 'certified' ? '' : ` Its key is not signed (${o?.reason}).`
}));
vi.mock('$lib/crypto/access.js', async (original) => ({
	...(await original<typeof import('$lib/crypto/access.js')>()),
	replaceResourceKey: h.replace
}));
import SharedResources from './SharedResources.svelte';

let component: ReturnType<typeof mount>;
beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal('localStorage', {
		getItem: vi.fn(() => null),
		setItem: vi.fn(),
		removeItem: vi.fn()
	});
	h.wrap.mockResolvedValue('wrapped');
	h.domains.mockResolvedValue(['example.com']);
	h.post.mockResolvedValue({});
});
afterEach(async () => {
	if (component) await unmount(component);
	document.body.innerHTML = '';
});

it('offers an explicit mailbox action with mailbox fields and candidates', async () => {
	h.get.mockImplementation(async (p: string) =>
		p.includes('/candidates?') ? { members: [], org_public_key: 'org' } : []
	);
	component = mount(SharedResources, { target: document.body });
	await vi.waitFor(() =>
		expect(
			[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'New mailbox')
				?.disabled
		).toBe(false)
	);
	[...document.querySelectorAll('button')]
		.find((b) => b.textContent?.trim() === 'New mailbox')!
		.click();
	await vi.waitFor(() =>
		expect(h.get).toHaveBeenCalledWith('/admin/shared-resources/candidates?type=mailbox')
	);
	expect(document.querySelector('#shared-address')).not.toBeNull();
	expect(chosen('#shared-type')).toBe('mailbox');
});

it('opens the access panel without depending on the creation form candidates', async () => {
	const resource = {
		id: 'r',
		name: 'Hello',
		type: 'mailbox',
		current_key_version: 1,
		provisioning_status: 'ready'
	};
	h.get.mockImplementation(async (p: string) => {
		if (p.includes('/candidates?')) return { members: [], org_public_key: 'org' };
		if (p.endsWith('/shared-resources')) return [resource];
		if (p.endsWith('/access/directory'))
			return {
				directory: {
					members: [],
					departments: [],
					groups: [],
					manual: [],
					department_groups: [],
					resources: [resource],
					grants: []
				},
				operation: null
			};
		throw new Error(`Unexpected GET ${p}`);
	});
	component = mount(SharedResources, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('.shared-row')).not.toBeNull());
	(document.querySelector('.shared-row') as HTMLButtonElement).click();
	await vi.waitFor(() => expect(document.body.textContent).toContain('Effective people'));
	expect(h.get).toHaveBeenCalledWith('/admin/access/directory');
	(document.querySelector('.shared-row') as HTMLButtonElement).click();
	await tick();
	expect(document.querySelector('.shared-detail')).toBeNull();
});

it('deletes only after confirming the themed dialog', async () => {
	HTMLDialogElement.prototype.showModal = function () {
		this.setAttribute('open', '');
	};
	HTMLDialogElement.prototype.close = function () {
		this.removeAttribute('open');
	};
	const resource = {
		id: 'r',
		name: 'Hello',
		type: 'mailbox',
		current_key_version: 1,
		provisioning_status: 'ready'
	};
	h.get.mockImplementation(async (p: string) => {
		if (p.includes('/candidates?')) return { members: [], org_public_key: 'org' };
		if (p.endsWith('/shared-resources')) return [resource];
		if (p.endsWith('/access/directory'))
			return {
				directory: {
					members: [],
					departments: [],
					groups: [],
					manual: [],
					department_groups: [],
					resources: [resource],
					grants: []
				},
				operation: null
			};
		throw new Error(p);
	});
	component = mount(SharedResources, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('.shared-row')).not.toBeNull());
	(document.querySelector('.shared-row') as HTMLButtonElement).click();
	await tick();
	[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Delete')!.click();
	await tick();
	expect(h.del).not.toHaveBeenCalled();
	const dialog = document.querySelector('dialog')!;
	expect(dialog.textContent).toContain('content and keys are removed for everyone');
	[...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Delete')!.click();
	await vi.waitFor(() => expect(h.del).toHaveBeenCalledWith('/admin/shared-resources/r'));
	expect(document.querySelector('dialog')).toBeNull();
});

// The organization id goes with the key material, so the organization key can be checked
// against its administrators' certifications before the new key is escrowed to it. A key that
// fails the check creates nothing.
it('creates a calendar for the session organization, and creates nothing when a key is refused', async () => {
	h.get.mockImplementation(async (p: string) =>
		p.includes('/candidates?')
			? {
					members: [{ user_id: 'u1', email: 'ann@acme.test', wrapping_public_key: 'ANN-KEY' }],
					org_public_key: 'ORG-PUB'
				}
			: []
	);
	component = mount(SharedResources, { target: document.body });
	const button = (label: string) =>
		[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
	await vi.waitFor(() => expect(button('New calendar')?.disabled).toBe(false));
	button('New calendar')!.click();
	await vi.waitFor(() =>
		expect(document.querySelector('[aria-label="Access for ann@acme.test"]')).not.toBeNull()
	);

	const fill = async () => {
		const name = document.querySelector('#shared-cal-name') as HTMLInputElement;
		name.value = 'Team';
		name.dispatchEvent(new Event('input', { bubbles: true }));
		await giveAccess();
	};

	h.create.mockRejectedValueOnce(
		new Error(
			'The organization key that was served is not one an administrator you know has certified.'
		)
	);
	await fill();
	await tick();
	button('Create calendar')!.click();
	await vi.waitFor(() =>
		expect(document.body.textContent).toContain('not one an administrator you know has certified')
	);
	expect(h.post).not.toHaveBeenCalled();

	h.create.mockResolvedValueOnce({
		public_key: 'PUB',
		org_encrypted_private_key: 'ESCROW',
		members: [{ user_id: 'u1', encrypted_private_key: 'W' }],
		privateKeyArmor: 'PRIV'
	});
	await fill();
	await tick();
	button('Create calendar')!.click();
	await vi.waitFor(() => expect(h.post).toHaveBeenCalled());
	const args = h.create.mock.calls.at(-1)!;
	expect(args[0]).toBe('Team');
	expect(args[1]).toBe('ORG-PUB');
	expect(args[2]).toEqual([
		{ user_id: 'u1', email: 'ann@acme.test', wrapping_public_key: 'ANN-KEY' }
	]);
	expect(args[5]).toBe('tenant');
});

// A calendar has no address, and its key is signed all the same: members' apps refuse a key the
// organization did not sign. When it could not be signed, the administrator is told at once.
it('signs the key of a new calendar, and says so when it could not', async () => {
	h.get.mockImplementation(async (p: string) =>
		p.includes('/candidates?')
			? {
					members: [{ user_id: 'u1', email: 'ann@acme.test', wrapping_public_key: 'ANN-KEY' }],
					org_public_key: 'ORG-PUB'
				}
			: []
	);
	h.post.mockResolvedValue({ id: 'cal-1' });
	h.create.mockResolvedValue({
		public_key: 'PUB',
		org_encrypted_private_key: 'ESCROW',
		members: [{ user_id: 'u1', encrypted_private_key: 'W' }],
		privateKeyArmor: 'PRIV'
	});
	component = mount(SharedResources, { target: document.body });
	const button = (label: string) =>
		[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
	const create = async () => {
		await vi.waitFor(() => expect(button('New calendar')?.disabled).toBe(false));
		button('New calendar')!.click();
		await vi.waitFor(() =>
			expect(document.querySelector('[aria-label="Access for ann@acme.test"]')).not.toBeNull()
		);
		const name = document.querySelector('#shared-cal-name') as HTMLInputElement;
		name.value = 'Team';
		name.dispatchEvent(new Event('input', { bubbles: true }));
		await giveAccess();
		button('Create calendar')!.click();
	};

	h.certify.mockResolvedValueOnce({ status: 'certified' });
	await create();
	await vi.waitFor(() => expect(document.body.textContent).toContain('Shared calendar created.'));
	// By its id: no address is sent for a calendar.
	expect(h.certify).toHaveBeenCalledWith({
		orgId: 'tenant',
		resourceId: 'cal-1',
		address: undefined,
		publicKeyArmor: 'PUB'
	});
	expect(document.body.textContent).not.toContain('not signed');

	h.certify.mockResolvedValueOnce({ status: 'skipped', reason: 'Your keys are locked' });
	await create();
	await vi.waitFor(() =>
		expect(document.body.textContent).toContain('Its key is not signed (Your keys are locked).')
	);
});

it('replaces the key of a resource on request, and says how it went', async () => {
	const resource = {
		id: 'r',
		name: 'Hello',
		type: 'mailbox',
		address: 'hello@acme.test',
		current_key_version: 1,
		provisioning_status: 'ready'
	};
	h.get.mockImplementation(async (p: string) => {
		if (p.includes('/candidates?')) return { members: [], org_public_key: 'org' };
		if (p.endsWith('/shared-resources')) return [resource];
		if (p.endsWith('/access/directory'))
			return {
				directory: {
					members: [],
					departments: [],
					groups: [],
					manual: [],
					department_groups: [],
					resources: [resource],
					grants: []
				},
				operation: null
			};
		throw new Error(`Unexpected GET ${p}`);
	});
	component = mount(SharedResources, { target: document.body });
	const button = (label: string) =>
		[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
	await vi.waitFor(() => expect(document.querySelector('.shared-row')).not.toBeNull());
	(document.querySelector('.shared-row') as HTMLButtonElement).click();
	await vi.waitFor(() => expect(button('Replace key')).toBeTruthy());

	h.replace.mockResolvedValueOnce(null);
	button('Replace key')!.click();
	await vi.waitFor(() =>
		expect(document.body.textContent).toContain('Hello has a new key, signed by your organization.')
	);
	expect(h.replace).toHaveBeenCalledWith('tenant', 'r');

	h.replace.mockResolvedValueOnce('Unlock your keys first.');
	// The button is back once the list was read again.
	await vi.waitFor(() => expect(button('Replace key')?.disabled).toBe(false));
	button('Replace key')!.click();
	await vi.waitFor(() =>
		expect(document.body.textContent).toContain(
			'The key of Hello was not replaced: Unlock your keys first.'
		)
	);
});

// A new shared mailbox's key is vouched for by the organization, with the key and the address
// this browser just made, and without asking for a password. If that could not be done, the
// administrator is told in a sentence.
it('vouches for a new mailbox key, and says so when it could not', async () => {
	h.get.mockImplementation(async (p: string) =>
		p.includes('/candidates?')
			? {
					members: [{ user_id: 'u1', email: 'ann@acme.test', wrapping_public_key: 'ANN-KEY' }],
					org_public_key: 'ORG-PUB'
				}
			: []
	);
	h.post.mockResolvedValue({ id: 'new-mailbox' });
	h.create.mockResolvedValue({
		public_key: 'MAILBOX-PUB',
		org_encrypted_private_key: 'ESCROW',
		members: [],
		privateKeyArmor: 'PRIV'
	});
	h.certify.mockResolvedValue({ status: 'skipped', reason: 'Your keys are locked' });
	component = mount(SharedResources, { target: document.body });
	const button = (label: string) =>
		[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
	await vi.waitFor(() => expect(button('New mailbox')?.disabled).toBe(false));
	button('New mailbox')!.click();
	await vi.waitFor(() =>
		expect(document.querySelector('[aria-label="Access for ann@acme.test"]')).not.toBeNull()
	);

	const set = (el: Element | null, value: string, event: string) => {
		(el as HTMLInputElement).value = value;
		el!.dispatchEvent(new Event(event, { bubbles: true }));
	};
	set(document.querySelector('#shared-cal-name'), 'Support', 'input');
	set(document.querySelector('#shared-address'), 'Support', 'input');
	await giveAccess();
	button('Create mailbox')!.click();

	await vi.waitFor(() => expect(h.certify).toHaveBeenCalled());
	expect(h.certify).toHaveBeenCalledWith({
		orgId: 'tenant',
		resourceId: 'new-mailbox',
		address: 'support@example.com',
		publicKeyArmor: 'MAILBOX-PUB'
	});
	await vi.waitFor(() =>
		expect(document.body.textContent).toContain('Its key is not confirmed (Your keys are locked).')
	);
});

it.each(['error', 'pending'])(
	'shows provisioning status %s and retries failed provisioning',
	async (status) => {
		const resource = {
			id: 'r',
			name: 'Team',
			type: 'mailbox',
			current_key_version: 1,
			provisioning_status: status,
			provisioning_error: status === 'error' ? 'Server unavailable' : undefined
		};
		h.get.mockImplementation(async (p: string) =>
			p.endsWith('/shared-resources')
				? [resource]
				: p.endsWith('/access/directory')
					? {
							directory: {
								members: [],
								departments: [],
								groups: [],
								manual: [],
								department_groups: [],
								resources: [resource],
								grants: []
							},
							operation: null
						}
					: { members: [] }
		);
		component = mount(SharedResources, { target: document.body });
		await vi.waitFor(() => expect(document.querySelector('.shared-row')).not.toBeNull());
		(document.querySelector('.shared-row') as HTMLButtonElement).click();
		await tick();
		if (status === 'error') {
			await vi.waitFor(() => expect(document.body.textContent).toContain('Server unavailable'));
			const retry = [...document.querySelectorAll('button')].find((b) =>
				/Try again/.test(b.textContent ?? '')
			)!;
			retry.click();
			await vi.waitFor(() => expect(h.post).toHaveBeenCalled());
		} else expect(document.body.textContent).toContain('Setting up');
	}
);
it('does not generate a resource key when the new calendar has no name', async () => {
	h.get.mockImplementation(async (p: string) =>
		p.includes('/candidates?') ? { members: [], org_public_key: 'ORG' } : []
	);
	component = mount(SharedResources, { target: document.body });
	const button = (name: string) =>
		[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!;
	await vi.waitFor(() => expect(button('New calendar')?.disabled).toBe(false));
	button('New calendar').click();
	await vi.waitFor(() => expect(document.querySelector('#shared-cal-name')).not.toBeNull());
	button('Create calendar').click();
	await tick();
	expect(h.create).not.toHaveBeenCalled();
	expect(document.body.textContent).toMatch(/name/);
});

// The create form has three kinds of dropdown: what to share, the domain of a mailbox address
// (only when there is more than one), and the access of each member.
it('creates a mailbox on the chosen domain, and reloads the members when the type changes', async () => {
	h.domains.mockResolvedValue(['example.com', 'other.test']);
	h.get.mockImplementation(async (p: string) =>
		p.includes('/candidates?')
			? {
					members: [
						{ user_id: 'u1', email: 'ann@acme.test', wrapping_public_key: 'ANN-KEY' },
						{ user_id: 'u2', email: 'bob@acme.test', unavailable_reason: 'Has not signed in yet' }
					],
					org_public_key: 'ORG-PUB'
				}
			: []
	);
	h.post.mockResolvedValue({ id: 'new-mailbox' });
	h.create.mockResolvedValue({
		public_key: 'MAILBOX-PUB',
		org_encrypted_private_key: 'ESCROW',
		members: [],
		privateKeyArmor: 'PRIV'
	});
	h.certify.mockResolvedValue({ status: 'certified' });
	component = mount(SharedResources, { target: document.body });
	const button = (label: string) =>
		[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
	await vi.waitFor(() => expect(button('New mailbox')?.disabled).toBe(false));
	button('New mailbox')!.click();
	await vi.waitFor(() =>
		expect(document.querySelector('[aria-label="Access for ann@acme.test"]')).not.toBeNull()
	);

	// A member without a key gets no dropdown, and the reason is shown.
	expect(document.querySelector('[aria-label="Access for bob@acme.test"]')).toBeNull();
	expect(document.body.textContent).toContain('Has not signed in yet');

	const domain = '[aria-label="Mailbox domain"]';
	expect(chosen(domain)).toBe('example.com');
	expect(await choices(domain)).toEqual([
		{ value: 'example.com', label: '@example.com' },
		{ value: 'other.test', label: '@other.test' }
	]);
	await choose(domain, 'other.test');

	const set = (selector: string, value: string) => {
		const el = document.querySelector(selector) as HTMLInputElement;
		el.value = value;
		el.dispatchEvent(new Event('input', { bubbles: true }));
	};
	set('#shared-cal-name', 'Support');
	set('#shared-address', 'Support');
	await giveAccess();
	button('Create mailbox')!.click();
	await vi.waitFor(() => expect(h.certify).toHaveBeenCalled());
	expect(h.certify.mock.calls[0][0].address).toBe('support@other.test');

	// The other type wraps to another member key: the members are asked for again.
	button('New mailbox')!.click();
	await vi.waitFor(() => expect(document.querySelector('#shared-type')).not.toBeNull());
	await choose('#shared-type', 'calendar');
	await vi.waitFor(() =>
		expect(h.get).toHaveBeenCalledWith('/admin/shared-resources/candidates?type=calendar')
	);
	expect(chosen('#shared-type')).toBe('calendar');
	expect(document.querySelector('#shared-address')).toBeNull();
});

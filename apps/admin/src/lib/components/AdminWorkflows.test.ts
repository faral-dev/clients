// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { choices, choose, chosen } from '../../test/select';
import { mount, unmount, tick } from 'svelte';
const h = vi.hoisted(() => ({
	listDomains: vi.fn(),
	getDomain: vi.fn(),
	deleteDomain: vi.fn(),
	listInvites: vi.fn(),
	createInvite: vi.fn(),
	error: vi.fn(),
	listMembers: vi.fn(),
	listDepartments: vi.fn(),
	createDepartment: vi.fn(),
	updateDepartment: vi.fn(),
	deleteDepartment: vi.fn(),
	createDomain: vi.fn(),
	verifyDomain: vi.fn(),
	activateDomain: vi.fn()
}));
vi.mock('$lib/api.js', () => ({ admin: h }));
// The fingerprint of the organization key this browser holds. A test sets it to null for
// locked keys.
const PRINT = 'cd34'.repeat(16);
const link = vi.hoisted(() => ({ fingerprint: 'cd34'.repeat(16) as string | null }));
vi.mock('$lib/crypto/invite-link.js', async (original) => ({
	...(await original<typeof import('$lib/crypto/invite-link.js')>()),
	orgKeyFingerprint: async () => link.fingerprint
}));
vi.mock('$lib/api/mail-domains.js', () => ({
	listMailDomains: async () => ['example.test', 'second.test']
}));
vi.mock('$lib/stores/toast.svelte.js', () => ({ toast: { error: h.error, success: vi.fn() } }));
import Domains from '../../routes/domains/+page.svelte';
import Invites from '../../routes/invites/+page.svelte';
import Members from '../../routes/members/+page.svelte';
import Departments from '../../routes/departments/+page.svelte';
let component: ReturnType<typeof mount>;
const domain = {
	id: 'd1',
	domain: 'example.com',
	stalwart_configured: true,
	txt_verified: true,
	mx_verified: true,
	spf_verified: true,
	dkim_verified: true,
	dmarc_verified: true
};
const record = { type: 'TXT', host: '@', value: 'test', verified: true };
beforeEach(() => {
	vi.resetAllMocks();
	const data = new Map<string, string>();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => data.get(k) ?? null,
		setItem: (k: string, v: string) => data.set(k, v),
		removeItem: (k: string) => data.delete(k)
	});
	h.listDomains.mockResolvedValue([domain]);
	h.getDomain.mockResolvedValue({
		...domain,
		dns_records: Object.fromEntries(
			['txt_verification', 'mx', 'spf', 'dkim', 'dmarc'].map((k) => [k, record])
		)
	});
	h.listInvites.mockResolvedValue([]);
	vi.stubGlobal(
		'confirm',
		vi.fn(() => {
			throw new Error('native confirm() must not be used');
		})
	);
	// jsdom has no modal dialogs; the app's ConfirmDialog only needs open/close to toggle.
	HTMLDialogElement.prototype.showModal = function () {
		this.setAttribute('open', '');
	};
	HTMLDialogElement.prototype.close = function () {
		this.removeAttribute('open');
	};
});
afterEach(async () => {
	if (component) await unmount(component);
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
});
const button = (text: string) =>
	[...document.querySelectorAll('button')].find(
		(b) => b.textContent?.replace(/\s+/g, ' ').trim() === text
	)!;
it('requires confirmation before removing a domain and names the target', async () => {
	component = mount(Domains, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('[title="Remove domain"]')).not.toBeNull());
	(document.querySelector('[title="Remove domain"]') as HTMLButtonElement).click();
	await vi.waitFor(() =>
		expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain(
			'Remove example.com?'
		)
	);
	expect(h.deleteDomain).not.toHaveBeenCalled();
	button('Cancel').click();
	await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
	expect(h.deleteDomain).not.toHaveBeenCalled();
});
it('opens DNS details with a native button and restores them on remount', async () => {
	component = mount(Domains, { target: document.body });
	await vi.waitFor(() => expect(button('example.com Active 5/5 records verified')).toBeDefined());
	button('example.com Active 5/5 records verified').click();
	await vi.waitFor(() => expect(document.body.textContent).toContain('DNS Setup for example.com'));
	await unmount(component);
	document.body.innerHTML = '';
	component = mount(Domains, { target: document.body });
	await vi.waitFor(() => expect(document.body.textContent).toContain('DNS Setup for example.com'));
});
it('keeps a domain load failure distinct from an empty list and offers retry', async () => {
	h.listDomains.mockRejectedValueOnce(new Error('offline'));
	component = mount(Domains, { target: document.body });
	await vi.waitFor(() =>
		expect(document.querySelector('[role="alert"]')?.textContent).toContain(
			'Could not load domains'
		)
	);
	button('Retry').click();
	await vi.waitFor(() => expect(document.body.textContent).toContain('example.com'));
});
it('labels invitation controls and explains that creation produces a link', async () => {
	component = mount(Invites, { target: document.body });
	await vi.waitFor(() => expect(h.listInvites).toHaveBeenCalled());
	expect((document.querySelector('input') as HTMLInputElement).labels?.length).toBe(1);
	expect((document.querySelector('#invite-role') as HTMLButtonElement).labels?.length).toBe(1);
	expect(document.body.textContent).toContain('No email is sent automatically');
	expect(button('Create invite link')).toBeDefined();
});

it('removes a confirmed domain and clears its saved selection', async () => {
	h.deleteDomain.mockResolvedValue({});
	localStorage.setItem('faral:admin:selectedDomain', 'd1');
	component = mount(Domains, { target: document.body });
	await vi.waitFor(() => expect(document.body.textContent).toContain('DNS Setup for example.com'));
	(document.querySelector('[title="Remove domain"]') as HTMLButtonElement).click();
	await vi.waitFor(() => expect(button('Remove')).toBeDefined());
	button('Remove').click();
	await vi.waitFor(() => expect(h.deleteDomain).toHaveBeenCalledWith('d1'));
	await vi.waitFor(() => expect(localStorage.getItem('faral:admin:selectedDomain')).toBeNull());
});
it('does not offer to remove a domain while a removal is running', async () => {
	let finish: (v: unknown) => void = () => {};
	h.deleteDomain.mockReturnValue(
		new Promise((resolve) => {
			finish = resolve;
		})
	);
	component = mount(Domains, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('[title="Remove domain"]')).not.toBeNull());
	(document.querySelector('[title="Remove domain"]') as HTMLButtonElement).click();
	await vi.waitFor(() => expect(button('Remove')).toBeDefined());
	button('Remove').click();
	await vi.waitFor(() => expect(h.deleteDomain).toHaveBeenCalledOnce());
	await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
	(document.querySelector('[title="Remove domain"]') as HTMLButtonElement | null)?.click();
	await new Promise((r) => setTimeout(r, 0));
	expect(document.querySelector('[role="alertdialog"]')).toBeNull();
	finish({});
	await vi.waitFor(() => expect(h.listDomains).toHaveBeenCalledTimes(2));
});
it.each([
	['members', Members, h.listMembers],
	['departments', Departments, h.listDepartments],
	['invites', Invites, h.listInvites]
] as const)(
	'distinguishes failed %s loads from empty results and retries',
	async (name, Page, list) => {
		list.mockRejectedValueOnce(new Error('offline')).mockResolvedValue([]);
		component = mount(Page, { target: document.body });
		await vi.waitFor(() =>
			expect(document.querySelector('[role="alert"]')?.textContent).toContain(
				`Could not load ${name}`
			)
		);
		button('Retry').click();
		await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
		await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).toBeNull());
	}
);
// The address of an invitation becomes the address of the account: a name, on a domain that
// the organization may use. The domain is chosen from a list, never typed.
it('makes an invitation for a name on a domain of the organization', async () => {
	h.createInvite.mockResolvedValue({ link: 'https://example.test/join/test' });
	h.error.mockClear();
	component = mount(Invites, { target: document.body });
	await vi.waitFor(() => expect(button('Create invite link')).toBeDefined());
	expect(button('Create invite link').disabled).toBe(true);
	await vi.waitFor(() => expect(chosen('#invite-domain')).toBe('example.test'));
	expect((await choices('#invite-domain')).map((c) => c.label)).toEqual([
		'@example.test',
		'@second.test'
	]);
	const input = document.querySelector('input')!;
	for (const bad of ['two words', 'person@elsewhere.test', '.dot', 'a..b']) {
		input.value = bad;
		input.dispatchEvent(new Event('input', { bubbles: true }));
		await import('svelte').then((s) => s.tick());
		button('Create invite link').click();
	}
	expect(h.error).toHaveBeenCalledTimes(4);
	expect(h.createInvite).not.toHaveBeenCalled();
	input.value = 'Person';
	input.dispatchEvent(new Event('input', { bubbles: true }));
	await import('svelte').then((s) => s.tick());
	await choose('#invite-domain', 'second.test');
	button('Create invite link').click();
	await vi.waitFor(() =>
		expect(h.createInvite).toHaveBeenCalledWith('org_member', 'person@second.test')
	);
	await vi.waitFor(() =>
		expect(document.body.textContent).toContain(`https://example.test/join/test#org=${PRINT}`)
	);
});

it('copies existing invitation links supplied by the API instead of inventing a website URL', async () => {
	const writeText = vi.fn().mockResolvedValue(undefined);
	Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
	h.listInvites.mockResolvedValue([
		{
			id: 'invite-1',
			token: 'fixture',
			link: 'https://login.example.test/join/fixture',
			email: 'new@example.test',
			role: 'org_member',
			expires_at: '2026-12-01',
			created_at: '2026-10-02'
		}
	]);
	component = mount(Invites, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('[title="Copy link"]')).not.toBeNull());
	(document.querySelector('[title="Copy link"]') as HTMLButtonElement).click();
	await vi.waitFor(() =>
		expect(writeText).toHaveBeenCalledWith(`https://login.example.test/join/fixture#org=${PRINT}`)
	);
});

// The join page makes no account from a link with no fingerprint. With locked keys this
// browser cannot name the organization key, so it hands out no link and makes no invitation.
it('makes and copies no invitation link while the keys are locked', async () => {
	link.fingerprint = null;
	const writeText = vi.fn().mockResolvedValue(undefined);
	Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
	h.createInvite.mockClear();
	h.error.mockClear();
	h.listInvites.mockResolvedValue([
		{
			id: 'invite-1',
			token: 'fixture',
			link: 'https://login.example.test/join/fixture',
			email: 'earlier@example.test',
			role: 'org_member',
			expires_at: '2026-12-01',
			created_at: '2026-10-02'
		}
	]);
	try {
		component = mount(Invites, { target: document.body });
		await vi.waitFor(() => expect(document.querySelector('[title="Copy link"]')).not.toBeNull());
		(document.querySelector('[title="Copy link"]') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(h.error).toHaveBeenCalledTimes(1));
		expect(h.error.mock.calls[0][0]).toContain('Unlock your keys');
		expect(writeText).not.toHaveBeenCalled();

		const input = document.querySelector('input')!;
		input.value = 'Person';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		await import('svelte').then((s) => s.tick());
		button('Create invite link').click();
		await vi.waitFor(() => expect(h.error).toHaveBeenCalledTimes(2));
		expect(h.createInvite).not.toHaveBeenCalled();
		expect(document.body.textContent).not.toContain('/join/');
	} finally {
		link.fingerprint = PRINT;
	}
});

// A person who joins cannot tell the organization's key from one the server made. The link
// carries the fingerprint of the key this administrator holds, after the #.
it('puts the fingerprint of the organization key in a new link and in a copied one', async () => {
	link.fingerprint = 'ab12'.repeat(16);
	const writeText = vi.fn().mockResolvedValue(undefined);
	Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
	h.createInvite.mockResolvedValue({ link: 'https://login.example.test/join/new' });
	h.listInvites.mockResolvedValue([
		{
			id: 'invite-1',
			token: 'fixture',
			link: 'https://login.example.test/join/fixture',
			email: 'earlier@example.test',
			role: 'org_member',
			expires_at: '2026-12-01',
			created_at: '2026-10-02'
		}
	]);
	try {
		component = mount(Invites, { target: document.body });
		await vi.waitFor(() => expect(document.querySelector('[title="Copy link"]')).not.toBeNull());
		await vi.waitFor(() => {
			(document.querySelector('[title="Copy link"]') as HTMLButtonElement).click();
			expect(writeText).toHaveBeenLastCalledWith(
				`https://login.example.test/join/fixture#org=${link.fingerprint}`
			);
		});

		const input = document.querySelector('input')!;
		input.value = 'Person';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		await import('svelte').then((s) => s.tick());
		button('Create invite link').click();
		await vi.waitFor(() =>
			expect(document.body.textContent).toContain(
				`https://login.example.test/join/new#org=${link.fingerprint}`
			)
		);
	} finally {
		link.fingerprint = PRINT;
	}
});

const setField = async (selector: string, value: string) => {
	const el = document.querySelector(selector) as HTMLInputElement;
	el.value = value;
	el.dispatchEvent(new Event('input', { bubbles: true }));
	await tick();
};
it.each([false, true])('creates and edits departments; reports failure=%s', async (fail) => {
	h.listDepartments.mockResolvedValue([
		{ id: 'dep', name: 'Support', description: 'Help', created_at: '2026-11-01', member_count: 0 }
	]);
	for (const fn of [h.createDepartment, h.updateDepartment]) {
		if (fail) fn.mockRejectedValue('offline');
		else fn.mockResolvedValue({});
	}
	component = mount(Departments, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('[title="Edit"]')).not.toBeNull());
	const inputs = [...document.querySelectorAll('input')];
	await setField('#' + inputs[0].id, 'New team');
	button('Create').click();
	await vi.waitFor(() => expect(h.createDepartment).toHaveBeenCalled());
	await vi.waitFor(() =>
		expect(fail ? h.error.mock.calls.length : h.listDepartments.mock.calls.length).toBe(
			fail ? 1 : 2
		)
	);
	await new Promise((r) => setTimeout(r, 0));
	await vi.waitFor(() => expect(document.querySelector('[title="Edit"]')).not.toBeNull());
	await tick();
	(document.querySelector('[title="Edit"]') as HTMLButtonElement).click();
	await tick();
	(document.querySelector('[title="Save"]') as HTMLButtonElement).click();
	await vi.waitFor(() =>
		expect(h.updateDepartment).toHaveBeenCalledWith('dep', { name: 'Support', description: 'Help' })
	);
	if (fail) await vi.waitFor(() => expect(h.error).toHaveBeenCalledTimes(2));
});
it.each([false, true])('adds a domain and reports failure=%s', async (fail) => {
	h.listDomains.mockResolvedValue([]);
	if (fail) h.createDomain.mockRejectedValue('offline');
	else h.createDomain.mockResolvedValue(await h.getDomain('d1'));
	component = mount(Domains, { target: document.body });
	await vi.waitFor(() => expect(document.body.textContent).toContain('No domains'));
	await setField('#domain-name', 'example.com');
	button('Add domain').click();
	await vi.waitFor(() => expect(h.createDomain).toHaveBeenCalledWith('example.com'));
	if (fail) await vi.waitFor(() => expect(h.error).toHaveBeenCalled());
});
it.each([false, true])('verifies and activates domain records; failure=%s', async (fail) => {
	const ready = { ...domain, stalwart_configured: false };
	h.listDomains.mockResolvedValue([ready]);
	h.getDomain.mockResolvedValue({
		...ready,
		dns_records: Object.fromEntries(
			['txt_verification', 'mx', 'spf', 'dkim', 'dmarc'].map((k) => [k, record])
		)
	});
	h.verifyDomain.mockResolvedValue({ all_verified: true, results: [] });
	h.activateDomain.mockResolvedValue({});
	if (fail) {
		h.verifyDomain.mockRejectedValue('offline');
		h.activateDomain.mockRejectedValue('offline');
	}
	component = mount(Domains, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('.domain-select')).not.toBeNull());
	(document.querySelector('.domain-select') as HTMLButtonElement).click();
	await vi.waitFor(() => expect(button('Activate Domain')).toBeDefined());
	button('Activate Domain').click();
	await vi.waitFor(() => expect(h.activateDomain).toHaveBeenCalledWith('d1'));
	const verify = [...document.querySelectorAll('button')].find((b) =>
		/Verify/.test(b.textContent ?? '')
	)!;
	verify.click();
	await vi.waitFor(() => expect(h.verifyDomain).toHaveBeenCalledWith('d1'));
	if (fail) await vi.waitFor(() => expect(h.error).toHaveBeenCalledTimes(2));
});
it('keeps failed domain details separate from an empty selection', async () => {
	h.getDomain.mockRejectedValue('offline');
	h.listDomains.mockResolvedValue([{ ...domain, stalwart_configured: false, txt_verified: false }]);
	component = mount(Domains, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('.domain-select')).not.toBeNull());
	(document.querySelector('.domain-select') as HTMLButtonElement).click();
	await vi.waitFor(() => expect(document.body.textContent).toContain('Could not load'));
});
it.each([false, true])('copies a DNS record and reports clipboard failure=%s', async (fail) => {
	const writeText = vi.fn();
	if (fail) writeText.mockRejectedValue('denied');
	else writeText.mockResolvedValue(undefined);
	Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
	component = mount(Domains, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('.domain-select')).not.toBeNull());
	(document.querySelector('.domain-select') as HTMLButtonElement).click();
	await vi.waitFor(() => expect(document.querySelector('[title="Copy value"]')).not.toBeNull());
	(document.querySelector('[title="Copy value"]') as HTMLButtonElement).click();
	await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('test'));
	if (fail) await vi.waitFor(() => expect(h.error).toHaveBeenCalled());
});

// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SELECT, chosen, choices, choose } from '../../test/select';
import { mount, unmount, tick } from 'svelte';
const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), apply: vi.fn(), history: vi.fn() }));
vi.mock('$lib/api.js', () => ({ api: { get: h.get, post: h.post } }));
vi.mock('$lib/crypto/resource-crypto.js', () => ({ allowOlderMessages: h.history }));
vi.mock('$lib/crypto/access.js', () => ({
	applyAccessPlan: h.apply,
	unconfirmedNote: (l?: { address: string }[]) =>
		l?.length ? ` The new key of ${l[0].address} is not confirmed` : ''
}));
vi.mock('$lib/stores/session.svelte.js', () => ({ session: { user: { tenantId: 'tenant' } } }));
vi.mock('$lib/crypto/vault.svelte.js', () => ({ vault: { unlocked: true } }));
import AccessManagement from './AccessManagement.svelte';
let component: ReturnType<typeof mount>;
const directory = () => ({
	members: [{ user_id: 'member', email: 'member@example.com', department_id: 'dep' }],
	departments: [{ id: 'dep', name: 'Support' }],
	groups: [{ id: 'group', name: 'Support group', type: 'security' }],
	manual: [],
	department_groups: [{ department_id: 'dep', group_id: 'group' }],
	resources: [{ id: 'resource', name: 'Support mailbox', type: 'mailbox' }],
	grants: [
		{
			resource_id: 'resource',
			principal_type: 'group',
			principal_id: 'group',
			permissions: ['read']
		}
	]
});
beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal('localStorage', {
		getItem: vi.fn(() => null),
		setItem: vi.fn(),
		removeItem: vi.fn()
	});
	h.get.mockResolvedValue({ directory: directory(), operation: null });
	h.post.mockResolvedValue({ change: { kind: 'department' }, resources: [], revision: 'revision' });
	h.apply.mockResolvedValue({ id: 'op', status: 'completed' });
});
afterEach(async () => {
	if (component) await unmount(component);
	document.body.innerHTML = '';
});
const button = (text: string) =>
	[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!;
it('shows inherited groups and effective resources without a misleading removal action', async () => {
	component = mount(AccessManagement, {
		target: document.body,
		props: { kind: 'member', id: 'member' }
	});
	await vi.waitFor(() => expect(document.body.textContent).toContain('Via Support'));
	expect(document.body.textContent).toContain('Support mailbox');
	expect(button('Remove manual membership')).toBeUndefined();
});
it('previews clearing a department, then applies only after review', async () => {
	component = mount(AccessManagement, {
		target: document.body,
		props: { kind: 'member', id: 'member' }
	});
	await vi.waitFor(() => expect(document.querySelector(SELECT)).not.toBeNull());
	await choose('#department-member', '');
	button('Preview department change').click();
	await vi.waitFor(() =>
		expect(h.post).toHaveBeenCalledWith('/admin/access/plan', {
			kind: 'department',
			user_id: 'member',
			department_id: null
		})
	);
	expect(h.apply).not.toHaveBeenCalled();
	await vi.waitFor(() => expect(button('Apply change')).toBeDefined());
	button('Apply change').click();
	await vi.waitFor(() => expect(h.apply).toHaveBeenCalled());
});
it('says so when a replaced mailbox key could not be confirmed', async () => {
	h.apply.mockResolvedValue({
		id: 'op',
		status: 'completed',
		unconfirmed: [{ address: 'team@example.com', reason: 'Your keys are locked' }]
	});
	component = mount(AccessManagement, {
		target: document.body,
		props: { kind: 'member', id: 'member' }
	});
	await vi.waitFor(() => expect(document.querySelector(SELECT)).not.toBeNull());
	await choose('#department-member', '');
	button('Preview department change').click();
	await vi.waitFor(() => expect(button('Apply change')).toBeDefined());
	button('Apply change').click();
	await vi.waitFor(() =>
		expect(document.querySelector('[role="status"]')?.textContent).toContain(
			'Access updated. The new key of team@example.com is not confirmed'
		)
	);
});
it('assigns a security group to a resource with an explicit permission preview', async () => {
	component = mount(AccessManagement, {
		target: document.body,
		props: { kind: 'resource', id: 'resource' }
	});
	await vi.waitFor(() =>
		expect(document.querySelector('[aria-label="Access recipient"]')).not.toBeNull()
	);
	await choose('[aria-label="Access recipient"]', 'group');
	button('Preview').click();
	await vi.waitFor(() =>
		expect(h.post).toHaveBeenCalledWith('/admin/access/plan', {
			kind: 'grant',
			resource_id: 'resource',
			principal_type: 'group',
			principal_id: 'group',
			permissions: ['read']
		})
	);
});
it('restores incomplete operation after refresh and resumes it', async () => {
	h.get.mockResolvedValue({
		directory: directory(),
		operation: { id: 'op', status: 'needs_attention' }
	});
	h.post.mockResolvedValue({ operation: { id: 'op', status: 'completed' } });
	component = mount(AccessManagement, {
		target: document.body,
		props: { kind: 'member', id: 'member' }
	});
	await vi.waitFor(() => expect(button('Retry access change')).toBeDefined());
	expect(button('Preview department change').disabled).toBe(true);
	button('Retry access change').click();
	await vi.waitFor(() => expect(h.post).toHaveBeenCalledWith('/admin/access/operations/op/retry'));
});

const selectValue = choose;
const richDirectory = () => ({
	...directory(),
	members: [...directory().members, { user_id: 'other', email: 'other@example.com' }],
	departments: [...directory().departments, { id: 'sales', name: 'Sales' }],
	groups: [
		...directory().groups,
		{ id: 'extra', name: 'Extra group', type: 'security' },
		{ id: 'distribution', name: 'News', type: 'distribution' }
	],
	manual: [{ group_id: 'group', user_id: 'member' }],
	resources: [
		...directory().resources,
		{ id: 'calendar', name: 'Calendar', type: 'calendar' },
		{ id: 'drive', type: 'drive' }
	],
	grants: [
		...directory().grants,
		{
			resource_id: 'resource',
			principal_type: 'user',
			principal_id: 'other',
			permissions: ['send_as']
		}
	]
});
async function mountAccess(kind: 'member' | 'department' | 'group' | 'resource', id: string) {
	h.get.mockResolvedValue({ directory: richDirectory(), operation: null });
	component = mount(AccessManagement, { target: document.body, props: { kind, id } });
	await vi.waitFor(() => expect(document.querySelector(SELECT)).not.toBeNull());
}
async function expectPreview(change: unknown) {
	await vi.waitFor(() => expect(h.post).toHaveBeenLastCalledWith('/admin/access/plan', change));
	await tick();
	button('Cancel').click();
	await tick();
}
it('previews both manual membership operations and retains inherited membership', async () => {
	await mountAccess('member', 'member');
	button('Remove manual membership').click();
	await expectPreview({ kind: 'group_member', user_id: 'member', group_id: 'group', remove: true });
	await selectValue('#member-group-member', 'extra');
	button('Preview').click();
	await expectPreview({ kind: 'group_member', group_id: 'extra', user_id: 'member' });
});
it('links and unlinks department security groups', async () => {
	await mountAccess('department', 'dep');
	expect(document.querySelector('a')?.getAttribute('href')).toBe('/members/member');
	button('Unlink').click();
	await expectPreview({
		kind: 'department_group',
		department_id: 'dep',
		group_id: 'group',
		remove: true
	});
	await selectValue('#department-group-dep', 'extra');
	button('Preview').click();
	await expectPreview({ kind: 'department_group', department_id: 'dep', group_id: 'extra' });
});
it('previews every group membership, department and resource operation', async () => {
	await mountAccess('group', 'group');
	button('Remove manual membership').click();
	await expectPreview({ kind: 'group_member', group_id: 'group', user_id: 'member', remove: true });
	await selectValue('#group-member-group', 'other');
	button('Preview').click();
	await expectPreview({ kind: 'group_member', group_id: 'group', user_id: 'other' });
	button('Unlink').click();
	await expectPreview({
		kind: 'department_group',
		department_id: 'dep',
		group_id: 'group',
		remove: true
	});
	await selectValue('#group-department-group', 'sales');
	document
		.querySelector('#group-department-group')!
		.closest('.access-form')!
		.querySelector<HTMLButtonElement>('button.btn')!
		.click();
	await expectPreview({ kind: 'department_group', group_id: 'group', department_id: 'sales' });
	button('Remove grant').click();
	await expectPreview({
		kind: 'grant',
		resource_id: 'resource',
		principal_type: 'group',
		principal_id: 'group',
		remove: true
	});
	for (const [resource, level, permissions] of [
		['calendar', 'read', ['view']],
		['calendar', 'edit', ['view', 'edit']],
		['resource', 'edit', ['read', 'send_as']]
	] as const) {
		await selectValue('#group-resource-group', resource);
		await selectValue('[aria-label="Resource permissions"]', level);
		document
			.querySelector('#group-resource-group')!
			.closest('.access-form')!
			.querySelector<HTMLButtonElement>('button.btn')!
			.click();
		await expectPreview({
			kind: 'grant',
			resource_id: resource,
			principal_type: 'group',
			principal_id: 'group',
			permissions
		});
	}
	expect((await choices('#group-resource-group')).some((o) => o.value === 'drive')).toBe(false);
});
it('previews direct user grants and removal with labels', async () => {
	await mountAccess('resource', 'resource');
	expect(document.body.textContent).toContain('other@example.com');
	button('Remove grant').click();
	await expectPreview({
		kind: 'grant',
		resource_id: 'resource',
		principal_type: 'group',
		principal_id: 'group',
		remove: true
	});
	await selectValue('#resource-principal-type-resource', 'user');
	await selectValue('[aria-label="Access recipient"]', 'other');
	await selectValue('[aria-label="Resource permissions"]', 'edit');
	button('Preview').click();
	await expectPreview({
		kind: 'grant',
		resource_id: 'resource',
		principal_type: 'user',
		principal_id: 'other',
		permissions: ['read', 'send_as']
	});
});
it('renders the full rotation preview and reports incomplete apply', async () => {
	await mountAccess('member', 'member');
	h.post.mockResolvedValue({
		resources: [
			{
				resource: { name: 'Mailbox' },
				added: [{ email: 'new@example.com' }],
				removed: [{ email: 'old@example.com' }],
				after: [{ email: 'new@example.com', permissions: ['read'] }],
				rotate: true
			},
			{ resource: { name: 'Calendar' }, added: [], removed: [], after: [], rotate: false }
		]
	});
	h.apply.mockResolvedValue({ status: 'needs_attention' });
	button('Preview department change').click();
	await vi.waitFor(() =>
		expect(document.body.textContent).toContain('Includes existing shared history')
	);
	expect(document.body.textContent).toContain('old@example.com');
	expect(document.body.textContent).toContain('No members');
	button('Apply change').click();
	await vi.waitFor(() => expect(document.body.textContent).toContain('Use Retry to resume'));
});
it.each([new Error('offline'), 'offline'])(
	'handles load, preview, apply and retry errors: %s',
	async (failure) => {
		h.get.mockRejectedValueOnce(failure);
		component = mount(AccessManagement, {
			target: document.body,
			props: { kind: 'member', id: 'member' }
		});
		await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull());
		button('Reload').click();
		await vi.waitFor(() => expect(button('Preview department change')).toBeDefined());
		h.post.mockRejectedValueOnce(failure);
		button('Preview department change').click();
		await vi.waitFor(() => expect(h.post).toHaveBeenCalled());
		await vi.waitFor(() => expect(button('Preview department change').disabled).toBe(false));
		expect(document.querySelector('[role="alert"]')).not.toBeNull();
		button('Preview department change').click();
		await vi.waitFor(() => expect(button('Apply change')).toBeDefined());
		h.apply.mockRejectedValueOnce(failure);
		button('Apply change').click();
		await vi.waitFor(() => expect(h.apply).toHaveBeenCalled());
		await vi.waitFor(() => expect(button('Apply change').disabled).toBe(false));
		expect(document.querySelector('[role="alert"]')).not.toBeNull();
		await unmount(component);
		document.body.innerHTML = '';
		h.get.mockResolvedValue({
			directory: directory(),
			operation: { id: 'op', status: 'needs_attention' }
		});
		component = mount(AccessManagement, {
			target: document.body,
			props: { kind: 'member', id: 'member' }
		});
		await vi.waitFor(() => expect(button('Retry access change')).toBeDefined());
		h.post.mockRejectedValueOnce(failure);
		button('Retry access change').click();
		await vi.waitFor(() => expect(document.querySelector('[role="alert"]')).not.toBeNull());
		h.post.mockResolvedValue({ operation: { status: 'needs_attention' } });
		button('Retry access change').click();
		await vi.waitFor(() => expect(document.body.textContent).toContain('Still incomplete'));
	}
);
it('restores saved choices and normalizes null directory collections', async () => {
	vi.mocked(localStorage.getItem).mockReturnValue(
		JSON.stringify({
			choice: 'extra',
			resourceChoice: 'calendar',
			principalType: 'user',
			access: 'edit',
			department: 'sales'
		})
	);
	await mountAccess('member', 'member');
	await vi.waitFor(() => expect(chosen('#department-member')).toBe('sales'));
	await unmount(component);
	document.body.innerHTML = '';
	h.get.mockResolvedValue({
		directory: { ...directory(), members: null, departments: null, groups: null, resources: null },
		operation: null
	});
	vi.mocked(localStorage.getItem).mockImplementation(() => {
		throw new Error('blocked');
	});
	component = mount(AccessManagement, {
		target: document.body,
		props: { kind: 'member', id: 'member' }
	});
	await vi.waitFor(() => expect(button('Preview department change')).toBeDefined());
	expect(document.querySelector('[role="alert"]')).toBeNull();
});
it.each([2, 0])(
	'restores explicit mailbox history recovery for existing effective members: %s versions',
	async (count) => {
		await mountAccess('resource', 'resource');
		h.history.mockResolvedValue(count);
		expect((await choices('#history-member-resource')).map((o) => o.value)).toEqual([
			'',
			'member',
			'other'
		]);
		await selectValue('#history-member-resource', 'member');
		button('Grant access to older messages').click();
		await vi.waitFor(() => expect(h.history).toHaveBeenCalledWith('resource', 'member', 'tenant'));
		await vi.waitFor(() =>
			expect(document.body.textContent).toContain(
				count
					? 'Access to older messages granted (2 key versions).'
					: 'No older message keys to grant.'
			)
		);
		expect(h.apply).not.toHaveBeenCalled();
	}
);
it.each([new Error('Mail key unavailable'), 'offline'])(
	'shows recoverable historical-key failures: %s',
	async (failure) => {
		await mountAccess('resource', 'resource');
		h.history.mockRejectedValue(failure);
		await selectValue('#history-member-resource', 'member');
		button('Grant access to older messages').click();
		await vi.waitFor(() =>
			expect(document.querySelector('[role="alert"]')?.textContent).toContain(
				failure instanceof Error ? failure.message : 'Could not grant access to older messages'
			)
		);
		expect(button('Grant access to older messages').disabled).toBe(false);
	}
);
it('does not offer mailbox history on a calendar or during a pending change', async () => {
	await mountAccess('resource', 'calendar');
	expect(button('Grant access to older messages')).toBeUndefined();
	await unmount(component);
	document.body.innerHTML = '';
	h.get.mockResolvedValue({
		directory: richDirectory(),
		operation: { id: 'op', status: 'needs_attention' }
	});
	component = mount(AccessManagement, {
		target: document.body,
		props: { kind: 'resource', id: 'resource' }
	});
	await vi.waitFor(() => expect(button('Grant access to older messages')).toBeDefined());
	expect(button('Grant access to older messages').disabled).toBe(true);
});
it('uses readable permission names without exposing stored permission codes', async () => {
	const data = directory();
	data.grants[0].permissions = ['read', 'send_as'];
	h.get.mockResolvedValue({ directory: data, operation: null });
	component = mount(AccessManagement, {
		target: document.body,
		props: { kind: 'resource', id: 'resource' }
	});
	await vi.waitFor(() => expect(document.body.textContent).toContain('Read · Send as'));
	expect(document.body.textContent).not.toContain('send_as');
});

// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
const h = vi.hoisted(() => ({
	safetyCodeFor: vi.fn(),
	markChecked: vi.fn(),
	get: vi.fn(),
	getMember: vi.fn(),
	listDepartments: vi.fn(),
	toast: vi.fn(),
	deleteMember: vi.fn(),
	deleteDepartment: vi.fn(),
	reactivateMember: vi.fn()
}));
vi.mock('$lib/api.js', () => ({
	api: { get: h.get },
	admin: {
		getMember: h.getMember,
		listDepartments: h.listDepartments,
		deleteMember: h.deleteMember,
		deleteDepartment: h.deleteDepartment,
		reactivateMember: h.reactivateMember
	}
}));
vi.mock('$lib/stores/toast.svelte.js', () => ({ toast: { error: h.toast, success: h.toast } }));
vi.mock('$lib/stores/session.svelte.js', () => ({ session: { user: { tenantId: 'tenant' } } }));
vi.mock('$lib/crypto/vault.svelte.js', () => ({ vault: { unlocked: true } }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));
// The safety code screen and its rules have their own tests; here it is about where it sits.
vi.mock('$lib/crypto/key-trust.js', () => ({
	safetyCodeFor: h.safetyCodeFor,
	markSafetyCodeChecked: h.markChecked
}));
import Member from '../../routes/members/[id]/+page.svelte';
import Departments from '../../routes/departments/+page.svelte';
let component: ReturnType<typeof mount>;
const directory = {
	members: [{ user_id: 'member', email: 'member@example.com', department_id: 'dep' }],
	departments: [{ id: 'dep', name: 'Support' }],
	groups: [{ id: 'group', name: 'Support group', type: 'security' }],
	manual: [],
	department_groups: [{ department_id: 'dep', group_id: 'group' }],
	resources: [],
	grants: []
};
beforeEach(() => {
	vi.clearAllMocks();
	HTMLDialogElement.prototype.showModal = function () {
		this.setAttribute('open', '');
	};
	HTMLDialogElement.prototype.close = function () {
		this.removeAttribute('open');
	};
	const data = new Map<string, string>();
	vi.stubGlobal('localStorage', {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => data.set(key, value),
		removeItem: (key: string) => data.delete(key)
	});
	h.get.mockResolvedValue({ directory, operation: null });
	h.listDepartments.mockResolvedValue([
		{ id: 'dep', name: 'Support', created_at: '2026-10-03', member_count: 1 }
	]);
	h.getMember.mockResolvedValue({
		user_id: 'member',
		email: 'member@example.com',
		first_name: 'Test',
		role: 'org_member',
		status: 'active',
		drive_quota_bytes: 1024,
		mail_quota_bytes: 1024,
		drive_used_bytes: 0,
		joined_at: '2026-10-03'
	});
});
afterEach(async () => {
	if (component) await unmount(component);
	document.body.innerHTML = '';
});
// An administrator hands keys to members, so the member page offers the safety code: a small
// link under the address, nothing looked up until it is used, and a comparison is remembered.
it("offers the safety code under a member's address, on request only", async () => {
	h.safetyCodeFor.mockResolvedValue({
		status: 'new',
		code: '41170 75863 06074 02363 63511 45693',
		fingerprint: 'abc',
		checked: false
	});
	h.markChecked.mockResolvedValue(undefined);
	component = mount(Member, { target: document.body });
	await vi.waitFor(() => expect(document.body.textContent).toContain('member@example.com'));
	const find = (text: string) =>
		[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
	await vi.waitFor(() => expect(find('Safety code')).toBeDefined());
	expect(h.safetyCodeFor).not.toHaveBeenCalled();
	find('Safety code')!.click();
	await vi.waitFor(() => expect(document.body.textContent).toContain('41170 75863'));
	expect(h.safetyCodeFor).toHaveBeenCalledWith('member@example.com');
	find('We compared it and it is the same')!.click();
	await vi.waitFor(() =>
		expect(document.body.textContent).toContain(
			'You compared this code with member@example.com and it was the same.'
		)
	);
	expect(h.markChecked).toHaveBeenCalledWith('member@example.com', 'abc');
});
it('mounts member access with the route member and shows inherited groups', async () => {
	component = mount(Member, { target: document.body });
	await vi.waitFor(() => expect(document.body.textContent).toContain('Via Support'));
	expect(h.getMember).toHaveBeenCalledWith('member');
	expect(document.querySelector('#department-member')).not.toBeNull();
});
it('opens, persists, restores and collapses department access', async () => {
	component = mount(Departments, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('[aria-expanded]')).not.toBeNull());
	(document.querySelector('[aria-expanded]') as HTMLButtonElement).click();
	await tick();
	await vi.waitFor(() => expect(document.body.textContent).toContain('Security groups'));
	expect(localStorage.getItem('faral:departmentOpen')).toBe('dep');
	await unmount(component);
	document.body.innerHTML = '';
	component = mount(Departments, { target: document.body });
	await vi.waitFor(() => expect(document.body.textContent).toContain('Security groups'));
	(document.querySelector('[aria-expanded]') as HTMLButtonElement).click();
	await tick();
	expect(document.querySelector('[aria-label="Membership and resource access"]')).toBeNull();
	expect(localStorage.getItem('faral:departmentOpen')).toBe('');
});

it.each(['member', 'department'] as const)(
	'uses a named alertdialog before deleting a %s',
	async (kind) => {
		component = mount(kind === 'member' ? Member : Departments, { target: document.body });
		const trigger = () =>
			kind === 'member'
				? [...document.querySelectorAll('button')].find(
						(b) => b.textContent?.trim() === 'Delete member'
					)!
				: (document.querySelector('button[title="Delete"]') as HTMLButtonElement);
		await vi.waitFor(() => expect(trigger()).toBeTruthy());
		trigger().focus();
		trigger().click();
		await tick();
		const alert = document.querySelector('[role="alertdialog"]');
		expect(document.getElementById(alert?.getAttribute('aria-labelledby') ?? '')?.textContent).toBe(
			kind === 'member' ? 'Delete member?' : 'Delete department?'
		);
		expect(h.deleteMember).not.toHaveBeenCalled();
		expect(h.deleteDepartment).not.toHaveBeenCalled();
		(document.querySelector('dialog button') as HTMLButtonElement).click();
		await tick();
		expect(document.querySelector('dialog')).toBeNull();
		expect(document.activeElement).toBe(trigger());
		trigger().click();
		await tick();
		(document.querySelector('dialog .danger') as HTMLButtonElement).click();
		await vi.waitFor(() =>
			expect(kind === 'member' ? h.deleteMember : h.deleteDepartment).toHaveBeenCalled()
		);
		if (kind === 'member') expect(h.deleteMember).toHaveBeenCalledWith('member', true);
		else expect(h.deleteDepartment).toHaveBeenCalledWith('dep');
	}
);

it.each([false, true])('reactivates a suspended member or reports failure=%s', async (fail) => {
	const member = await h.getMember();
	h.getMember.mockResolvedValue({ ...member, status: 'suspended' });
	if (fail) h.reactivateMember.mockRejectedValue('offline');
	else h.reactivateMember.mockResolvedValue({});
	component = mount(Member, { target: document.body });
	const button = () =>
		[...document.querySelectorAll('button')].find((b) => /Reactivate/.test(b.textContent ?? ''));
	await vi.waitFor(() => expect(button()).toBeDefined());
	button()!.click();
	await vi.waitFor(() => expect(h.reactivateMember).toHaveBeenCalledWith('member'));
	await vi.waitFor(() => expect(h.toast).toHaveBeenCalled());
});

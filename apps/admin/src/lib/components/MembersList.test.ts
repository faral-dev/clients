// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';

// The members list: who is here, and the quick suspend and reactivate. An administrator who
// holds the organization key is not suspended from here; the list says where that is done.
const h = vi.hoisted(() => ({
	list: vi.fn(),
	suspend: vi.fn(),
	reactivate: vi.fn(),
	success: vi.fn(),
	error: vi.fn()
}));
vi.mock('$lib/api.js', () => ({
	admin: { listMembers: h.list, suspendMember: h.suspend, reactivateMember: h.reactivate }
}));
vi.mock('$lib/stores/toast.svelte.js', () => ({ toast: { error: h.error, success: h.success } }));

import Members from '../../routes/members/+page.svelte';

let component: ReturnType<typeof mount> | undefined;
const person = (over: Record<string, unknown>) => ({
	user_id: 'id',
	email: 'someone@acme.test',
	first_name: 'Some',
	last_name: 'One',
	role: 'org_member',
	status: 'active',
	drive_quota_bytes: 1 << 30,
	mail_quota_bytes: 1 << 30,
	drive_used_bytes: 2048,
	joined_at: '2026-10-03',
	...over
});
const people = [
	person({ user_id: 'owner-id', email: 'owner@acme.test', role: 'org_owner', drive_used_bytes: 0 }),
	person({
		user_id: 'bob-id',
		email: 'bob@acme.test',
		role: 'org_admin',
		last_login_at: '2026-11-18T10:00:00Z'
	}),
	person({ user_id: 'carol-id', email: 'carol@acme.test', status: 'suspended' })
];
const suspendButtons = () => [
	...document.querySelectorAll<HTMLButtonElement>('button[title^="Suspend"]')
];
const reactivate = () => document.querySelector<HTMLButtonElement>('button[title="Reactivate"]')!;

async function show() {
	component = mount(Members, { target: document.body });
	await vi.waitFor(() => expect(document.body.textContent).toContain('bob@acme.test'));
}

beforeEach(() => {
	vi.clearAllMocks();
	h.list.mockResolvedValue(people);
});
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

it('lists the members, and offers no quick action on the owner', async () => {
	await show();
	for (const p of people) expect(document.body.textContent).toContain(p.email);
	expect(document.body.textContent).toContain('Admin');
	expect(document.body.textContent).toContain('2.0 KB');
	expect(document.body.textContent).toContain('0 B');
	expect(document.body.textContent).toContain('Nov 18, 2026');
	// One active person who is not the owner, one suspended person.
	expect(suspendButtons()).toHaveLength(1);
	expect(reactivate()).not.toBeNull();
	expect(document.querySelector('a[href="/members/bob-id"]')).not.toBeNull();
});

it('says so when the members cannot be loaded', async () => {
	h.list.mockRejectedValue(new Error('offline'));
	component = mount(Members, { target: document.body });
	await vi.waitFor(() =>
		expect(document.body.textContent).toContain('Could not load members. Try again.')
	);
});

it('suspends and reactivates, and loads the list again', async () => {
	h.suspend.mockResolvedValue(undefined);
	h.reactivate.mockResolvedValue(undefined);
	await show();
	suspendButtons()[0].click();
	await vi.waitFor(() => expect(h.success).toHaveBeenCalledWith('Member suspended and signed out'));
	expect(h.suspend).toHaveBeenCalledWith('bob-id');
	reactivate().click();
	await vi.waitFor(() => expect(h.success).toHaveBeenCalledWith('Member reactivated'));
	expect(h.reactivate).toHaveBeenCalledWith('carol-id');
	expect(h.list).toHaveBeenCalledTimes(3);
});

it('sends the administrator who holds the organization key to their own page', async () => {
	h.suspend.mockRejectedValue(
		Object.assign(new Error('Replace the key without them first.'), {
			status: 409,
			code: 'rotation_required'
		})
	);
	await show();
	suspendButtons()[0].click();
	await vi.waitFor(() =>
		expect(h.error).toHaveBeenCalledWith(
			"This administrator holds your organization's key. Open their page to suspend them: the key is replaced first."
		)
	);
	expect(h.list).toHaveBeenCalledTimes(1);
});

it('reports any other failure in its own words', async () => {
	h.suspend
		.mockRejectedValueOnce(new Error('the owner cannot be changed this way'))
		.mockRejectedValueOnce('nope');
	h.reactivate.mockRejectedValue(new Error('x'));
	await show();
	suspendButtons()[0].click();
	await vi.waitFor(() =>
		expect(h.error).toHaveBeenCalledWith('the owner cannot be changed this way')
	);
	suspendButtons()[0].click();
	await vi.waitFor(() => expect(h.error).toHaveBeenCalledWith('Failed to suspend'));
	reactivate().click();
	await vi.waitFor(() => expect(h.error).toHaveBeenCalledWith('Failed to reactivate'));
});

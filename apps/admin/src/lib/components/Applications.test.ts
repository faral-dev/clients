// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import { chosen, choices, choose } from '../../test/select';

const h = vi.hoisted(() => ({
	list: vi.fn(),
	get: vi.fn(),
	create: vi.fn(),
	del: vi.fn(),
	members: vi.fn(),
	appMembers: vi.fn(),
	groups: vi.fn(),
	add: vi.fn(),
	remove: vi.fn(),
	rotate: vi.fn(),
	disable: vi.fn(),
	enable: vi.fn(),
	revoke: vi.fn()
}));

vi.mock('$lib/api.js', () => ({
	admin: { listMembers: h.members }
}));
vi.mock('$lib/api/groups.js', () => ({ listGroups: h.groups }));
vi.mock('$lib/api/app-registrations.js', () => ({
	listAppRegistrations: h.list,
	getAppRegistration: h.get,
	createAppRegistration: h.create,
	deleteAppRegistration: h.del,
	listAppMembers: h.appMembers,
	addAppAssignment: h.add,
	removeAppAssignment: h.remove,
	rotateAppSecret: h.rotate,
	disableAppRegistration: h.disable,
	enableAppRegistration: h.enable,
	revokeAppConsents: h.revoke
}));

import Applications from './Applications.svelte';

const app = {
	id: 'a1',
	tenant_id: 't1',
	name: 'Grafana',
	client_id: 'faral_test',
	client_type: 'confidential',
	redirect_uris: ['https://grafana.example/cb'],
	post_logout_redirect_uris: [],
	scopes: ['openid', 'email'],
	audience_mode: 'assigned',
	status: 'active',
	created_at: '2026-01-01T00:00:00Z',
	updated_at: '2026-01-01T00:00:00Z',
	assignment_count: 0
};

let component: ReturnType<typeof mount>;

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal('localStorage', {
		getItem: () => null,
		setItem: vi.fn(),
		removeItem: vi.fn()
	});
	HTMLDialogElement.prototype.showModal = function () {
		this.setAttribute('open', '');
	};
	HTMLDialogElement.prototype.close = function () {
		this.removeAttribute('open');
	};
	h.list.mockResolvedValue([app]);
	h.members.mockResolvedValue([]);
	h.groups.mockResolvedValue([]);
	h.get.mockResolvedValue({ app, assignments: [] });
	h.appMembers.mockResolvedValue([]);
	h.create.mockResolvedValue({ app, client_secret: 'secret-once' });
	h.del.mockResolvedValue(undefined);
});

afterEach(async () => {
	if (component) await unmount(component);
	document.body.innerHTML = '';
});

async function mountAndWait(): Promise<void> {
	component = mount(Applications, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('.shared-row')).not.toBeNull());
}

it('lists an application and opens its detail', async () => {
	await mountAndWait();
	const row = document.querySelector('.shared-row') as HTMLButtonElement;
	expect(row.textContent).toContain('Grafana');
	row.click();
	await tick();
	await vi.waitFor(() => expect(document.body.textContent).toContain('faral_test'));
	expect(h.get).toHaveBeenCalledWith('a1');
});

it('creates an application and shows the secret once', async () => {
	await mountAndWait();
	const createButton = [...document.querySelectorAll('button')].find((b) =>
		b.textContent?.includes('Create application')
	)!;
	createButton.click();
	await tick();

	const name = document.querySelector('#app-name') as HTMLInputElement;
	name.value = 'Grafana';
	name.dispatchEvent(new Event('input', { bubbles: true }));
	const redirects = document.querySelector('#app-redirects') as HTMLTextAreaElement;
	redirects.value = 'https://grafana.example/cb';
	redirects.dispatchEvent(new Event('input', { bubbles: true }));
	await tick();
	// The kind of client and who may use it are the app's own dropdowns.
	await choose('#app-type', 'public');
	await choose('#app-mode', 'all_members');

	const submit = [...document.querySelectorAll('button')].find(
		(b) => b.textContent?.trim() === 'Create'
	)!;
	submit.click();
	await vi.waitFor(() => expect(h.create).toHaveBeenCalled());
	expect(JSON.stringify(h.create.mock.calls[0])).toContain('"public"');
	expect(JSON.stringify(h.create.mock.calls[0])).toContain('"all_members"');
	await vi.waitFor(() => expect(document.body.textContent).toContain('secret-once'));
	expect(document.body.textContent).toContain('shown once');
});

it('asks for confirmation before deleting and restores focus on cancel', async () => {
	await mountAndWait();
	(document.querySelector('.shared-row') as HTMLButtonElement).click();
	await tick();
	await vi.waitFor(() => expect(document.body.textContent).toContain('faral_test'));

	const trigger = [...document.querySelectorAll('button')].find(
		(b) => b.textContent?.trim() === 'Delete'
	)!;
	trigger.focus();
	trigger.click();
	await tick();
	const dialog = document.querySelector('dialog')!;
	expect(dialog.open).toBe(true);
	const cancel = [...dialog.querySelectorAll('button')].find(
		(b) => b.textContent?.trim() === 'Cancel'
	)!;
	cancel.click();
	await tick();
	expect(h.del).not.toHaveBeenCalled();
	expect(document.activeElement).toBe(trigger);
});

it('restores the open application after a remount', async () => {
	vi.stubGlobal('localStorage', {
		getItem: (key: string) => (key === 'faral:applicationOpen' ? 'a1' : null),
		setItem: vi.fn(),
		removeItem: vi.fn()
	});
	await mountAndWait();
	await vi.waitFor(() => expect(document.body.textContent).toContain('faral_test'));
	expect(h.get).toHaveBeenCalledWith('a1');
});

async function openDetail(): Promise<void> {
	await mountAndWait();
	(document.querySelector('.shared-row') as HTMLButtonElement).click();
	await tick();
	await vi.waitFor(() => expect(document.body.textContent).toContain('faral_test'));
}

function button(label: string): HTMLButtonElement {
	const found = [...document.querySelectorAll('button')].find(
		(b) => b.textContent?.trim() === label
	);
	if (!found) throw new Error('missing button ' + label);
	return found as HTMLButtonElement;
}

it('shows the empty state, handles a load failure and retries', async () => {
	h.list.mockResolvedValueOnce([]);
	component = mount(Applications, { target: document.body });
	await vi.waitFor(() => expect(document.body.textContent).toContain('No applications yet.'));

	await unmount(component);
	h.list.mockRejectedValueOnce(new Error('Unavailable'));
	component = mount(Applications, { target: document.body });
	await vi.waitFor(() => expect(document.body.textContent).toContain('Unavailable'));
	button('Refresh').click();
	await vi.waitFor(() => expect(document.body.textContent).toContain('Grafana'));
});

it('adds a user assignment and a security group assignment', async () => {
	h.members.mockResolvedValue([
		{
			user_id: 'u1',
			email: 'user@example.com',
			first_name: 'U',
			last_name: 'One',
			role: 'org_member',
			status: 'active',
			drive_quota_bytes: 0,
			mail_quota_bytes: 0,
			drive_used_bytes: 0
		}
	]);
	h.groups.mockResolvedValue([
		{
			id: 'g1',
			tenant_id: 't1',
			name: 'Grafana Admins',
			type: 'security',
			member_count: 1,
			created_at: 'x'
		},
		{
			id: 'g2',
			tenant_id: 't1',
			name: 'All staff',
			type: 'distribution',
			member_count: 1,
			created_at: 'x'
		}
	]);
	await openDetail();

	// "user" is the type a new assignment starts with.
	expect(chosen('[aria-label="Assignment type"]')).toBe('user');
	await choose('[aria-label="Assignment target"]', 'u1');
	button('Add').click();
	await vi.waitFor(() => expect(h.add).toHaveBeenCalledWith('a1', 'user', 'u1'));

	await choose('[aria-label="Assignment type"]', 'group');
	const options = (await choices('[aria-label="Assignment target"]')).map((o) => o.label);
	expect(options).toContain('Grafana Admins');
	expect(options).not.toContain('All staff');
});

it('shows assignments, effective members and removes an assignment', async () => {
	h.groups.mockResolvedValue([
		{
			id: 'g1',
			tenant_id: 't1',
			name: 'Grafana Admins',
			type: 'security',
			member_count: 1,
			created_at: 'x'
		}
	]);
	h.get.mockResolvedValue({
		app,
		assignments: [
			{
				principal_type: 'user',
				principal_id: 'u1',
				name: 'user@example.com',
				email: 'user@example.com',
				created_at: 'x'
			},
			{ principal_type: 'group', principal_id: 'g1', name: 'Grafana Admins', created_at: 'x' }
		]
	});
	h.appMembers.mockResolvedValue([
		{ user_id: 'u1', email: 'user@example.com', first_name: 'U', last_name: 'One' }
	]);
	await openDetail();
	expect(document.body.textContent).toContain('user@example.com');
	expect(document.body.textContent).toContain('Grafana Admins');
	expect(document.body.textContent).toContain('user@example.com');

	const remove = button('Remove');
	remove.click();
	await vi.waitFor(() => expect(h.remove).toHaveBeenCalledWith('a1', 'user', 'u1'));
});

it('rotates the secret, disables and enables the application', async () => {
	h.rotate.mockResolvedValue({ client_secret: 'new-secret' });
	h.disable.mockResolvedValue({ status: 'disabled', revoked: 2, failed: 0 });
	h.enable.mockResolvedValue({ status: 'active' });
	await openDetail();

	button('Rotate secret').click();
	await vi.waitFor(() => expect(h.rotate).toHaveBeenCalledWith('a1'));
	await vi.waitFor(() => expect(document.body.textContent).toContain('new-secret'));

	button('Disable').click();
	await vi.waitFor(() => expect(h.disable).toHaveBeenCalledWith('a1'));
	h.get.mockResolvedValue({ app: { ...app, status: 'disabled' }, assignments: [] });
	await tick();
	await vi.waitFor(() => expect(document.body.textContent).toContain('Enable'));
	button('Enable').click();
	await vi.waitFor(() => expect(h.enable).toHaveBeenCalledWith('a1'));
});

it('revokes all sessions after confirmation', async () => {
	h.revoke.mockResolvedValue({ status: 'revoked', revoked: 3, failed: 0 });
	await openDetail();

	button('Revoke all sessions').click();
	await tick();
	const revokeDialog = document.querySelector('dialog')!;
	[...revokeDialog.querySelectorAll('button')]
		.find((b) => b.textContent?.trim() === 'Revoke')!
		.click();
	await vi.waitFor(() => expect(h.revoke).toHaveBeenCalledWith('a1'));
});

it('deletes after confirmation', async () => {
	await openDetail();
	button('Delete').click();
	await vi.waitFor(() => expect(document.querySelector('dialog')).not.toBeNull());
	const deleteDialog = document.querySelector('dialog')!;
	[...deleteDialog.querySelectorAll('button')]
		.find((b) => b.textContent?.trim() === 'Delete')!
		.click();
	await vi.waitFor(() => expect(h.del).toHaveBeenCalledWith('a1'));
});

it('hides and copies the secret', async () => {
	const writeText = vi.fn(async () => undefined);
	vi.stubGlobal('navigator', { clipboard: { writeText } });
	await mountAndWait();
	button('Create application').click();
	await tick();
	const name = document.querySelector('#app-name') as HTMLInputElement;
	name.value = 'Grafana';
	name.dispatchEvent(new Event('input', { bubbles: true }));
	const redirects = document.querySelector('#app-redirects') as HTMLTextAreaElement;
	redirects.value = 'https://grafana.example/cb';
	redirects.dispatchEvent(new Event('input', { bubbles: true }));
	await tick();
	button('Create').click();
	await vi.waitFor(() => expect(document.body.textContent).toContain('secret-once'));
	button('Copy secret').click();
	await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('secret-once'));
	button('Hide').click();
	await tick();
	expect(document.body.textContent).not.toContain('secret-once');
});

it('reports action failures', async () => {
	h.get.mockRejectedValueOnce(new Error('Detail failed'));
	await mountAndWait();
	(document.querySelector('.shared-row') as HTMLButtonElement).click();
	await vi.waitFor(() => expect(document.body.textContent).toContain('Detail failed'));

	h.create.mockRejectedValueOnce(new Error('Create failed'));
	await mountAndWait();
	button('Create application').click();
	await tick();
	const name = document.querySelector('#app-name') as HTMLInputElement;
	name.value = 'Grafana';
	name.dispatchEvent(new Event('input', { bubbles: true }));
	await tick();
	button('Create').click();
	await vi.waitFor(() => expect(document.body.textContent).toContain('Create failed'));
});

it('explains that applications are not enabled on this server', async () => {
	const err = Object.assign(new Error('Not found'), { status: 404 });
	h.list.mockRejectedValueOnce(err);
	component = mount(Applications, { target: document.body });
	await vi.waitFor(() =>
		expect(document.body.textContent).toContain('Applications are not enabled on this server.')
	);
});

it('sends the choices of what the application may read, and always the sign-in itself', async () => {
	await mountAndWait();
	button('Create application').click();
	await tick();
	const name = document.querySelector('#app-name') as HTMLInputElement;
	name.value = 'Wiki';
	name.dispatchEvent(new Event('input', { bubbles: true }));
	const boxes = [
		...document.querySelectorAll<HTMLInputElement>('.apps-choices input[type="checkbox"]')
	];
	expect(boxes).toHaveLength(4);
	expect(boxes.every((b) => b.checked)).toBe(true);
	// Take "Groups" away.
	const groups = boxes.find((b) => b.closest('label')!.textContent!.includes('Groups'))!;
	groups.click();
	await tick();
	button('Create').click();
	await vi.waitFor(() => expect(h.create).toHaveBeenCalled());
	expect(h.create.mock.calls[0][0].scopes).toEqual([
		'openid',
		'profile',
		'email',
		'offline_access'
	]);
});

it('cancels the form, and a second click on a row closes it', async () => {
	await mountAndWait();
	button('Create application').click();
	await tick();
	expect(document.querySelector('#app-name')).not.toBeNull();
	button('Cancel').click();
	await tick();
	expect(document.querySelector('#app-name')).toBeNull();
	expect(h.create).not.toHaveBeenCalled();

	const row = document.querySelector('.shared-row') as HTMLButtonElement;
	row.click();
	await vi.waitFor(() => expect(row.getAttribute('aria-expanded')).toBe('true'));
	row.click();
	await vi.waitFor(() => expect(row.getAttribute('aria-expanded')).toBe('false'));
	expect(document.body.textContent).not.toContain('faral_test');
});

it('shows what to copy into the application, with the issuer and the way to send the secret', async () => {
	h.get.mockResolvedValue({ app, assignments: [], issuer: 'https://auth.example.test' });
	const write = vi.fn(async () => undefined);
	vi.stubGlobal('navigator', { clipboard: { writeText: write } });
	await mountAndWait();
	(document.querySelector('.shared-row') as HTMLButtonElement).click();
	await vi.waitFor(() => expect(document.body.textContent).toContain('https://auth.example.test'));
	expect(document.body.textContent).toContain('client_secret_post');
	expect(document.body.textContent).toContain('auth_style = InParams');
	expect(document.body.textContent).toContain('Email address');
	const copies = [...document.querySelectorAll('button')].filter(
		(b) => b.textContent?.trim() === 'Copy'
	);
	copies[0].click();
	copies[1].click();
	await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(2));
	expect(write).toHaveBeenCalledWith('faral_test');
	expect(write).toHaveBeenCalledWith('https://auth.example.test');
	vi.unstubAllGlobals();
});

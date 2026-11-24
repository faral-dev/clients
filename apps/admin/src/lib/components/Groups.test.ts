// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import { choose } from '../../test/select';
const h = vi.hoisted(() => ({ get: vi.fn(), del: vi.fn(), post: vi.fn() }));
vi.mock('$lib/api.js', () => ({ api: { get: h.get, delete: h.del, post: h.post } }));
vi.mock('$lib/stores/session.svelte.js', () => ({ session: { user: { tenantId: 'tenant' } } }));
vi.mock('$lib/crypto/vault.svelte.js', () => ({ vault: { unlocked: true } }));
import Groups from '../../routes/groups/+page.svelte';
let component: ReturnType<typeof mount>;
beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() });
	HTMLDialogElement.prototype.showModal = function () {
		this.setAttribute('open', '');
	};
	HTMLDialogElement.prototype.close = function () {
		this.removeAttribute('open');
	};
	h.get.mockImplementation(async (p: string) => {
		if (p.endsWith('/groups'))
			return [{ id: 'g', name: 'Empty group', type: 'security', member_count: 0 }];
		if (p.endsWith('/groups/g')) return { members: [], resources: [] };
		if (p.includes('/candidates?')) return { members: [] };
		if (p.endsWith('/access/directory'))
			return {
				directory: {
					groups: [],
					members: [],
					resources: [],
					grants: [],
					manual: [],
					department_groups: [],
					departments: []
				},
				operation: null
			};
		throw new Error(p);
	});
});
afterEach(async () => {
	if (component) await unmount(component);
	document.body.innerHTML = '';
});
it.each([false, true])('collapses an empty group even if loading failed: %s', async (fail) => {
	if (fail) {
		const impl = h.get.getMockImplementation()!;
		h.get.mockImplementation((p: string) =>
			p.endsWith('/groups/g') ? Promise.reject(new Error('Unavailable')) : impl(p)
		);
	}
	component = mount(Groups, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('.shared-row')).not.toBeNull());
	const row = document.querySelector('.shared-row') as HTMLButtonElement;
	row.click();
	await tick();
	await vi.waitFor(() => expect(row.getAttribute('aria-expanded')).toBe('true'));
	row.click();
	await tick();
	expect(row.getAttribute('aria-expanded')).toBe('false');
});
it('requires an app dialog confirmation and restores focus on cancel', async () => {
	component = mount(Groups, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('.shared-row')).not.toBeNull());
	(document.querySelector('.shared-row') as HTMLButtonElement).click();
	await tick();
	const trigger = [...document.querySelectorAll('button')].find(
		(b) => b.textContent?.trim() === 'Delete group'
	)!;
	trigger.focus();
	trigger.click();
	await tick();
	const dialog = document.querySelector('dialog')!;
	expect(document.getElementById(dialog.getAttribute('aria-labelledby') ?? '')?.textContent).toBe(
		'Delete group?'
	);
	expect(h.del).not.toHaveBeenCalled();
	dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
	await tick();
	expect(document.querySelector('dialog')).toBeNull();
	expect(document.activeElement).toBe(trigger);
});
it('confirms deletion and renders linked resources', async () => {
	const impl = h.get.getMockImplementation()!;
	h.get.mockImplementation((p: string) =>
		p.endsWith('/groups/g')
			? Promise.resolve({
					members: [],
					resources: [{ id: 'r', name: 'Team mailbox', type: 'mailbox' }]
				})
			: impl(p)
	);
	component = mount(Groups, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('.shared-row')).not.toBeNull());
	(document.querySelector('.shared-row') as HTMLButtonElement).click();
	await vi.waitFor(() => expect(document.body.textContent).toContain('Team mailbox'));
	[...document.querySelectorAll('button')]
		.find((b) => b.textContent?.trim() === 'Delete group')!
		.click();
	await tick();
	document
		.querySelector('dialog .danger')!
		.dispatchEvent(new MouseEvent('click', { bubbles: true }));
	await vi.waitFor(() => expect(h.del).toHaveBeenCalledWith('/admin/groups/g'));
	await vi.waitFor(() => expect(document.body.textContent).toContain('Group deleted'));
});

it('validates group creation and submits a stable distribution type', async () => {
	h.get.mockResolvedValue([]);
	h.post.mockResolvedValue({});
	component = mount(Groups, { target: document.body });
	const click = async (label: string) => {
		[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!.click();
		await tick();
	};
	await vi.waitFor(() => expect(document.body.textContent).toContain('No groups'));
	await click('New group');
	await click('Create group');
	expect(h.post).not.toHaveBeenCalled();
	const set = async (id: string, value: string, event = 'input') => {
		const el = document.querySelector(id) as HTMLInputElement;
		el.value = value;
		el.dispatchEvent(new Event(event, { bubbles: true }));
		await tick();
	};
	await set('#group-name', 'Team');
	await choose('#group-type', 'distribution');
	await click('Create group');
	expect(h.post).not.toHaveBeenCalled();
	await set('#group-email', 'team@example.test');
	await click('Create group');
	await vi.waitFor(() =>
		expect(h.post).toHaveBeenCalledWith('/admin/groups', {
			name: 'Team',
			type: 'distribution',
			email: 'team@example.test'
		})
	);
	await vi.waitFor(() => expect(document.body.textContent).toContain('Group created'));
});

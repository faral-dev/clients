// @vitest-environment jsdom
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { mount, unmount, tick } from 'svelte';
import { getLocale, setLocale } from '@faral/i18n';
const h = vi.hoisted(() => ({
	getTenant: vi.fn(),
	get: vi.fn(),
	put: vi.fn(),
	session: { user: { name: 'Alice', email: 'alice@example.test' }, isOwner: false }
}));
vi.mock('$lib/api.js', () => ({
	admin: { getTenant: h.getTenant },
	api: { get: h.get, put: h.put }
}));
vi.mock('$lib/stores/session.svelte.js', () => ({ session: h.session }));
vi.mock('./OrgKey.svelte', () => import('./PageHeader.svelte'));
vi.mock('./SharedResources.svelte', () => import('./PageHeader.svelte'));
vi.mock('./PersonalMailboxes.svelte', () => import('./PageHeader.svelte'));
import Dashboard from '../../routes/+page.svelte';
import Settings from '../../routes/settings/+page.svelte';
import Resources from '../../routes/shared-resources/+page.svelte';
import Account from './AccountMenu.svelte';
let component: ReturnType<typeof mount>;
beforeEach(() => {
	setLocale('en');
	vi.clearAllMocks();
	h.get.mockResolvedValue({ enabled: true });
	h.put.mockImplementation(async (_path, body) => body);
	vi.stubGlobal('localStorage', { getItem: () => null, setItem: vi.fn() });
	vi.stubGlobal('matchMedia', () => ({
		matches: false,
		addEventListener: vi.fn(),
		removeEventListener: vi.fn()
	}));
	h.getTenant.mockResolvedValue({
		id: 'org',
		display_name: 'Acme',
		slug: 'acme',
		type: 'organization',
		plan: 'team',
		status: 'active',
		created_at: '2026-11-01',
		member_count: 2,
		storage_pool_bytes: 2048,
		drive_used_bytes: 1024
	});
});
afterEach(async () => {
	if (component) await unmount(component);
	document.body.innerHTML = '';
	setLocale('en');
	vi.unstubAllGlobals();
});
it.each([Dashboard, Settings])(
	'switches populated organization pages without translating organization data',
	async (Page) => {
		component = mount(Page, { target: document.body });
		await vi.waitFor(() => expect(document.body.textContent).toContain('team'));
		const original = document.body.textContent;
		setLocale('nl-NL');
		await tick();
		expect(document.body.textContent).not.toBe(original);
		expect(document.body.textContent).toContain('team');
	}
);
it.each([Dashboard, Settings])('shows a localized organization load failure', async (Page) => {
	h.getTenant.mockRejectedValue(new Error('offline'));
	component = mount(Page, { target: document.body });
	await vi.waitFor(() => expect(document.body.textContent).toMatch(/Failed|Could not/));
	setLocale('de-DE');
	await tick();
	expect(document.body.textContent).not.toContain('Failed to load');
});
it('translates the resource page heading', async () => {
	component = mount(Resources, { target: document.body });
	const original = document.body.textContent;
	setLocale('nl-NL');
	await tick();
	expect(document.body.textContent).not.toBe(original);
});
it('translates account controls while keeping theme values and sign-out behavior stable', async () => {
	const signOut = vi.fn();
	component = mount(Account, { target: document.body, props: { signOut } });
	await tick();
	const panel = document.querySelector('#admin-account-menu') as HTMLElement;
	panel.hidePopover = vi.fn();
	setLocale('nl-NL');
	await tick();
	expect(document.body.textContent).toContain('Alice');
	expect(document.body.textContent).toContain('alice@example.test');
	const buttons = [...document.querySelectorAll('.theme-options button')] as HTMLButtonElement[];
	buttons[1].click();
	await tick();
	expect(document.documentElement.dataset.theme).toBe('dark');
	(document.querySelector('.account-action button') as HTMLButtonElement).click();
	expect(signOut).toHaveBeenCalledOnce();
});

it('keeps the language picker in the account menu and changes it without signing out', async () => {
	const signOut = vi.fn();
	component = mount(Account, { target: document.body, props: { signOut } });
	await tick();
	const panel = document.querySelector('#admin-account-menu')!;
	const trigger = panel.querySelector('summary')!;
	expect(trigger.textContent).toContain('English');
	trigger.click();
	await tick();
	(panel.querySelector('button[lang="nl-NL"]') as HTMLButtonElement).click();
	await tick();
	expect(getLocale()).toBe('nl-NL');
	expect(trigger.textContent).toContain('Nederlands');
	expect(signOut).not.toHaveBeenCalled();
	expect(panel.querySelector('details')?.open).toBe(false);
});

it('loads and saves the organization AI policy from the dashboard', async () => {
	component = mount(Dashboard, { target: document.body });
	await vi.waitFor(() => expect(document.querySelector('input[role=switch]')).not.toBeNull());
	const control = document.querySelector('input[role=switch]') as HTMLInputElement;
	await vi.waitFor(() => expect(control.disabled).toBe(false));
	expect(h.get).toHaveBeenCalledWith('/admin/ai-policy');
	control.click();
	await vi.waitFor(() =>
		expect(h.put).toHaveBeenCalledWith('/admin/ai-policy', { enabled: false })
	);
	await vi.waitFor(() => expect(control.checked).toBe(false));
});

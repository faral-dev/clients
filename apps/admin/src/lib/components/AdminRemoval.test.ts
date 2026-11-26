// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, tick, unmount } from 'svelte';

// The member page, for an administrator who holds the organization key: the server refuses the
// change until the key was replaced without them, and the page does both as one action after
// saying what will happen.
const h = vi.hoisted(() => ({
	getMember: vi.fn(),
	suspend: vi.fn(),
	update: vi.fn(),
	remove: vi.fn(),
	success: vi.fn(),
	error: vi.fn(),
	goto: vi.fn(),
	replace: vi.fn(),
	vault: { unlocked: true, unlock: vi.fn() }
}));
vi.mock('$lib/api.js', () => ({
	api: {
		get: vi.fn(async () => ({
			directory: {
				members: [],
				departments: [],
				groups: [],
				manual: [],
				department_groups: [],
				resources: [],
				grants: []
			},
			operation: null
		}))
	},
	admin: {
		getMember: h.getMember,
		suspendMember: h.suspend,
		updateMember: h.update,
		deleteMember: h.remove,
		listDepartments: vi.fn(async () => [])
	}
}));
vi.mock('$lib/stores/toast.svelte.js', () => ({ toast: { error: h.error, success: h.success } }));
vi.mock('$lib/stores/session.svelte.js', () => ({
	session: { user: { tenantId: 'tenant', tenantSlug: 'acme', email: 'owner@acme.test' } }
}));
vi.mock('$lib/crypto/vault.svelte.js', () => ({ vault: h.vault }));
vi.mock('$app/navigation', () => ({ goto: h.goto }));
vi.mock('$app/state', () => ({
	page: { params: { id: 'bob-id' }, url: new URL('https://admin.acme.test/members/bob-id') }
}));
vi.mock('$lib/crypto/key-trust.js', () => ({
	safetyCodeFor: vi.fn(),
	markSafetyCodeChecked: vi.fn()
}));
vi.mock('$lib/crypto/access.js', () => ({
	rekeyNote: () => ' 2 shared mailboxes and calendars got new keys.'
}));
// The replacement itself has its own tests (org-replace.test.ts); the real "is this the
// answer that asks for one" check is kept.
vi.mock('$lib/crypto/org-replace.js', () => ({
	needsKeyReplacement: (err: unknown) =>
		(err as { code?: string } | null)?.code === 'rotation_required',
	afterReplacingKeyWithout: h.replace
}));

import Member from '../../routes/members/[id]/+page.svelte';

let component: ReturnType<typeof mount> | undefined;
const refusal = () =>
	Object.assign(
		new Error('This administrator holds the organization key. Replace the key without them first.'),
		{ status: 409, code: 'rotation_required' }
	);
const button = (text: string) =>
	[...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text);
const dialog = () => document.querySelector('[role="alertdialog"]');

async function show() {
	component = mount(Member, { target: document.body });
	await vi.waitFor(() => expect(document.body.textContent).toContain('bob@acme.test'));
}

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
		getItem: (k: string) => data.get(k) ?? null,
		setItem: (k: string, v: string) => data.set(k, v),
		removeItem: (k: string) => data.delete(k)
	});
	h.vault.unlocked = true;
	h.getMember.mockResolvedValue({
		user_id: 'bob-id',
		email: 'bob@acme.test',
		first_name: 'Bob',
		last_name: 'B',
		role: 'org_admin',
		status: 'active',
		drive_quota_bytes: 1 << 30,
		mail_quota_bytes: 1 << 30,
		drive_used_bytes: 0,
		joined_at: '2026-10-03'
	});
	// The replacement runs the change it is given, as the real one does.
	h.replace.mockImplementation(
		async (_id: string, _org: string, change: () => Promise<unknown>) => ({
			replaced: { rekeyed: { replaced: ['a', 'b'], failed: [] } },
			result: await change()
		})
	);
});
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
});

it('suspends a plain member at once, with no word about keys', async () => {
	h.suspend.mockResolvedValue(undefined);
	await show();
	button('Suspend')!.click();
	await vi.waitFor(() => expect(h.success).toHaveBeenCalledWith('Member suspended'));
	expect(dialog()).toBeNull();
	expect(h.replace).not.toHaveBeenCalled();
});

it('says what will happen before it replaces the key, and does nothing on Cancel', async () => {
	h.suspend.mockRejectedValue(refusal());
	await show();
	button('Suspend')!.click();
	await vi.waitFor(() => expect(dialog()).not.toBeNull());
	const text = dialog()!.textContent!;
	expect(text).toContain("Replace your organization's key first?");
	expect(text).toContain('bob@acme.test is an administrator');
	expect(text).toContain('To suspend them');
	expect(text).toContain('What they already read or copied stays with them.');
	expect(h.error).not.toHaveBeenCalled();

	button('Cancel')!.click();
	await tick();
	expect(dialog()).toBeNull();
	expect(h.replace).not.toHaveBeenCalled();
	expect(h.suspend).toHaveBeenCalledTimes(1);
});

it('replaces the key without them and then suspends, as one action', async () => {
	h.suspend.mockRejectedValueOnce(refusal()).mockResolvedValue(undefined);
	await show();
	button('Suspend')!.click();
	await vi.waitFor(() => expect(dialog()).not.toBeNull());
	button('Replace key and continue')!.click();

	await vi.waitFor(() => expect(h.success).toHaveBeenCalledWith('Member suspended'));
	expect(h.replace).toHaveBeenCalledWith('bob-id', 'acme', expect.any(Function));
	expect(h.suspend).toHaveBeenCalledTimes(2);
	expect(h.success).toHaveBeenCalledWith(
		'Your organization has a new key, without bob@acme.test. 2 shared mailboxes and calendars got new keys.'
	);
	expect(dialog()).toBeNull();
});

it('does the same for a deletion and for a change of role', async () => {
	h.remove.mockRejectedValueOnce(refusal()).mockResolvedValue(undefined);
	await show();
	button('Delete member')!.click();
	await tick();
	(document.querySelector('dialog .danger') as HTMLButtonElement).click();
	await vi.waitFor(() => expect(dialog()?.textContent).toContain('To delete them'));
	button('Replace key and continue')!.click();
	await vi.waitFor(() => expect(h.goto).toHaveBeenCalledWith('/members'));
	expect(h.remove).toHaveBeenCalledTimes(2);

	h.update.mockRejectedValueOnce(refusal()).mockResolvedValue(undefined);
	(button('Save changes') ?? button('Save'))!.click();
	await vi.waitFor(() => expect(dialog()?.textContent).toContain('To change the role of them'));
});

it('asks for the password first when the keys are locked, then carries on', async () => {
	h.vault.unlocked = false;
	h.vault.unlock.mockImplementation(async () => {
		h.vault.unlocked = true;
	});
	h.suspend.mockRejectedValueOnce(refusal()).mockResolvedValue(undefined);
	await show();
	button('Suspend')!.click();
	await vi.waitFor(() => expect(dialog()).not.toBeNull());
	button('Replace key and continue')!.click();
	await vi.waitFor(() =>
		expect(document.querySelector('[role="status"]')?.textContent).toContain(
			'Unlock your keys to replace the organization key'
		)
	);
	expect(h.replace).not.toHaveBeenCalled();

	const password = document.querySelector(
		'[role="status"] input[type="password"]'
	) as HTMLInputElement;
	password.value = 'correct horse';
	password.dispatchEvent(new Event('input', { bubbles: true }));
	[...document.querySelectorAll('[role="status"] button')]
		.find((b) => /unlock/i.test(b.textContent ?? ''))!
		.dispatchEvent(new MouseEvent('click', { bubbles: true }));
	await vi.waitFor(() => expect(h.replace).toHaveBeenCalled());
	await vi.waitFor(() => expect(h.success).toHaveBeenCalledWith('Member suspended'));
});

it('says so and changes nothing when the key cannot be replaced', async () => {
	h.suspend.mockRejectedValue(refusal());
	h.replace.mockRejectedValue(
		new Error(
			'you cannot leave yourself out of a key you make; ask the owner or another administrator'
		)
	);
	await show();
	button('Suspend')!.click();
	await vi.waitFor(() => expect(dialog()).not.toBeNull());
	button('Replace key and continue')!.click();
	await vi.waitFor(() =>
		expect(h.error).toHaveBeenCalledWith(
			'you cannot leave yourself out of a key you make; ask the owner or another administrator'
		)
	);
	expect(h.success).not.toHaveBeenCalled();
	expect(document.querySelector('[role="status"]')).toBeNull();
});

// The organization has a recovery phrase, and the ownership key that the server showed did not
// pass its check. The replacement stopped before anything was sent.
it('says that nothing was changed when the ownership key is refused', async () => {
	const { OwnershipKeyError } = await import('@faral/keys/trust');
	h.suspend.mockRejectedValue(refusal());
	h.replace.mockRejectedValue(new OwnershipKeyError('the owner changed'));
	await show();
	button('Suspend')!.click();
	await vi.waitFor(() => expect(dialog()).not.toBeNull());
	button('Replace key and continue')!.click();
	await vi.waitFor(() =>
		expect(h.error).toHaveBeenCalledWith(
			expect.stringContaining('The ownership key of the organization could not be verified')
		)
	);
	expect(h.error.mock.calls[0][0]).toContain('Nothing was changed.');
	expect(h.success).not.toHaveBeenCalled();
});

it('lets the person back out at the password step, and reports a plain failure as it is', async () => {
	h.vault.unlocked = false;
	h.suspend
		.mockRejectedValueOnce(refusal())
		.mockRejectedValueOnce(new Error('the owner cannot be changed this way'))
		.mockRejectedValueOnce('nope');
	await show();
	button('Suspend')!.click();
	await vi.waitFor(() => expect(dialog()).not.toBeNull());
	button('Replace key and continue')!.click();
	await vi.waitFor(() => expect(document.querySelector('[role="status"]')).not.toBeNull());
	[...document.querySelectorAll<HTMLButtonElement>('[role="status"] button')]
		.find((b) => b.textContent?.trim() === 'Cancel')!
		.click();
	await tick();
	expect(document.querySelector('[role="status"]')).toBeNull();
	expect(h.replace).not.toHaveBeenCalled();

	button('Suspend')!.click();
	await vi.waitFor(() =>
		expect(h.error).toHaveBeenCalledWith('the owner cannot be changed this way')
	);
	button('Suspend')!.click();
	await vi.waitFor(() => expect(h.error).toHaveBeenCalledWith('Failed to suspend'));
	expect(dialog()).toBeNull();
});

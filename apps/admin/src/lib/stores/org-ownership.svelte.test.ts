import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ getOrgOwnership: vi.fn() }));
vi.mock('$lib/api/org-ownership.js', () => ({ getOrgOwnership: h.getOrgOwnership }));

import { orgOwnership } from './org-ownership.svelte.js';

const status = (over: object) => ({
	exists: false,
	version: 0,
	created_at: null,
	created_by: '',
	key_holders: 1,
	copy_current: false,
	...over
});

beforeEach(() => {
	vi.resetAllMocks();
	orgOwnership.reset();
});

// Decision 3 of the design: the notice shows with one holder and no phrase.
it('asks for attention with exactly one holder of the organization key and no phrase', async () => {
	expect(orgOwnership.loaded).toBe(false);
	expect(orgOwnership.needsAttention).toBe(false);

	for (const [answer, wanted] of [
		[status({}), true],
		[status({ exists: true, version: 1 }), false],
		[status({ key_holders: 2 }), false],
		// An organization without a key has no holder: the first step is the key itself.
		[status({ key_holders: 0 }), false]
	] as const) {
		h.getOrgOwnership.mockResolvedValue(answer);
		await orgOwnership.refresh();
		expect(orgOwnership.needsAttention).toBe(wanted);
		expect(orgOwnership.status).toEqual(answer);
		expect(orgOwnership.loaded).toBe(true);
		expect(orgOwnership.failed).toBe(false);
	}
});

it('shows nothing, and says that it failed, when the status cannot be read', async () => {
	h.getOrgOwnership.mockResolvedValue(status({}));
	await orgOwnership.refresh();
	h.getOrgOwnership.mockRejectedValue(new Error('offline'));
	await orgOwnership.refresh();
	expect(orgOwnership.status).toBeNull();
	expect(orgOwnership.failed).toBe(true);
	expect(orgOwnership.loaded).toBe(true);
	expect(orgOwnership.needsAttention).toBe(false);

	// The next reading that works clears the failure.
	h.getOrgOwnership.mockResolvedValue(status({}));
	await orgOwnership.refresh();
	expect(orgOwnership.failed).toBe(false);
});

it('shares one request between two callers at the same moment', async () => {
	let answer!: (value: unknown) => void;
	h.getOrgOwnership.mockReturnValue(new Promise((resolve) => (answer = resolve)));
	const first = orgOwnership.refresh();
	const second = orgOwnership.refresh();
	answer(status({}));
	await Promise.all([first, second]);
	expect(h.getOrgOwnership).toHaveBeenCalledTimes(1);
	await orgOwnership.refresh();
	expect(h.getOrgOwnership).toHaveBeenCalledTimes(2);
});

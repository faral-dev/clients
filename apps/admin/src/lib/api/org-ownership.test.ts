import { beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), put: vi.fn() }));
vi.mock('$lib/api.js', () => ({ api: { get: h.get, post: h.post, put: h.put } }));

import { getOrgOwnership, putOrgOwnership, testOrgOwnership } from './org-ownership.js';

beforeEach(() => vi.clearAllMocks());

// The organization is the one of the session: no route here names one.
it('reads the status, stores a kit as it was built, and sends only the proof to test', async () => {
	h.get.mockResolvedValue({ exists: false, key_holders: 1 });
	expect(await getOrgOwnership()).toEqual({ exists: false, key_holders: 1 });
	expect(h.get).toHaveBeenCalledWith('/admin/org/ownership');

	const kit = {
		public_key: 'PUB',
		statement: 'S',
		wrapped_private_key: 'W',
		salt: 'SALT',
		params: { time: 3, mem: 65536, parallelism: 1, auth_hash: 'H' },
		recovery_copy: 'C',
		org_key_version: 2
	};
	h.put.mockResolvedValue({ version: 1 });
	expect(await putOrgOwnership(kit)).toEqual({ version: 1 });
	expect(h.put).toHaveBeenCalledWith('/admin/org/ownership', kit);

	h.post.mockResolvedValue({ ok: true });
	expect(await testOrgOwnership('PROOF')).toEqual({ ok: true });
	expect(h.post).toHaveBeenCalledWith('/admin/org/ownership/test', { auth: 'PROOF' });
});

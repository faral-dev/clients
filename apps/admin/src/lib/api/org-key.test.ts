import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock('$lib/api.js', () => ({ api: { get: h.get, post: h.post } }));

import { getOrgKeyStatus, getOrgRotationBundle, provisionOrgKey, rotateOrgKey } from './org-key.js';

beforeEach(() => {
	vi.clearAllMocks();
	h.get.mockResolvedValue({});
	h.post.mockResolvedValue({});
});

describe('the organization key routes', () => {
	it('asks for the whole bundle, or for one without the people who are leaving', async () => {
		await getOrgRotationBundle();
		expect(h.get).toHaveBeenLastCalledWith('/admin/org/rotation-bundle');
		await getOrgRotationBundle(['11111111-1111-1111-1111-111111111111']);
		expect(h.get).toHaveBeenLastCalledWith(
			'/admin/org/rotation-bundle?exclude=11111111-1111-1111-1111-111111111111'
		);
		// An id is never trusted to be safe in an address.
		await getOrgRotationBundle(['a&b=c', 'd']);
		expect(h.get).toHaveBeenLastCalledWith(
			'/admin/org/rotation-bundle?exclude=a%26b%3Dc&exclude=d'
		);
	});

	it('sends a replacement, with who is left out, as it was built', async () => {
		const payload = {
			public_key: 'PUB',
			rotation_count: 1,
			admins: [],
			recovery_keys: [],
			resource_keys: [],
			exclude: ['user-bob']
		};
		await rotateOrgKey(payload);
		expect(h.post).toHaveBeenCalledWith('/admin/org/rotate-key', payload);
	});

	it('reads the status and makes the first key on their own routes', async () => {
		await getOrgKeyStatus();
		expect(h.get).toHaveBeenLastCalledWith('/admin/org/key');
		await provisionOrgKey({ public_key: 'PUB' } as never);
		expect(h.post).toHaveBeenLastCalledWith('/admin/org/key', { public_key: 'PUB' });
	});
});

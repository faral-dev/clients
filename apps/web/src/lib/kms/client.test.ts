import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ apiGet: vi.fn() }));

vi.mock('$lib/api/client.js', () => ({ api: { get: h.apiGet } }));

import { fetchOrgPublicKey } from './client.js';

describe('org key hierarchy client', () => {
	beforeEach(() => {
		h.apiGet.mockReset();
	});

	it('fetches the org public key for the given org', async () => {
		h.apiGet.mockResolvedValue({ org_id: 'org-1', public_key_armor: 'ARMOR' });

		const res = await fetchOrgPublicKey('org-1');

		expect(h.apiGet).toHaveBeenCalledWith('/kms/keys/org/org-1/public');
		expect(res.public_key_armor).toBe('ARMOR');
	});

	// The org id lands in the path, so it must be encoded — otherwise a value containing
	// a slash would silently address a different KMS route.
	it('encodes the org id in the path', async () => {
		h.apiGet.mockResolvedValue({});

		await fetchOrgPublicKey('a/b?c');

		expect(h.apiGet).toHaveBeenCalledWith('/kms/keys/org/a%2Fb%3Fc/public');
	});

	// A 404 is the "not a member / no keypair" answer from KMS and must propagate rather
	// than resolving to an empty key, which callers would read as "escrow is configured".
	it('propagates a not-found error', async () => {
		h.apiGet.mockRejectedValue(new Error('not found'));

		await expect(fetchOrgPublicKey('org-1')).rejects.toThrow('not found');
	});
});

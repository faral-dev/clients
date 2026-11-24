import { beforeEach, describe, expect, it, vi } from 'vitest';

// The gateway proxies /api/kms/* to the KMS with the caller's own token, so the path is the
// whole of what selects a key. Every caller-supplied segment must be encoded: an address or a
// resource ref containing a slash would otherwise address a different KMS route.

const h = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn(), del: vi.fn() }));
const errors = vi.hoisted(() => ({
	APIError: class APIError extends Error {
		constructor(
			public status: number,
			message: string
		) {
			super(message);
		}
	}
}));

vi.mock('$lib/api/client.js', () => ({
	APIError: errors.APIError,
	api: { get: h.get, put: h.put, post: h.post, delete: h.del }
}));

import * as kms from './client.js';
import * as authApi from '$lib/api/auth.js';
import * as srpApi from '$lib/api/srp.js';
import * as vaultApi from '$lib/api/vault.js';

beforeEach(() => {
	for (const fn of Object.values(h)) fn.mockReset().mockResolvedValue({});
});

describe('KMS key client', () => {
	// Key certification: "nothing published" is the only null. A failed read that looked like
	// it would make a pinned peer's missing certification pass as a peer who never published.
	it('reads what an account published, and tells a failure from nothing published', async () => {
		h.get.mockResolvedValueOnce({
			user_id: 'b@faral.io',
			master_public_key: 'PUB',
			certifications: []
		});
		expect(await kms.fetchPublishedKeys('b/c@faral.io')).toEqual({
			user_id: 'b@faral.io',
			master_public_key: 'PUB',
			certifications: []
		});
		expect(h.get).toHaveBeenLastCalledWith('/kms/keys/certifications/b%2Fc%40faral.io');

		h.get.mockRejectedValueOnce(new errors.APIError(404, 'no certifications published'));
		expect(await kms.fetchPublishedKeys('b@faral.io')).toBeNull();

		h.get.mockRejectedValueOnce(new errors.APIError(500, 'failed'));
		await expect(kms.fetchPublishedKeys('b@faral.io')).rejects.toThrow('failed');
		h.get.mockRejectedValueOnce(new Error('offline'));
		await expect(kms.fetchPublishedKeys('b@faral.io')).rejects.toThrow('offline');
	});

	it('reads and replaces the account trust store, telling "none yet" from a failure', async () => {
		h.get.mockResolvedValueOnce({ body: 'Qg==', version: 3 });
		expect(await kms.fetchTrustStore()).toEqual({ body: 'Qg==', version: 3 });
		expect(h.get).toHaveBeenLastCalledWith('/kms/keys/trust-store');
		h.get.mockRejectedValueOnce(new errors.APIError(404, 'no trust store'));
		expect(await kms.fetchTrustStore()).toBeNull();
		h.get.mockRejectedValueOnce(new errors.APIError(500, 'failed'));
		await expect(kms.fetchTrustStore()).rejects.toThrow('failed');

		h.put.mockResolvedValueOnce({ version: 4 });
		expect(await kms.putTrustStore('Qg==', 3)).toBe(4);
		expect(h.put).toHaveBeenLastCalledWith('/kms/keys/trust-store', { body: 'Qg==', version: 3 });
	});

	it('reads who vouches for an organization key', async () => {
		h.get.mockResolvedValueOnce({
			org_id: 'o/1',
			certifications: [
				{ certified_by: 'a@faral.io', master_public_key: 'M', certification: 'Qw==' }
			]
		});
		expect(await kms.fetchOrgKeyCertifications('o/1')).toEqual([
			{ certified_by: 'a@faral.io', master_public_key: 'M', certification: 'Qw==' }
		]);
		expect(h.get).toHaveBeenLastCalledWith('/kms/keys/org/o%2F1/certifications');
		h.get.mockResolvedValueOnce({});
		expect(await kms.fetchOrgKeyCertifications('o1')).toEqual([]);
	});

	it('publishes the identity and certifications in one request', async () => {
		const certs = [{ purpose: 'content-key', ref: '', certification: 'Q0VSVA==' }];
		await kms.publishCertifications('MASTER-PUB', certs);
		expect(h.put).toHaveBeenLastCalledWith('/kms/keys/certifications', {
			master_public_key: 'MASTER-PUB',
			certifications: certs
		});
	});

	it('addresses each key by an encoded path', async () => {
		await kms.fetchMasterKey();
		await kms.fetchMailKey('a/b@faral.io');
		await kms.fetchAllMailKeys();
		await kms.fetchContentWrappingKey();
		await kms.fetchContentKey('doc:1/../x');
		await kms.fetchResourceKeys('res/1');
		expect(h.get.mock.calls.map((c) => c[0])).toEqual([
			'/kms/keys/master',
			'/kms/keys/mail/a%2Fb%40faral.io',
			'/kms/keys/mail',
			'/kms/keys/content-wrapping',
			'/kms/keys/content/doc%3A1%2F..%2Fx',
			'/kms/keys/resource/res%2F1'
		]);
	});

	it('stores keys with the body the KMS expects', async () => {
		await kms.storeMailKey('alias@faral.io', 'ENC', 'PUB');
		await kms.createContentKey('note:1', new Uint8Array([0, 1, 2, 250, 255]), 'note');
		expect(h.put).toHaveBeenNthCalledWith(1, '/kms/keys/mail/alias%40faral.io', {
			encrypted_private_key: 'ENC',
			public_key_armor: 'PUB'
		});
		expect(h.put).toHaveBeenNthCalledWith(2, '/kms/keys/content/note%3A1', {
			encrypted_content_key: btoa(String.fromCharCode(0, 1, 2, 250, 255)),
			content_type: 'note'
		});
	});

	it('revokes and deletes by encoded path', async () => {
		await kms.revokeMailKey('x/y@faral.io');
		await kms.deleteContentKey('doc/1');
		expect(h.del.mock.calls.map((c) => c[0])).toEqual([
			'/kms/keys/mail/x%2Fy%40faral.io',
			'/kms/keys/content/doc%2F1'
		]);
	});

	it('passes KMS refusals through to the caller', async () => {
		h.get.mockRejectedValue(new Error('403'));
		await expect(kms.fetchMasterKey()).rejects.toThrow('403');
	});
});

describe('account API calls', () => {
	it('session, sign-out and code exchange', async () => {
		await authApi.getSession();
		await authApi.logout();
		await authApi.exchangeAuthCode('code-1');
		expect(h.get).toHaveBeenCalledWith('/auth/session');
		expect(h.post).toHaveBeenNthCalledWith(1, '/auth/logout');
		expect(h.post).toHaveBeenNthCalledWith(2, '/auth/token-exchange', { code: 'code-1' });
	});

	it('password change reads the current parameters and submits the new verifier', async () => {
		await srpApi.getCredentials();
		const req = { current_verifier: 'c', srp_verifier: 'v' } as srpApi.ChangePasswordRequest;
		await srpApi.changePassword(req);
		expect(h.get).toHaveBeenCalledWith('/kms/auth/credentials');
		expect(h.put).toHaveBeenCalledWith('/auth/password', req);
	});

	it('vault status', async () => {
		await vaultApi.getStatus();
		expect(h.get.mock.calls.map((c) => c[0])).toEqual(['/vault/status']);
		// The public key is exported from the unlocked key (own-public-key.ts), never fetched.
		expect('getPublicKey' in vaultApi).toBe(false);
	});
});

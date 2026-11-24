import { describe, expect, it, vi } from 'vitest';

/**
 * The KMS routes the admin vault calls.
 *
 * Every user-scoped KMS route lives under `/keys`. Reaching for `/kms/org/{id}/admin` returns a
 * 404 that surfaces as a failed unlock with nothing explaining why — which is exactly what
 * happened, because a path is a string and nothing type-checks it. The web app has pinned its
 * equivalent all along, which is why it never had this bug; the admin portal had not, and did.
 */

vi.mock('$lib/api.js', () => ({ api: { get: vi.fn(), post: vi.fn() } }));

import { kmsPaths } from './vault.svelte.js';

describe('admin vault KMS paths', () => {
	it('puts every user-scoped route under /keys', () => {
		expect(kmsPaths.master).toBe('/kms/keys/master');
		expect(kmsPaths.mail).toBe('/kms/keys/mail');
		expect(kmsPaths.contentWrapping).toBe('/kms/keys/content-wrapping');
		expect(kmsPaths.orgAdminKey('org-1')).toBe('/kms/keys/org/org-1/admin');
	});

	it('scopes the organization key to a tenant', () => {
		expect(kmsPaths.orgAdminKey('45fd12bb-7e1b-4a51-a45e-ca1fa21dde70')).toBe(
			'/kms/keys/org/45fd12bb-7e1b-4a51-a45e-ca1fa21dde70/admin'
		);
	});

	it('escapes a tenant id rather than splicing it into the path raw', () => {
		expect(kmsPaths.orgAdminKey('a/b?c')).toBe('/kms/keys/org/a%2Fb%3Fc/admin');
	});
});

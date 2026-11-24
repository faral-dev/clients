import { describe, expect, it } from 'vitest';
import { generateOrgKeyPair } from './keygen.js';
import { generateMailKeyPair, isFaralOnlyKey } from './post-quantum.js';

/**
 * OpenPGP requires a user ID to carry a valid email address. That is easy to get wrong for keys
 * that do not belong to a person — an organization key, a shared resource key — where the
 * identity is cosmetic and the temptation is to write something label-shaped like
 * `org+example.com`. It is rejected at generation time, which in the onboarding flow means the
 * org keypair is never created and every feature built on it quietly has nothing to stand on.
 *
 * These pin the identity formats the apps actually use.
 */
describe('non-personal key identities', () => {
	it('rejects a user ID that is not an address', async () => {
		await expect(generateOrgKeyPair('Acme', 'org+acme.test')).rejects.toThrow(/user ID/i);
		// A mailbox key is made the other way (version 4), and is held to the same rule.
		await expect(generateMailKeyPair('Team', 'resource+acme.test')).rejects.toThrow(/user ID/i);
	});

	it('accepts the organization key identity used at owner onboarding', async () => {
		const key = await generateOrgKeyPair('Acme', 'org@acme.test');
		expect(key.publicKeyArmor).toContain('BEGIN PGP PUBLIC KEY BLOCK');
		// An organization key is of the one kind Faral accepts in that place.
		expect(await isFaralOnlyKey(key.publicKeyArmor)).toBe(true);
	});

	it('accepts the identities used for rotated org keys and shared resources', async () => {
		const orgId = '11111111-1111-1111-1111-111111111111';
		await expect(generateOrgKeyPair('Acme', `org+${orgId}@faral.local`)).resolves.toBeTruthy();
		await expect(
			generateMailKeyPair('Team', `resource+${orgId}@faral.local`)
		).resolves.toBeTruthy();
	});
});

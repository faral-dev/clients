import { describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';

const h = vi.hoisted(() => ({ key: null as unknown, ensured: 0 }));
vi.mock('./vault.svelte.js', () => ({
	vault: {
		ensureMailKey: async () => void h.ensured++,
		get mailPrivateKey() {
			return h.key;
		}
	}
}));
// The export must not ask the server for the key. Any request fails the test.
vi.stubGlobal(
	'fetch',
	vi.fn(async () => {
		throw new Error('the export made a request');
	})
);

import { ownPublicKeyArmor } from './own-public-key.js';

describe('ownPublicKeyArmor', () => {
	it('exports the public half of the unlocked key, and no private material', async () => {
		const { privateKey } = await openpgp.generateKey({
			userIDs: [{ email: 'me@example.test' }],
			format: 'object'
		});
		h.key = privateKey;

		const armor = await ownPublicKeyArmor();

		expect(armor).toContain('BEGIN PGP PUBLIC KEY BLOCK');
		expect(armor).not.toContain('PRIVATE');
		const exported = await openpgp.readKey({ armoredKey: armor });
		expect(exported.isPrivate()).toBe(false);
		expect(exported.getFingerprint()).toBe(privateKey.getFingerprint());
		expect(h.ensured).toBeGreaterThan(0);
		expect(fetch).not.toHaveBeenCalled();
	});

	it('fails visibly when the key is not unlocked', async () => {
		h.key = null;
		await expect(ownPublicKeyArmor()).rejects.toThrow('Unlock your keys');
	});
});

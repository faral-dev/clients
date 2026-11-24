import { describe, expect, it } from 'vitest';
import { accountOwnerOf } from '@faral/keys/account';
import { isPostQuantumSigningKey } from '@faral/keys/certify';
import { hasPostQuantumSubkey, isFaralOnlyKey, isPostQuantumKey } from '@faral/keys/post-quantum';
import { testAccount, testMailKey } from './account.js';

// The test accounts must be of the kinds a real account has, or tests that use them say
// nothing about real accounts.
describe('test accounts', () => {
	it('have a Master key and a Content key of the post-quantum kind, bound to the address', async () => {
		const account = await testAccount('alice@example.test');
		expect(isPostQuantumSigningKey(account.master.priv)).toBe(true);
		expect(await isFaralOnlyKey(account.master.pubArmor)).toBe(true);
		expect(await isFaralOnlyKey(account.content.armor)).toBe(true);
		expect(accountOwnerOf(account.master.priv)).toBe('alice@example.test');
		expect(account.root).toHaveLength(32);
	}, 60_000);

	it('make a Mail key with a classical and an ML-KEM subkey', async () => {
		const mail = await testMailKey('Alice', 'alice@example.test');
		expect(mail.pub.subkeys).toHaveLength(2);
		expect(await hasPostQuantumSubkey(mail.pubArmor)).toBe(true);
		expect(await isPostQuantumKey(mail.pubArmor)).toBe(false);
		expect(await isFaralOnlyKey(mail.pubArmor)).toBe(false);
	}, 60_000);
});

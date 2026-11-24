import { describe, expect, it, vi } from 'vitest';
// Member keys are checked against published identities before a wrap (key-trust.ts). These
// tests are about the wraps; the check is a stand-in here and has its own tests.
const trustCheck = vi.hoisted(() => ({ one: vi.fn(async () => {}), many: vi.fn(async () => {}) }));
vi.mock('./key-trust.js', () => ({
	checkPeerWrappingKey: trustCheck.one,
	checkWrappingTargets: trustCheck.many
}));
import type { PrivateKey } from 'openpgp';
import { createPersonalMailboxKeyMaterial } from './personal-mailbox-crypto.js';

/**
 * An extra mailbox is provisioned by an administrator who must not be able to read it.
 *
 * Both wrapped copies of its key go to the owner's Mail key. The properties a reviewer cares
 * about: the owner opens both, nobody else does (not the provisioning admin, not the org key),
 * and the key is bound to the mailbox address so senders' WKD lookups accept it.
 */

type Pair = { publicKey: string; key: PrivateKey };

async function parsed(k: { publicKeyArmor: string; privateKeyArmor: string }): Promise<Pair> {
	const { readPrivateKey } = await import('openpgp');
	return {
		publicKey: k.publicKeyArmor,
		key: await readPrivateKey({ armoredKey: k.privateKeyArmor })
	};
}
/** A Mail key: a classical and an ML-KEM subkey. */
async function pair(email: string): Promise<Pair> {
	return parsed(
		await (await import('@faral/keys/post-quantum')).generateMailKeyPair('Test', email)
	);
}
/** An organization key: version 6, post-quantum. */
async function orgPair(email: string): Promise<Pair> {
	return parsed(await (await import('@faral/keys/keygen')).generateOrgKeyPair('Org', email));
}

async function open(blob: string, key: PrivateKey): Promise<string> {
	const { decrypt, readMessage } = await import('openpgp');
	const { data } = await decrypt({
		message: await readMessage({
			binaryMessage: Uint8Array.from(atob(blob), (c) => c.charCodeAt(0))
		}),
		decryptionKeys: key,
		format: 'utf8'
	});
	return data as string;
}

describe('createPersonalMailboxKeyMaterial', () => {
	it('wraps both copies to the owner, so the owner can open them and the admin cannot', async () => {
		const ownerMail = await pair('jan@acme.test');
		const admin = await pair('admin@acme.test');
		const org = await orgPair('org@acme.test');

		const material = await createPersonalMailboxKeyMaterial({
			ownerUserId: 'u-jan',
			ownerEmail: 'jan@acme.test',
			ownerMailPublicKey: ownerMail.publicKey,
			name: 'Jan private',
			address: 'jan.private@acme.test'
		});

		expect(material.owner_user_id).toBe('u-jan');
		expect(material.name).toBe('Jan private');
		expect(material.address).toBe('jan.private@acme.test');
		expect(await open(material.encrypted_private_key, ownerMail.key)).toBe(
			material.privateKeyArmor
		);
		expect(await open(material.owner_encrypted_private_key, ownerMail.key)).toBe(
			material.privateKeyArmor
		);
		for (const outsider of [admin.key, org.key]) {
			await expect(open(material.encrypted_private_key, outsider)).rejects.toThrow();
			await expect(open(material.owner_encrypted_private_key, outsider)).rejects.toThrow();
		}
	});

	it('binds the key to the mailbox address and pairs it with the wrapped private key', async () => {
		const ownerMail = await pair('jan@acme.test');
		const { readKey, readPrivateKey } = await import('openpgp');

		const material = await createPersonalMailboxKeyMaterial({
			ownerUserId: 'u-jan',
			ownerEmail: 'jan@acme.test',
			ownerMailPublicKey: ownerMail.publicKey,
			name: 'Jan private',
			address: 'jan.private@acme.test'
		});

		const pub = await readKey({ armoredKey: material.public_key });
		expect(pub.getUserIDs()).toEqual(['Jan private <jan.private@acme.test>']);
		const priv = await readPrivateKey({ armoredKey: material.privateKeyArmor });
		expect(priv.getFingerprint()).toBe(pub.getFingerprint());
	});

	it('refuses an owner who has no Mail key yet, rather than creating an unreadable mailbox', async () => {
		await expect(
			createPersonalMailboxKeyMaterial({
				ownerUserId: 'u-new',
				ownerEmail: 'new@acme.test',
				ownerMailPublicKey: '',
				name: 'New',
				address: 'new.private@acme.test'
			})
		).rejects.toThrow('has not set up their encryption keys');
	});
});

import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import * as pgp from 'openpgp';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The vault holds the account's keys in the browser: the Master key and the root secret, which
// arrive together from the login page, and the Mail and Content keys the KMS keeps wrapped
// under the root. These pin that the account's own keys are only ever obtained by unwrapping
// with the root (the server holds none, so it cannot write a blob the vault accepts), that a
// Master or Content key of another kind than the account has is refused, that the cache
// survives a reload but not a sign-out, and that a broken or foreign piece makes the session
// report itself incomplete.

const h = vi.hoisted(() => ({
	fetchAllMailKeys: vi.fn(),
	fetchRetiredMailKeys: vi.fn(),
	fetchContentWrappingKey: vi.fn(),
	getStatus: vi.fn(),
	requestVaultHandoff: vi.fn(),
	tokens: { sessionToken: 'session-1' as string | null }
}));

vi.mock('$lib/kms/client.js', () => ({
	fetchAllMailKeys: h.fetchAllMailKeys,
	fetchRetiredMailKeys: h.fetchRetiredMailKeys,
	fetchContentWrappingKey: h.fetchContentWrappingKey
}));
vi.mock('$lib/api/vault.js', () => ({ getStatus: h.getStatus }));
const clearSharedMailboxKeys = vi.hoisted(() => vi.fn());
vi.mock('./shared-mailbox-crypto.js', () => ({ clearSharedMailboxKeys }));
vi.mock('$lib/utils/platform.js', () => ({ isTauri: () => false }));
vi.mock('@faral/keys/handoff', () => ({ requestVaultHandoff: h.requestVaultHandoff }));
vi.mock('$lib/stores/tokens.svelte.js', () => ({ tokens: h.tokens }));

import {
	encodeVaultPayload,
	UNSUPPORTED_ACCOUNT_KEYS,
	wrapOwnPrivateKey
} from '@faral/keys/account';
import { WRAP_PURPOSE } from '@faral/keys/wrap';
import { testAccount, testMailKey, type TestAccount, type TestKey } from '$lib/testing/account.js';

const OWNER = 'zq1-alba@faralmail.com';
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));

let alice: TestAccount, mallory: TestAccount;
let primaryMail: TestKey, aliasMail: TestKey;
/** A key of the kind Master and Content keys were before: version 4, Curve25519. */
let oldKind: { armor: string; pubArmor: string };

/** One of the account's own private keys as the KMS stores it: a wrap under the root. */
const wrapMail = async (key: TestKey, address: string, account = alice) =>
	b64(
		await wrapOwnPrivateKey(account.root, WRAP_PURPOSE.mailKey, key.armor, account.email, address)
	);
const wrapContent = async (armor: string, account = alice) =>
	b64(await wrapOwnPrivateKey(account.root, WRAP_PURPOSE.contentKey, armor, account.email));

/** What a server can make without the root: a private key encrypted to the Master public key. */
async function wrapToMasterPublicKey(childArmor: string, masterPubArmor: string): Promise<string> {
	const armored = (await pgp.encrypt({
		message: await pgp.createMessage({ text: childArmor }),
		encryptionKeys: await pgp.readKey({ armoredKey: masterPubArmor })
	})) as string;
	return btoa(armored);
}

beforeAll(async () => {
	[alice, mallory, primaryMail, aliasMail] = await Promise.all([
		testAccount(OWNER, 'Alice'),
		testAccount('zq4-mox@faralmail.com', 'Mallory'),
		testMailKey('Alice', OWNER),
		testMailKey('Admin', 'admin@faral.io')
	]);
	const old = await pgp.generateKey({
		type: 'ecc',
		curve: 'curve25519Legacy',
		userIDs: [{ email: `master+${OWNER}` }],
		format: 'armored'
	});
	oldKind = { armor: old.privateKey, pubArmor: old.publicKey };
});

/** A fresh vault module, as after a page load. IndexedDB persists across calls. */
async function loadVault() {
	vi.resetModules();
	return (await import('./vault.svelte.js')).vault;
}

/** A vault that took the account's keys from the login page. */
async function unlocked() {
	const vault = await loadVault();
	expect(await vault.unlockFromLogin()).toBe(true);
	return vault;
}

beforeEach(async () => {
	globalThis.indexedDB = new IDBFactory();
	h.fetchAllMailKeys.mockReset();
	h.fetchRetiredMailKeys.mockReset();
	h.fetchRetiredMailKeys.mockResolvedValue([]);
	h.fetchContentWrappingKey.mockReset();
	h.getStatus.mockReset();
	h.requestVaultHandoff.mockReset();
	h.tokens.sessionToken = 'session-1';
	vi.spyOn(console, 'error').mockImplementation(() => {});

	h.requestVaultHandoff.mockResolvedValue(
		encodeVaultPayload({ format: 2, masterArmor: alice.master.armor, root: alice.root })
	);
	h.fetchAllMailKeys.mockImplementation(async () => [
		{
			email_address: 'Zq1-Alba@FaralMail.com',
			encrypted_private_key: await wrapMail(primaryMail, OWNER)
		},
		{
			email_address: 'admin@faral.io',
			encrypted_private_key: await wrapMail(aliasMail, 'admin@faral.io')
		}
	]);
	h.fetchContentWrappingKey.mockImplementation(async () => ({
		encrypted_private_key: await wrapContent(alice.content.armor),
		public_key_armor: alice.content.pubArmor
	}));
});

describe('the Master key', () => {
	it('survives a reload through the keyring with the root secret, and nothing without it is ready', async () => {
		expect(await (await loadVault()).ensureReady()).toBe(false);

		await unlocked();
		const reloaded = await loadVault();
		expect(await reloaded.ensureReady()).toBe(true);
		expect(reloaded.privateKey!.getFingerprint()).toBe(alice.master.fpr);
		expect(reloaded.rootSecret).toEqual(alice.root);
		expect(await reloaded.ensureContentKey()).toBe(true);
	});

	it('does not survive a sign-out, and neither does the root secret', async () => {
		const vault = await unlocked();
		await vault.ensureMailKey();
		clearSharedMailboxKeys.mockClear();
		await vault.lock();
		expect(vault.privateKey).toBeNull();
		expect(vault.rootSecret).toBeNull();
		// The shared mailbox keys held in memory go with it.
		expect(clearSharedMailboxKeys).toHaveBeenCalledWith();
		expect(vault.mailPrivateKey).toBeNull();
		expect(vault.contentPrivateKey).toBeNull();
		const after = await loadVault();
		expect(await after.ensureReady()).toBe(false);
		expect(after.rootSecret).toBeNull();
	});

	// A Master key is a version 6 key that signs with ML-DSA-65 with Ed25519. A key of another
	// kind in its place is refused: it is not used and it is not cached.
	it('is refused when the login page hands over a key of an older kind', async () => {
		h.requestVaultHandoff.mockResolvedValue(
			encodeVaultPayload({ format: 2, masterArmor: oldKind.armor, root: alice.root })
		);
		const vault = await loadVault();
		expect(await vault.unlockFromLogin()).toBe(false);
		expect(vault.privateKey).toBeNull();
		expect(vault.rootSecret).toBeNull();
		expect(console.error).toHaveBeenCalledWith(
			expect.stringContaining('not accepted'),
			expect.objectContaining({ message: UNSUPPORTED_ACCOUNT_KEYS })
		);
		expect(await (await loadVault()).ensureReady()).toBe(false);
	});

	it('is not restored from a keyring that holds a key of an older kind, or no root secret', async () => {
		const { keyring } = await import('$lib/kms/keyring.js');
		const rootBase64 = b64(alice.root);

		// An older kind of Master key, with a root secret.
		await keyring.storeMasterKey(oldKind.armor);
		await keyring.storeRootSecret(rootBase64);
		let vault = await loadVault();
		expect(await vault.ensureReady()).toBe(false);
		expect(vault.privateKey).toBeNull();
		expect(vault.rootSecret).toBeNull();
		// It is discarded, so the next page load asks the login page for the keys.
		expect(await (await import('$lib/kms/keyring.js')).keyring.hasPersonalKey()).toBe(false);

		// The right kind of Master key, but no root secret: none of the other keys would open.
		const again = (await import('$lib/kms/keyring.js')).keyring;
		await again.storeMasterKey(alice.master.armor);
		vault = await loadVault();
		expect(await vault.ensureReady()).toBe(false);
		expect(vault.privateKey).toBeNull();
		expect(await (await import('$lib/kms/keyring.js')).keyring.hasPersonalKey()).toBe(false);
	});
});

describe('mail keys', () => {
	it('are unwrapped with the root secret, primary first, every address available for decryption', async () => {
		const vault = await unlocked();
		expect(await vault.ensureMailKey()).toBe(true);

		expect(vault.mailPrivateKey!.getFingerprint()).toBe(primaryMail.fpr);
		expect(vault.mailPrivateKeys.map((k) => k.getFingerprint())).toEqual([
			primaryMail.fpr,
			aliasMail.fpr
		]);
		expect(vault.getMailKey('ADMIN@faral.io')!.getFingerprint()).toBe(aliasMail.fpr);
		expect(vault.getMailKey('nobody@faral.io')).toBeNull();

		// Already loaded: no second trip to the KMS.
		await vault.ensureMailKey();
		await vault.ensureMailKey('admin@faral.io');
		expect(h.fetchAllMailKeys).toHaveBeenCalledTimes(1);
	});

	// A message can be on screen before the keys arrive (right after sign-in). Svelte redraws
	// it only when the Map is replaced: it does not see a `set` on the same Map. Effects do
	// not run in this test environment, so the replacement itself is what is checked.
	it('replace the Map when they arrive, from KMS and from the keyring', async () => {
		const vault = await unlocked();
		const before = vault.mailKeysByAddress;
		await vault.ensureMailKey();
		expect(vault.mailKeysByAddress).not.toBe(before);
		expect(before.size).toBe(0);

		// After a reload the key of one address comes from the keyring.
		const reloaded = await loadVault();
		const empty = reloaded.mailKeysByAddress;
		await reloaded.ensureMailKey('admin@faral.io');
		expect(reloaded.mailKeysByAddress).not.toBe(empty);
		expect(empty.size).toBe(0);
	});

	it('come from the keyring after a reload', async () => {
		await (await unlocked()).ensureMailKey();
		h.fetchAllMailKeys.mockClear();

		const reloaded = await loadVault();
		expect(await reloaded.ensureMailKey('admin@faral.io')).toBe(true);
		expect(reloaded.getMailKey('admin@faral.io')!.getFingerprint()).toBe(aliasMail.fpr);
		expect(h.fetchAllMailKeys).not.toHaveBeenCalled();
	});

	it("wrapped under another account's root are refused", async () => {
		h.fetchAllMailKeys.mockImplementation(async () => [
			{
				email_address: OWNER,
				encrypted_private_key: await wrapMail(primaryMail, OWNER, { ...mallory, email: OWNER })
			}
		]);
		const vault = await unlocked();
		await expect(vault.ensureMailKey()).rejects.toThrow(/log out and log back in/);
		expect(vault.mailPrivateKey).toBeNull();
	});

	it('wrapped for another address of the same account are refused', async () => {
		h.fetchAllMailKeys.mockImplementation(async () => [
			{ email_address: OWNER, encrypted_private_key: await wrapMail(aliasMail, 'admin@faral.io') }
		]);
		const vault = await unlocked();
		await expect(vault.ensureMailKey()).rejects.toThrow();
		expect(vault.mailPrivateKey).toBeNull();
	});

	it('need the Master key first', async () => {
		const vault = await loadVault();
		expect(await vault.ensureMailKey()).toBe(false);
		expect(h.fetchAllMailKeys).not.toHaveBeenCalled();
	});

	// A Mail key the account replaced is not current any more, but mail that arrived while it
	// was current is encrypted to it: the vault keeps it for reading, after the current keys.
	it('that the account replaced are kept, for reading only', async () => {
		const before = await testMailKey('Alice', OWNER);
		h.fetchRetiredMailKeys.mockImplementation(async () => [
			{
				email_address: 'Zq1-Alba@FaralMail.com',
				encrypted_private_key: await wrapMail(before, OWNER)
			}
		]);
		const vault = await unlocked();
		expect(await vault.ensureMailKey()).toBe(true);

		expect(vault.mailPrivateKey!.getFingerprint()).toBe(primaryMail.fpr);
		expect(vault.mailPrivateKeys.map((k) => k.getFingerprint())).toEqual([
			primaryMail.fpr,
			aliasMail.fpr,
			before.fpr
		]);
		expect([...vault.mailKeysByAddress.values()].map((k) => k.getFingerprint())).toEqual([
			primaryMail.fpr,
			aliasMail.fpr
		]);

		// Replacing a key in this session moves the one it replaces to the reading keys.
		const next = await testMailKey('Alice', OWNER);
		await vault.replaceMailKey('Zq1-Alba@FaralMail.com', next.armor);
		expect(vault.getMailKey(OWNER)!.getFingerprint()).toBe(next.fpr);
		expect(vault.mailPrivateKey!.getFingerprint()).toBe(next.fpr);
		expect(vault.mailPrivateKeys.map((k) => k.getFingerprint())).toEqual([
			next.fpr,
			aliasMail.fpr,
			before.fpr,
			primaryMail.fpr
		]);
		// The same key again changes nothing.
		await vault.replaceMailKey(OWNER, next.armor);
		expect(vault.mailPrivateKeys).toHaveLength(4);

		// Reading them again starts from what the key service holds; sign-out drops them.
		await vault.reloadMailKeys();
		expect(vault.mailPrivateKeys.map((k) => k.getFingerprint())).toEqual([
			primaryMail.fpr,
			aliasMail.fpr,
			before.fpr
		]);
		await vault.lock();
		expect(vault.mailPrivateKeys).toEqual([]);
	});

	it('still open current mail when the replaced keys cannot be read', async () => {
		h.fetchRetiredMailKeys.mockRejectedValue(new Error('offline'));
		const vault = await unlocked();
		expect(await vault.ensureMailKey()).toBe(true);
		expect(vault.mailPrivateKeys.map((k) => k.getFingerprint())).toEqual([
			primaryMail.fpr,
			aliasMail.fpr
		]);

		// A replaced key that is not a wrap of this account is not taken either.
		h.fetchRetiredMailKeys.mockResolvedValue([
			{ email_address: OWNER, encrypted_private_key: btoa('not a wrap') }
		]);
		await vault.reloadMailKeys();
		expect(vault.mailPrivateKeys).toHaveLength(2);
	});
});

describe('the content key', () => {
	it('is unwrapped once and cached across a reload', async () => {
		const vault = await unlocked();
		expect(await vault.ensureContentKey()).toBe(true);
		expect(vault.contentPrivateKey!.getFingerprint()).toBe(alice.content.fpr);
		expect(vault.contentPublicKey!.getFingerprint()).toBe(alice.content.fpr);

		const reloaded = await loadVault();
		expect(await reloaded.ensureContentKey()).toBe(true);
		expect(reloaded.contentPublicKey!.getFingerprint()).toBe(alice.content.fpr);
		expect(h.fetchContentWrappingKey).toHaveBeenCalledTimes(1);
	});

	it('takes its public half from the private key, not from a key the server substitutes', async () => {
		h.fetchContentWrappingKey.mockImplementation(async () => ({
			encrypted_private_key: await wrapContent(alice.content.armor),
			public_key_armor: mallory.content.pubArmor
		}));
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const vault = await unlocked();
		expect(await vault.ensureContentKey()).toBe(true);
		expect(vault.contentPublicKey!.getFingerprint()).toBe(alice.content.fpr);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('does not match'));
	});

	// A Content key is a version 6 key whose only encryption subkey is ML-KEM. A key of another
	// kind in its place is refused with an error that says so; it is not used and not cached.
	it('is refused when the stored key is of an older kind', async () => {
		h.fetchContentWrappingKey.mockImplementation(async () => ({
			encrypted_private_key: await wrapContent(oldKind.armor),
			public_key_armor: oldKind.pubArmor
		}));
		const vault = await unlocked();
		await expect(vault.ensureContentKey()).rejects.toThrow(UNSUPPORTED_ACCOUNT_KEYS);
		expect(vault.contentPrivateKey).toBeNull();
		expect(vault.contentPublicKey).toBeNull();
		expect(await vault.verifyFullSession()).toBe(false);
		// A Mail key in its place is refused too: it has a classical subkey.
		h.fetchContentWrappingKey.mockImplementation(async () => ({
			encrypted_private_key: await wrapContent(primaryMail.armor),
			public_key_armor: primaryMail.pubArmor
		}));
		await expect(vault.ensureContentKey()).rejects.toThrow(UNSUPPORTED_ACCOUNT_KEYS);
		const { keyring } = await import('$lib/kms/keyring.js');
		expect(await keyring.loadContentPrivKey()).toBeNull();
	});

	it('is read from the KMS when the cached copy is of an older kind', async () => {
		await unlocked();
		const { keyring } = await import('$lib/kms/keyring.js');
		await keyring.storeContentPrivKey(oldKind.armor);

		const reloaded = await loadVault();
		expect(await reloaded.ensureContentKey()).toBe(true);
		expect(reloaded.contentPrivateKey!.getFingerprint()).toBe(alice.content.fpr);
		expect(h.fetchContentWrappingKey).toHaveBeenCalledTimes(1);
	});

	it('is an error when the KMS has none', async () => {
		h.fetchContentWrappingKey.mockResolvedValue({
			encrypted_private_key: '',
			public_key_armor: ''
		});
		const vault = await unlocked();
		await expect(vault.ensureContentKey()).rejects.toThrow(/no content wrapping key/);
	});

	it('is not available without the Master key', async () => {
		expect(await (await loadVault()).ensureContentKey()).toBe(false);
		expect(h.fetchContentWrappingKey).not.toHaveBeenCalled();
	});
});

// The server only needs a public key to encrypt a private key of its own to the Master key.
// It holds no root, and the vault takes nothing else.
describe('a key the server made', () => {
	it('is refused as a mail or content key when it is wrapped to the Master public key', async () => {
		h.fetchAllMailKeys.mockImplementation(async () => [
			{
				email_address: OWNER,
				encrypted_private_key: await wrapToMasterPublicKey(
					mallory.content.armor,
					alice.master.pubArmor
				)
			}
		]);
		h.fetchContentWrappingKey.mockImplementation(async () => ({
			encrypted_private_key: await wrapToMasterPublicKey(
				mallory.content.armor,
				alice.master.pubArmor
			),
			public_key_armor: mallory.content.pubArmor
		}));
		const vault = await unlocked();
		await expect(vault.ensureMailKey()).rejects.toThrow();
		await expect(vault.ensureContentKey()).rejects.toThrow();
		expect(vault.mailPrivateKey).toBeNull();
		expect(vault.contentPrivateKey).toBeNull();
	});
});

describe('verifyFullSession', () => {
	it('is true only when Master, mail and content keys are all in hand', async () => {
		expect(await (await loadVault()).verifyFullSession()).toBe(false);
		const vault = await unlocked();
		expect(await vault.verifyFullSession()).toBe(true);
		expect(vault.mailPrivateKeys.map((k) => k.getFingerprint())).toEqual([
			primaryMail.fpr,
			aliasMail.fpr
		]);
		expect(vault.contentPrivateKey!.getFingerprint()).toBe(alice.content.fpr);
	});

	it('is false when the KMS cannot provide a child key', async () => {
		h.fetchContentWrappingKey.mockRejectedValue(new Error('503'));
		expect(await (await unlocked()).verifyFullSession()).toBe(false);
	});
});

describe('checkStatus', () => {
	it('restores the key and reads the published fingerprint', async () => {
		await unlocked();
		h.getStatus.mockResolvedValue({ hasKey: true, fingerprint: 'ABCD' });
		const vault = await loadVault();
		await vault.checkStatus();
		expect(vault.fingerprint).toBe('ABCD');
		expect(vault.privateKey).not.toBeNull();

		h.getStatus.mockRejectedValue(new Error('offline'));
		await vault.checkStatus();
		expect(vault.fingerprint).toBeNull();
	});
});

describe('a corrupted keyring', () => {
	it('is discarded rather than trusted', async () => {
		const { keyring } = await import('$lib/kms/keyring.js');
		await keyring.storeMasterKey(
			'-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nnot a key\n-----END PGP PRIVATE KEY BLOCK-----'
		);
		await keyring.storeRootSecret(b64(alice.root));
		const vault = await loadVault();
		expect(await vault.ensureReady()).toBe(false);
		const fresh = await import('$lib/kms/keyring.js');
		expect(await fresh.keyring.hasPersonalKey()).toBe(false);
	});
});

describe('unlockFromLogin', () => {
	it('takes the Master key and the root secret from the login broker for the current session', async () => {
		const vault = await loadVault();
		expect(await vault.unlockFromLogin()).toBe(true);
		expect(h.requestVaultHandoff).toHaveBeenCalledWith('session-1');
		expect(vault.privateKey!.getFingerprint()).toBe(alice.master.fpr);
		expect(vault.rootSecret).toEqual(alice.root);
		expect(await (await loadVault()).ensureReady()).toBe(true);
	});

	it('discards keys that arrive after the session changed', async () => {
		const payload = encodeVaultPayload({
			format: 2,
			masterArmor: alice.master.armor,
			root: alice.root
		});
		h.requestVaultHandoff.mockImplementation(async () => {
			h.tokens.sessionToken = 'someone-else';
			return payload;
		});
		const vault = await loadVault();
		expect(await vault.unlockFromLogin()).toBe(false);
		expect(vault.privateKey).toBeNull();
		expect(vault.rootSecret).toBeNull();
	});

	it('fails closed without a session, a payload, or a readable payload', async () => {
		h.tokens.sessionToken = null;
		expect(await (await loadVault()).unlockFromLogin()).toBe(false);
		expect(h.requestVaultHandoff).not.toHaveBeenCalled();

		h.tokens.sessionToken = 'session-1';
		h.requestVaultHandoff.mockResolvedValue(null);
		expect(await (await loadVault()).unlockFromLogin()).toBe(false);

		h.requestVaultHandoff.mockResolvedValue('garbage');
		const vault = await loadVault();
		expect(await vault.unlockFromLogin()).toBe(false);
		expect(vault.privateKey).toBeNull();
	});

	// What the login page handed over before accounts had a root secret: the Master key alone.
	it('refuses a Master key that comes without a root secret', async () => {
		h.requestVaultHandoff.mockResolvedValue(alice.master.armor);
		const vault = await loadVault();
		expect(await vault.unlockFromLogin()).toBe(false);
		expect(vault.privateKey).toBeNull();
		expect(await (await loadVault()).ensureReady()).toBe(false);
	});
});

import { generateMailKeyPair, hasPostQuantumSubkey, isPostQuantumKey } from './post-quantum.js';
import { describe, expect, it, vi } from 'vitest';
import * as nodeCrypto from 'node:crypto';
import * as openpgp from 'openpgp';

// argon2-browser loads its WASM over fetch, which Node cannot do; Node's own Argon2 stands in.
vi.mock('argon2-browser/dist/argon2-bundled.min.js', () => ({
	default: {
		hash: async (o: {
			pass: string;
			salt: Uint8Array;
			time: number;
			mem: number;
			parallelism: number;
			hashLen: number;
			type: number;
		}) => ({
			hash: new Uint8Array(
				(nodeCrypto as any).argon2Sync((['argon2d', 'argon2i', 'argon2id'] as const)[o.type], {
					message: o.pass,
					nonce: o.salt,
					parallelism: o.parallelism,
					tagLength: o.hashLen,
					memory: o.mem,
					passes: o.time
				})
			)
		})
	}
}));
const hasNativeArgon2 = typeof (nodeCrypto as any).argon2Sync === 'function';
// These tests derive keys with Node's own Argon2. A Node without it must fail here, by name:
// a skipped suite would report success with no test of account keys or recovery run.
if (!hasNativeArgon2)
	throw new Error('These tests need a Node.js that has crypto.argon2Sync (see .nvmrc).');

import {
	accountOwnerOf,
	deriveRecoveryKeys,
	decodeVaultPayload,
	encodeVaultPayload,
	FORMAT2_IV_MARKER,
	generateKeyHierarchyV2,
	isFormat2Account,
	openAccountKeys,
	openAccountKeysWithPhrase,
	newRecoveryPhrase,
	openChildPrivateKey,
	recoveryParamsForUpload,
	sealAccountKeys,
	sealForPassword,
	wrapNewMailKey,
	sealRootForRecovery,
	UNSUPPORTED_ACCOUNT_KEYS,
	WRAPPED_ROOT_LENGTH
} from './account.js';
import { encryptChildKey } from './keygen.js';
import { deriveKey, generateSalt } from './passphrase.js';
import { isWrapV2, WRAP_PURPOSE } from './wrap.js';

const EMAIL = 'alice@example.test';
const PASSWORD = 'correct horse battery staple';

describe('key format 2 account', () => {
	it('is created in the shape registration already sends, with every private key wrapped under the root', async () => {
		const h = await generateKeyHierarchyV2('Alice', EMAIL, PASSWORD);
		// Others encrypt to the Content key and that is stored for years: ML-KEM only. The Mail
		// key is published to the outside and the Master key only signs; both are as before.
		expect(await isPostQuantumKey(h.content.publicKeyArmor)).toBe(true);
		expect(await hasPostQuantumSubkey(h.mail.publicKeyArmor)).toBe(true);
		expect(await isPostQuantumKey(h.mail.publicKeyArmor)).toBe(false);
		// The Master key and the Content key are version 6 keys that sign with ML-DSA-65 with
		// Ed25519; what is encrypted to the Master key goes to an ML-KEM subkey only.
		expect(await isPostQuantumKey(h.master.publicKeyArmor)).toBe(true);
		for (const armor of [h.master.publicKeyArmor, h.content.publicKeyArmor]) {
			const key = await openpgp.readKey({ armoredKey: armor });
			expect(key.keyPacket.version).toBe(6);
			expect(key.keyPacket.algorithm).toBe(30);
		}
		const mailKey = await openpgp.readKey({ armoredKey: h.mail.publicKeyArmor });
		expect(mailKey.keyPacket.version).toBe(4);
		expect(h.keyFormat).toBe(2);
		expect(h.rootSecret).toHaveLength(32);
		expect(isFormat2Account(h.masterKeyIV)).toBe(true);
		expect(isWrapV2(h.encryptedMasterKey.subarray(0, WRAPPED_ROOT_LENGTH))).toBe(true);
		expect(isWrapV2(h.encryptedMasterKey.subarray(WRAPPED_ROOT_LENGTH))).toBe(true);
		expect(h.recoveryBlob).toHaveLength(WRAPPED_ROOT_LENGTH);
		expect(isWrapV2(h.mail.encryptedPrivateKey)).toBe(true);
		expect(isWrapV2(h.content.encryptedPrivateKey)).toBe(true);
		expect(h.recoveryPhrase.split(' ')).toHaveLength(24);
		// Nothing that is uploaded holds the root or a private key in the clear.
		const uploaded = [
			h.encryptedMasterKey,
			h.recoveryBlob,
			h.mail.encryptedPrivateKey,
			h.content.encryptedPrivateKey
		];
		for (const blob of uploaded) {
			const s = Buffer.from(blob).toString('latin1');
			expect(s).not.toContain('PRIVATE KEY');
			expect(Buffer.from(blob).includes(Buffer.from(h.rootSecret))).toBe(false);
		}
	});

	it('opens with the password and gives back the same keys', async () => {
		const h = await generateKeyHierarchyV2('Alice', EMAIL, PASSWORD);
		const kek = await deriveKey(PASSWORD, h.encryptionSalt, h.keyParams);
		const keys = await openAccountKeys(kek, h.encryptedMasterKey, h.masterKeyIV, EMAIL);
		expect(keys.format).toBe(2);
		expect(keys.root).toEqual(h.rootSecret);
		expect(keys.masterArmor).toBe(h.master.privateKeyArmor);

		// The Master key that comes out is a key the library reads.
		expect((await openpgp.readPrivateKey({ armoredKey: keys.masterArmor })).isPrivate()).toBe(true);
		const mail = await openChildPrivateKey(
			{ root: keys.root },
			WRAP_PURPOSE.mailKey,
			h.mail.encryptedPrivateKey,
			EMAIL,
			EMAIL
		);
		const content = await openChildPrivateKey(
			{ root: keys.root },
			WRAP_PURPOSE.contentKey,
			h.content.encryptedPrivateKey,
			EMAIL
		);
		expect(mail).toBe(h.mail.privateKeyArmor);
		expect(content).toBe(h.content.privateKeyArmor);
	});

	it('does not open with a wrong password', async () => {
		const h = await generateKeyHierarchyV2('Alice', EMAIL, PASSWORD);
		const wrong = await deriveKey('not the password', h.encryptionSalt, h.keyParams);
		await expect(
			openAccountKeys(wrong, h.encryptedMasterKey, h.masterKeyIV, EMAIL)
		).rejects.toThrow();
	});

	it('opens with the recovery phrase, and not with another phrase', async () => {
		const h = await generateKeyHierarchyV2('Alice', EMAIL, PASSWORD);
		const phrase = await deriveRecoveryKeys(h.recoveryPhrase, h.recoverySalt, h.recoveryParams);
		const keys = await openAccountKeysWithPhrase(
			phrase.wrapKey,
			h.recoveryBlob,
			h.encryptedMasterKey,
			EMAIL
		);
		expect(keys.root).toEqual(h.rootSecret);
		expect(keys.masterArmor).toBe(h.master.privateKeyArmor);
		// The proof the server is shown is the one made at signup, and it is not the wrap key.
		expect(phrase.auth).toEqual(h.recoveryAuth);
		expect(phrase.auth).toHaveLength(32);

		const other = await deriveRecoveryKeys(
			'abandon '.repeat(23) + 'art',
			h.recoverySalt,
			h.recoveryParams
		);
		expect(other.auth).not.toEqual(h.recoveryAuth);
		await expect(
			openAccountKeysWithPhrase(other.wrapKey, h.recoveryBlob, h.encryptedMasterKey, EMAIL)
		).rejects.toThrow();
		// The phrase run through the password derivation is not the recovery key either.
		const asPassword = await deriveKey(h.recoveryPhrase, h.recoverySalt, h.recoveryParams);
		await expect(
			openAccountKeysWithPhrase(asPassword, h.recoveryBlob, h.encryptedMasterKey, EMAIL)
		).rejects.toThrow();
	});

	// A database writer cannot give one account another account's blobs.
	it('does not open for another account', async () => {
		const h = await generateKeyHierarchyV2('Alice', EMAIL, PASSWORD);
		const kek = await deriveKey(PASSWORD, h.encryptionSalt, h.keyParams);
		await expect(
			openAccountKeys(kek, h.encryptedMasterKey, h.masterKeyIV, 'mallory@example.test')
		).rejects.toThrow();
	});

	it('keeps the password blob and the recovery blob from standing in for each other', async () => {
		const h = await generateKeyHierarchyV2('Alice', EMAIL, PASSWORD);
		const kek = await deriveKey(PASSWORD, h.encryptionSalt, h.keyParams);
		// The recovery blob in the place of the wrapped root.
		const swapped = new Uint8Array(h.encryptedMasterKey);
		swapped.set(h.recoveryBlob, 0);
		await expect(openAccountKeys(kek, swapped, h.masterKeyIV, EMAIL)).rejects.toThrow();
	});

	it('changes the password without changing the root or any other key', async () => {
		const h = await generateKeyHierarchyV2('Alice', EMAIL, PASSWORD);
		const salt = generateSalt();
		const newKek = await deriveKey('a new password', salt, h.keyParams);
		const sealed = await sealAccountKeys(newKek, h.rootSecret, h.master.privateKeyArmor, EMAIL);
		const keys = await openAccountKeys(
			newKek,
			sealed.encryptedMasterKey,
			sealed.masterKeyIV,
			EMAIL
		);
		expect(keys.root).toEqual(h.rootSecret);
		// The old password no longer opens the new blob, and the recovery blob is untouched.
		const oldKek = await deriveKey(PASSWORD, h.encryptionSalt, h.keyParams);
		await expect(
			openAccountKeys(oldKek, sealed.encryptedMasterKey, sealed.masterKeyIV, EMAIL)
		).rejects.toThrow();
		const phrase = await deriveRecoveryKeys(h.recoveryPhrase, h.recoverySalt, h.recoveryParams);
		expect(
			(
				await openAccountKeysWithPhrase(
					phrase.wrapKey,
					h.recoveryBlob,
					sealed.encryptedMasterKey,
					EMAIL
				)
			).root
		).toEqual(h.rootSecret);
	});

	it('issues a new recovery phrase for the same root', async () => {
		const h = await generateKeyHierarchyV2('Alice', EMAIL, PASSWORD);
		const salt = generateSalt();
		const { wrapKey } = await deriveRecoveryKeys('new phrase words', salt, h.recoveryParams);
		const blob = await sealRootForRecovery(wrapKey, h.rootSecret, EMAIL);
		expect(
			(await openAccountKeysWithPhrase(wrapKey, blob, h.encryptedMasterKey, EMAIL)).root
		).toEqual(h.rootSecret);
	});

	it('refuses a malformed account blob', async () => {
		const h = await generateKeyHierarchyV2('Alice', EMAIL, PASSWORD);
		const kek = await deriveKey(PASSWORD, h.encryptionSalt, h.keyParams);
		await expect(
			openAccountKeys(kek, h.encryptedMasterKey.subarray(0, 40), h.masterKeyIV, EMAIL)
		).rejects.toThrow('Malformed');
		await expect(
			openAccountKeys(
				kek,
				h.encryptedMasterKey.subarray(0, WRAPPED_ROOT_LENGTH),
				h.masterKeyIV,
				EMAIL
			)
		).rejects.toThrow('Malformed');
	});
});

describe('an account in a form that is not read', () => {
	// The earlier form had a random 12-byte IV in `key_iv` and the Master key encrypted under
	// the password. It is refused before anything is opened, with a message the apps show.
	it('refuses an account blob whose key_iv is not the marker, and opens the same blob with it', async () => {
		const h = await generateKeyHierarchyV2('Alice', EMAIL, PASSWORD);
		const kek = await deriveKey(PASSWORD, h.encryptionSalt, h.keyParams);
		const randomIV = crypto.getRandomValues(new Uint8Array(12));
		await expect(openAccountKeys(kek, h.encryptedMasterKey, randomIV, EMAIL)).rejects.toThrow(
			UNSUPPORTED_ACCOUNT_KEYS
		);
		await expect(
			openAccountKeys(kek, h.encryptedMasterKey, new Uint8Array(0), EMAIL)
		).rejects.toThrow(UNSUPPORTED_ACCOUNT_KEYS);
		await expect(
			openAccountKeys(kek, h.encryptedMasterKey, FORMAT2_IV_MARKER.subarray(0, 11), EMAIL)
		).rejects.toThrow(UNSUPPORTED_ACCOUNT_KEYS);
		// The marker is what makes the difference: the same blob and key open with it.
		expect(
			(await openAccountKeys(kek, h.encryptedMasterKey, FORMAT2_IV_MARKER.slice(), EMAIL)).root
		).toEqual(h.rootSecret);
	});

	// The server holds no root secret. It does hold the Master public key, and anyone who has
	// that can write an OpenPGP message to it. Such a blob is not a child key.
	it('refuses a child key that is an OpenPGP message to the Master key', async () => {
		const h = await generateKeyHierarchyV2('Alice', EMAIL, PASSWORD);
		const masterKey = await openpgp.readPrivateKey({ armoredKey: h.master.privateKeyArmor });
		const planted = await generateMailKeyPair('Mallory', EMAIL);
		const blob = await encryptChildKey(h.master.publicKeyArmor, planted.privateKeyArmor);
		// The Master key does open the message: the refusal is not a failed decryption.
		const opened = await openpgp.decrypt({
			message: await openpgp.readMessage({ armoredMessage: new TextDecoder().decode(blob) }),
			decryptionKeys: masterKey
		});
		expect(opened.data).toBe(planted.privateKeyArmor);
		await expect(
			openChildPrivateKey({ root: h.rootSecret }, WRAP_PURPOSE.mailKey, blob, EMAIL, EMAIL)
		).rejects.toThrow('Not a format 2');
		// The account's own Mail key, wrapped under the root, opens.
		expect(
			await openChildPrivateKey(
				{ root: h.rootSecret },
				WRAP_PURPOSE.mailKey,
				h.mail.encryptedPrivateKey,
				EMAIL,
				EMAIL
			)
		).toBe(h.mail.privateKeyArmor);
	});
});

describe('operations on an unlocked account', () => {
	async function account() {
		const h = await generateKeyHierarchyV2('Alice', EMAIL, PASSWORD);
		return {
			keys: { format: 2 as const, masterArmor: h.master.privateKeyArmor, root: h.rootSecret },
			h
		};
	}

	it('a password change reseals the account so the new password opens it', async () => {
		const { keys } = await account();
		const salt = generateSalt();
		const kek = await deriveKey('new password', salt, { time: 3, mem: 65536, parallelism: 1 });
		const sealed = await sealForPassword(keys, kek, EMAIL);
		expect(isFormat2Account(sealed.masterKeyIV)).toBe(true);
		const opened = await openAccountKeys(kek, sealed.encryptedMasterKey, sealed.masterKeyIV, EMAIL);
		expect(opened.masterArmor).toBe(keys.masterArmor);
		expect(opened.root).toEqual(keys.root);
	});

	it('a new recovery phrase opens the account, and comes with the proof the server stores a hash of', async () => {
		const { keys, h } = await account();
		const r = await newRecoveryPhrase(keys, EMAIL);
		expect(r.newPhrase.split(' ')).toHaveLength(24);
		expect(r.newBlob).toHaveLength(WRAPPED_ROOT_LENGTH);
		const phrase = await deriveRecoveryKeys(r.newPhrase, r.newSalt, r.newParams);
		expect(
			(await openAccountKeysWithPhrase(phrase.wrapKey, r.newBlob, h.encryptedMasterKey, EMAIL)).root
		).toEqual(keys.root);
		expect(r.newAuth).toHaveLength(32);
		expect(r.newAuth).toEqual(phrase.auth);
		// The phrase made at signup does not open the new blob.
		const old = await deriveRecoveryKeys(h.recoveryPhrase, h.recoverySalt, h.recoveryParams);
		await expect(
			openAccountKeysWithPhrase(old.wrapKey, r.newBlob, h.encryptedMasterKey, EMAIL)
		).rejects.toThrow();
	});

	it('a mail key for an added address is wrapped the way the account opens it', async () => {
		const alias = await generateMailKeyPair('Alice', 'alias@example.test');
		const { keys } = await account();
		const blob = await wrapNewMailKey(keys, alias.privateKeyArmor, EMAIL, 'Alias@Example.test');
		expect(isWrapV2(blob)).toBe(true);
		expect(
			await openChildPrivateKey(
				{ root: keys.root },
				WRAP_PURPOSE.mailKey,
				blob,
				EMAIL,
				'alias@example.test'
			)
		).toBe(alias.privateKeyArmor);
		// It is bound to the address: it does not open as the key of another one.
		await expect(
			openChildPrivateKey({ root: keys.root }, WRAP_PURPOSE.mailKey, blob, EMAIL, EMAIL)
		).rejects.toThrow();
	});
});

describe('recoveryParamsForUpload', () => {
	it('adds the SHA-256 of the proof and keeps the KDF parameters', async () => {
		const auth = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
		const params = await recoveryParamsForUpload({ time: 3, mem: 65536, parallelism: 1 }, auth);
		expect(params).toEqual({
			time: 3,
			mem: 65536,
			parallelism: 1,
			auth_hash: nodeCrypto.createHash('sha256').update(auth).digest('base64')
		});
	});
});

describe('accountOwnerOf', () => {
	it('reads the account from the Master key user ID, in either form it is created with', async () => {
		const gen = (userID: { name?: string; email?: string }) =>
			openpgp.generateKey({
				type: 'pqc',
				userIDs: [userID],
				format: 'object',
				config: { v6Keys: true }
			});
		const signup = await gen({ name: 'Alice', email: 'master+Alice@Example.test' });
		expect(accountOwnerOf(signup.privateKey)).toBe('alice@example.test');
		expect(accountOwnerOf(signup.publicKey)).toBe('alice@example.test');
		// The system-admin portal gives the Master key the account's own address.
		const provisioned = await gen({ name: 'Bob', email: 'Bob@Example.test' });
		expect(accountOwnerOf(provisioned.privateKey)).toBe('bob@example.test');
		const nameless = await gen({ name: 'No address' });
		expect(() => accountOwnerOf(nameless.privateKey)).toThrow('no user ID with an address');
	});
});

describe('vault payload', () => {
	it('refuses a bare armored key', () => {
		const armor =
			'-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nabc\n-----END PGP PRIVATE KEY BLOCK-----';
		expect(() => decodeVaultPayload(armor)).toThrow(UNSUPPORTED_ACCOUNT_KEYS);
		expect(() => decodeVaultPayload('  \n' + armor)).toThrow(UNSUPPORTED_ACCOUNT_KEYS);
		expect(() => decodeVaultPayload('')).toThrow(UNSUPPORTED_ACCOUNT_KEYS);
	});

	it('carries the Master key and the root secret', () => {
		const root = Uint8Array.from({ length: 32 }, (_, i) => i);
		const payload = encodeVaultPayload({ format: 2, masterArmor: 'ARMOR', root });
		expect(payload.startsWith('{')).toBe(true);
		expect(decodeVaultPayload(payload)).toEqual({ format: 2, masterArmor: 'ARMOR', root });
	});

	it('refuses an unknown or malformed payload', () => {
		expect(() => decodeVaultPayload('{"v":3,"root":"AA==","master":"x"}')).toThrow(
			'Unknown vault payload'
		);
		expect(() => decodeVaultPayload('{"v":2,"root":"AA==","master":"x"}')).toThrow(
			'Malformed root secret'
		);
		expect(() => decodeVaultPayload('{"v":2,"master":"x"}')).toThrow('Unknown vault payload');
	});

	it('recognises the format 2 marker exactly', () => {
		expect(isFormat2Account(FORMAT2_IV_MARKER)).toBe(true);
		expect(isFormat2Account(new Uint8Array(12))).toBe(false);
		expect(isFormat2Account(FORMAT2_IV_MARKER.subarray(0, 11))).toBe(false);
		expect(isFormat2Account(null)).toBe(false);
	});
});

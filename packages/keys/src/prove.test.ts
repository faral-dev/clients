import { describe, expect, it, vi } from 'vitest';
import * as nodeCrypto from 'node:crypto';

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
	generateKeyHierarchyV2,
	newRecoveryPhrase,
	sealForPassword,
	type AccountKeys
} from './account.js';
import { defaultKeyParams, deriveKey, generateSalt } from './passphrase.js';
import { KeyWriteError, provePasswordSeal, proveRecoveryBlob } from './prove.js';
import { generateRootSecret, unwrapWithRoot, wrapWithRoot, WRAP_PURPOSE } from './wrap.js';

// Proof before commit. Each check does what the next reader will do, from the values that are
// about to be uploaded, and compares the result with the keys in hand. What fails here would
// otherwise fail at the next sign-in, when the earlier wrap is gone.

const EMAIL = 'anna@acme.test';
const MASTER =
	'-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nmaster\n-----END PGP PRIVATE KEY BLOCK-----';

async function sealed(password: string, keys: AccountKeys) {
	const encryptionSalt = generateSalt();
	const keyParams = defaultKeyParams();
	const seal = await sealForPassword(
		keys,
		await deriveKey(password, encryptionSalt, keyParams),
		EMAIL
	);
	return {
		encryptionSalt,
		keyParams,
		encryptedMasterKey: seal.encryptedMasterKey,
		keyIV: seal.masterKeyIV,
		email: EMAIL,
		keys
	};
}

describe('a new password', () => {
	it('is accepted when the uploaded values open the account', async () => {
		const keys: AccountKeys = { format: 2, masterArmor: MASTER, root: generateRootSecret() };
		const upload = await sealed('new password', keys);
		await expect(
			provePasswordSeal({ ...upload, password: 'new password' })
		).resolves.toBeUndefined();
		// The root in hand is not wiped by the check.
		expect(keys.root.some((b) => b !== 0)).toBe(true);
	});

	it('is refused when the blob was sealed under another password, salt or parameters', async () => {
		const keys: AccountKeys = { format: 2, masterArmor: MASTER, root: generateRootSecret() };
		const upload = await sealed('new password', keys);
		// The form sent one field to the key derivation and another to the server.
		await expect(
			provePasswordSeal({ ...upload, password: 'confirm field' })
		).rejects.toBeInstanceOf(KeyWriteError);
		await expect(
			provePasswordSeal({ ...upload, password: 'new password', encryptionSalt: generateSalt() })
		).rejects.toBeInstanceOf(KeyWriteError);
		await expect(
			provePasswordSeal({
				...upload,
				password: 'new password',
				keyParams: { ...upload.keyParams, time: upload.keyParams.time + 1 }
			})
		).rejects.toBeInstanceOf(KeyWriteError);
	});

	it('is refused when the blob opens to other keys than the ones in hand, or for another account', async () => {
		const keys: AccountKeys = { format: 2, masterArmor: MASTER, root: generateRootSecret() };
		const upload = await sealed('new password', keys);
		await expect(
			provePasswordSeal({
				...upload,
				password: 'new password',
				keys: { ...keys, root: generateRootSecret() }
			})
		).rejects.toBeInstanceOf(KeyWriteError);
		await expect(
			provePasswordSeal({
				...upload,
				password: 'new password',
				keys: { ...keys, masterArmor: MASTER.replace('master', 'other') }
			})
		).rejects.toBeInstanceOf(KeyWriteError);
		await expect(
			provePasswordSeal({ ...upload, password: 'new password', email: 'bob@acme.test' })
		).rejects.toBeInstanceOf(KeyWriteError);
		const damaged = upload.encryptedMasterKey.slice();
		damaged[damaged.length - 1] ^= 1;
		await expect(
			provePasswordSeal({ ...upload, password: 'new password', encryptedMasterKey: damaged })
		).rejects.toThrow('nothing was changed');
	});
});

describe('a new recovery phrase', () => {
	it('is accepted when the phrase opens the uploaded blob to this account’s root, and refused otherwise', async () => {
		const root = generateRootSecret();
		const made = await newRecoveryPhrase({ format: 2, masterArmor: MASTER, root }, EMAIL);
		const upload = {
			phrase: made.newPhrase,
			salt: made.newSalt,
			params: made.newParams,
			recoveryBlob: made.newBlob,
			email: EMAIL,
			root
		};

		await expect(proveRecoveryBlob(upload)).resolves.toBeUndefined();
		expect(root.some((b) => b !== 0)).toBe(true);

		const other = await newRecoveryPhrase({ format: 2, masterArmor: MASTER, root }, EMAIL);
		await expect(proveRecoveryBlob({ ...upload, phrase: other.newPhrase })).rejects.toBeInstanceOf(
			KeyWriteError
		);
		await expect(proveRecoveryBlob({ ...upload, salt: generateSalt() })).rejects.toBeInstanceOf(
			KeyWriteError
		);
		await expect(
			proveRecoveryBlob({ ...upload, root: generateRootSecret() })
		).rejects.toBeInstanceOf(KeyWriteError);
		await expect(proveRecoveryBlob({ ...upload, email: 'bob@acme.test' })).rejects.toThrow(
			'nothing was changed'
		);
	});
});

describe('a new account', () => {
	it('is made only with a password blob and a recovery blob that open', async () => {
		const account = await generateKeyHierarchyV2('Anna', EMAIL, 'first password');
		await expect(
			provePasswordSeal({
				password: 'first password',
				encryptionSalt: account.encryptionSalt,
				keyParams: account.keyParams,
				encryptedMasterKey: account.encryptedMasterKey,
				keyIV: account.masterKeyIV,
				email: EMAIL,
				keys: { format: 2, masterArmor: account.master.privateKeyArmor, root: account.rootSecret }
			})
		).resolves.toBeUndefined();
		await expect(
			proveRecoveryBlob({
				phrase: account.recoveryPhrase,
				salt: account.recoverySalt,
				params: account.recoveryParams,
				recoveryBlob: account.recoveryBlob,
				email: EMAIL,
				root: account.rootSecret
			})
		).resolves.toBeUndefined();
	}, 60000);
});

describe('the wrap primitive', () => {
	it('returns only a blob that opens again to what went in', async () => {
		const root = generateRootSecret();
		const ctx = { purpose: WRAP_PURPOSE.contentKey, owner: EMAIL, ref: '' };
		const plaintext = new Uint8Array([0, 255, 1, 2, 3]);
		const blob = await wrapWithRoot(root, plaintext, ctx);
		expect([...(await unwrapWithRoot(root, blob, ctx))]).toEqual([...plaintext]);
		// The check did not wipe what the caller passed in.
		expect([...plaintext]).toEqual([0, 255, 1, 2, 3]);
	});
});

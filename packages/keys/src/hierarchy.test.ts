import { describe, expect, it, vi } from 'vitest';
import * as nodeCrypto from 'node:crypto';
import * as openpgp from 'openpgp';

// argon2-browser loads its WASM over fetch, which Node cannot do. Node has Argon2 natively, so
// the browser module is swapped for a real Argon2 over node:crypto: the derivations below are
// genuine Argon2id, and the recorded calls show which variant and parameters the code asks for.
const argon = vi.hoisted(() => ({ calls: [] as Array<Record<string, unknown>> }));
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
		}) => {
			argon.calls.push(o);
			const variant = (['argon2d', 'argon2i', 'argon2id'] as const)[o.type];
			const hash = (nodeCrypto as any).argon2Sync(variant, {
				message: o.pass,
				nonce: o.salt,
				parallelism: o.parallelism,
				tagLength: o.hashLen,
				memory: o.mem,
				passes: o.time
			});
			return { hash: new Uint8Array(hash) };
		}
	}
}));
const hasNativeArgon2 = typeof (nodeCrypto as any).argon2Sync === 'function';
// These tests derive keys with Node's own Argon2. A Node without it must fail here, by name:
// a skipped suite would report success with no test of account keys or recovery run.
if (!hasNativeArgon2)
	throw new Error('These tests need a Node.js that has crypto.argon2Sync (see .nvmrc).');
import {
	deriveRecoveryKeys,
	generateKeyHierarchyV2,
	openAccountKeys,
	openAccountKeysWithPhrase,
	openChildPrivateKey
} from './account.js';
import { encryptChildKey, generatePostQuantumKeyPair } from './keygen.js';
import {
	argon2Hash,
	decryptAESGCM,
	defaultKeyParams,
	deriveKey,
	encryptAESGCM,
	generateSalt,
	type KeyParams
} from './passphrase.js';
import { generateRootSecret, WRAP_PURPOSE } from './wrap.js';

// The account's key hierarchy as it is created at signup and opened at sign-in and recovery.
// What matters: the password opens the account root, the recovery phrase opens it too, nothing
// else does, and the Master, Mail and Content private keys can only be unwrapped with the root.

const fast: KeyParams = { time: 1, mem: 1024, parallelism: 1 };

describe.runIf(hasNativeArgon2)('passphrase derivation', () => {
	it('is deterministic for the same input and changes with password or salt', async () => {
		const salt = new Uint8Array(16).fill(7);
		const a = await argon2Hash('correct horse', salt, fast);
		expect(a).toHaveLength(32);
		expect(await argon2Hash('correct horse', salt, fast)).toEqual(a);
		expect(await argon2Hash('correct horsf', salt, fast)).not.toEqual(a);
		expect(await argon2Hash('correct horse', new Uint8Array(16).fill(8), fast)).not.toEqual(a);
		expect(await argon2Hash('correct horse', salt, { ...fast, time: 2 })).not.toEqual(a);
		expect(argon.calls.at(-1)).toMatchObject({ type: 2, hashLen: 32, time: 2, mem: 1024 }); // Argon2id, 256-bit
	});

	it('yields a non-extractable AES key that seals and refuses tampering', async () => {
		const key = await deriveKey('pw', generateSalt(), fast);
		expect(key.extractable).toBe(false);
		const { ciphertext, iv } = await encryptAESGCM(key, new TextEncoder().encode('master armor'));
		expect(new TextDecoder().decode(await decryptAESGCM(key, ciphertext, iv))).toBe('master armor');

		const tampered = ciphertext.slice();
		tampered[0] ^= 1;
		await expect(decryptAESGCM(key, tampered, iv)).rejects.toThrow();
		const other = await deriveKey('other', generateSalt(), fast);
		await expect(decryptAESGCM(other, ciphertext, iv)).rejects.toThrow();
	});

	it('uses Argon2id defaults sized for interactive sign-in', () => {
		expect(defaultKeyParams()).toEqual({ time: 3, mem: 65536, parallelism: 1 });
		expect(generateSalt()).toHaveLength(16);
		expect(generateSalt()).not.toEqual(generateSalt());
	});
});

describe.runIf(hasNativeArgon2)('generateKeyHierarchyV2', () => {
	it('creates Master, Mail and Content keys that open the way sign-in and recovery expect', async () => {
		const email = 'zq1-alba@faralmail.com';
		const h = await generateKeyHierarchyV2('Alice', email, 'correct horse');

		// Identities: only the Mail key carries the bare address, so only it is discoverable.
		const uid = async (armor: string) =>
			(await (await openpgp.readKey({ armoredKey: armor })).getPrimaryUser()).user.userID?.email;
		expect(await uid(h.master.publicKeyArmor)).toBe('master+zq1-alba@faralmail.com');
		expect(await uid(h.mail.publicKeyArmor)).toBe('zq1-alba@faralmail.com');
		expect(await uid(h.content.publicKeyArmor)).toBe('content+zq1-alba@faralmail.com');
		expect(new Set([h.master.fingerprint, h.mail.fingerprint, h.content.fingerprint]).size).toBe(3);

		// The password opens the root and, with it, the Master key; a wrong one does not.
		const opened = await openAccountKeys(
			await deriveKey('correct horse', h.encryptionSalt, h.keyParams),
			h.encryptedMasterKey,
			h.masterKeyIV,
			email
		);
		expect(opened.masterArmor).toBe(h.master.privateKeyArmor);
		expect(opened.root).toEqual(h.rootSecret);
		await expect(
			openAccountKeys(
				await deriveKey('wrong horse', h.encryptionSalt, h.keyParams),
				h.encryptedMasterKey,
				h.masterKeyIV,
				email
			)
		).rejects.toThrow();

		// So does the recovery phrase, shown once and never uploaded.
		expect(h.recoveryPhrase.split(' ')).toHaveLength(24);
		const phrase = await deriveRecoveryKeys(h.recoveryPhrase, h.recoverySalt, h.recoveryParams);
		expect(
			(await openAccountKeysWithPhrase(phrase.wrapKey, h.recoveryBlob, h.encryptedMasterKey, email))
				.masterArmor
		).toBe(h.master.privateKeyArmor);

		// The child keys are wrapped under the root and nothing else.
		expect(
			await openChildPrivateKey(
				{ root: opened.root },
				WRAP_PURPOSE.mailKey,
				h.mail.encryptedPrivateKey,
				email,
				email
			)
		).toBe(h.mail.privateKeyArmor);
		expect(
			await openChildPrivateKey(
				{ root: opened.root },
				WRAP_PURPOSE.contentKey,
				h.content.encryptedPrivateKey,
				email
			)
		).toBe(h.content.privateKeyArmor);
		const stranger = generateRootSecret();
		await expect(
			openChildPrivateKey(
				{ root: stranger },
				WRAP_PURPOSE.mailKey,
				h.mail.encryptedPrivateKey,
				email,
				email
			)
		).rejects.toThrow();
		await expect(
			openChildPrivateKey(
				{ root: stranger },
				WRAP_PURPOSE.contentKey,
				h.content.encryptedPrivateKey,
				email
			)
		).rejects.toThrow();
		// A wrap is for one purpose: the Mail key blob does not open as the Content key.
		await expect(
			openChildPrivateKey(
				{ root: opened.root },
				WRAP_PURPOSE.contentKey,
				h.mail.encryptedPrivateKey,
				email
			)
		).rejects.toThrow();
	}, 60_000);
});

describe('encryptChildKey', () => {
	it('encrypts an armored private key to a given public key, and only its private key opens it', async () => {
		const master = await generatePostQuantumKeyPair('M', 'master+a@faral.io');
		const wrapped = await encryptChildKey(master.publicKeyArmor, 'CHILD');
		const text = new TextDecoder().decode(wrapped);
		expect(text).toContain('BEGIN PGP MESSAGE');
		const { data } = await openpgp.decrypt({
			message: await openpgp.readMessage({ armoredMessage: text }),
			decryptionKeys: await openpgp.readPrivateKey({ armoredKey: master.privateKeyArmor })
		});
		expect(data).toBe('CHILD');
		const stranger = await generatePostQuantumKeyPair('S', 'master+s@faral.io');
		await expect(
			openpgp.decrypt({
				message: await openpgp.readMessage({ armoredMessage: text }),
				decryptionKeys: await openpgp.readPrivateKey({ armoredKey: stranger.privateKeyArmor })
			})
		).rejects.toThrow();
	});
});

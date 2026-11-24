import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrivateKey } from 'openpgp';

/**
 * Password unlock, the login hand-off, and the child keys the admin vault opens on demand.
 *
 * The blobs here are the ones signup writes: the account root wrapped under a key derived from
 * the password, and the Master, Mail and Content keys wrapped under the root. The blob is
 * bound to the account, so the signed-in email is part of opening it. Only Argon2id is
 * replaced, by a SHA-256 stand-in: its WASM build does not run under Node, and what this file
 * pins is what the vault does with the derived key — that it uses the salt and parameters the
 * server sent, opens the right blob, refuses keys of another kind than an account has, and
 * fails in words an administrator can act on.
 */

const h = vi.hoisted(() => ({ get: vi.fn(), deriveKey: vi.fn(), handoff: vi.fn() }));
vi.mock('@faral/keys/handoff', () => ({ requestVaultHandoff: h.handoff }));
vi.mock('$lib/api.js', () => ({ api: { get: h.get } }));
vi.mock('@faral/keys/passphrase', async (importOriginal) => ({
	...(await importOriginal<typeof import('@faral/keys/passphrase')>()),
	deriveKey: h.deriveKey
}));

import {
	encodeVaultPayload,
	decodeVaultPayload,
	sealAccountKeys,
	UNSUPPORTED_ACCOUNT_KEYS,
	wrapOwnPrivateKey
} from '@faral/keys/account';
import { encryptChildKey } from '@faral/keys/keygen';
import { generateMailKeyPair, generatePostQuantumKeyPair } from '@faral/keys/post-quantum';
import { generateRootSecret, WRAP_PURPOSE, wrapWithRoot } from '@faral/keys/wrap';
import { vault } from './vault.svelte.js';

const PARAMS = { time: 3, mem: 65536, parallelism: 1 };
const EMAIL = 'admin@acme.test';
const PASSWORD = 'correct horse';

/** Stand-in KDF: deterministic in (password, salt), so a wrong password gives a wrong key. */
async function standInKdf(password: string, salt: Uint8Array): Promise<CryptoKey> {
	const material = new Uint8Array([...new TextEncoder().encode(password), ...salt]);
	const hash = await crypto.subtle.digest('SHA-256', material);
	return crypto.subtle.importKey('raw', hash, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

function toBase64(bytes: Uint8Array): string {
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s);
}

type Pair = { publicKey: string; privateKey: string; key: PrivateKey };

async function parsed(k: { publicKeyArmor: string; privateKeyArmor: string }): Promise<Pair> {
	const { readPrivateKey } = await import('openpgp');
	return {
		publicKey: k.publicKeyArmor,
		privateKey: k.privateKeyArmor,
		key: await readPrivateKey({ armoredKey: k.privateKeyArmor })
	};
}

/** A key of the kind Master and Content keys were before: version 4, Curve25519. */
async function oldKindPair(email: string): Promise<Pair> {
	const { generateKey, readPrivateKey } = await import('openpgp');
	const k = await generateKey({
		type: 'ecc',
		curve: 'curve25519Legacy',
		userIDs: [{ email }],
		format: 'armored'
	});
	return { ...k, key: await readPrivateKey({ armoredKey: k.privateKey }) };
}

// The keys of one account, of the kinds an account has: a Master key and a Content key that
// are version 6 post-quantum keys, and Mail keys with a classical and an ML-KEM subkey.
let master: Pair, content: Pair, mail: Pair, alias: Pair, oldKind: Pair;

beforeAll(async () => {
	[master, content, mail, alias, oldKind] = await Promise.all([
		generatePostQuantumKeyPair('Admin', `master+${EMAIL}`).then(parsed),
		generatePostQuantumKeyPair('Admin', `content+${EMAIL}`).then(parsed),
		generateMailKeyPair('Admin', EMAIL).then(parsed),
		generateMailKeyPair('Alias', 'alias@acme.test').then(parsed),
		oldKindPair(`master+${EMAIL}`)
	]);
});

/** The account as signup leaves it in KMS. `keys` replaces the Master or the Content key. */
async function account(password = PASSWORD, keys: { master?: Pair; content?: Pair } = {}) {
	const root = generateRootSecret();
	const salt = crypto.getRandomValues(new Uint8Array(16));
	const m = keys.master ?? master;
	const sealed = await sealAccountKeys(await standInKdf(password, salt), root, m.privateKey, EMAIL);
	const routes: Record<string, unknown> = {
		'/kms/keys/master': {
			encrypted_private_key: toBase64(sealed.encryptedMasterKey),
			key_iv: toBase64(sealed.masterKeyIV),
			encryption_salt: toBase64(salt),
			key_params: PARAMS
		},
		'/kms/keys/content-wrapping': {
			encrypted_private_key: toBase64(
				await wrapOwnPrivateKey(
					root,
					WRAP_PURPOSE.contentKey,
					(keys.content ?? content).privateKey,
					EMAIL
				)
			)
		},
		'/kms/keys/mail': [
			{
				email_address: 'Admin@Acme.test',
				encrypted_private_key: toBase64(
					await wrapOwnPrivateKey(root, WRAP_PURPOSE.mailKey, mail.privateKey, EMAIL, EMAIL)
				)
			},
			{
				email_address: 'alias@acme.test',
				encrypted_private_key: toBase64(
					await wrapOwnPrivateKey(
						root,
						WRAP_PURPOSE.mailKey,
						alias.privateKey,
						EMAIL,
						'alias@acme.test'
					)
				)
			}
		]
	};
	h.get.mockImplementation(async (path: string) => {
		if (!(path in routes)) throw new Error(`unexpected ${path}`);
		return routes[path];
	});
	h.handoff.mockResolvedValue(encodeVaultPayload({ format: 2, masterArmor: m.privateKey, root }));
	return { salt, routes, root };
}

beforeEach(() => {
	vault.lock();
	h.get.mockReset();
	h.handoff.mockReset();
	h.deriveKey.mockReset();
	h.deriveKey.mockImplementation((password: string, salt: Uint8Array) =>
		standInKdf(password, salt)
	);
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('vault.unlock', () => {
	it('opens the Master key with the right password, using the salt and parameters KMS sent', async () => {
		const acct = await account();

		await vault.unlock(PASSWORD, EMAIL);

		expect(vault.unlocked).toBe(true);
		expect(vault.unlocking).toBe(false);
		expect(vault.privateKey?.getFingerprint()).toBe(master.key.getFingerprint());
		expect(h.get).toHaveBeenCalledWith('/kms/keys/master');
		const [, salt, params] = h.deriveKey.mock.calls[0];
		expect(Array.from(salt as Uint8Array)).toEqual(Array.from(acct.salt));
		expect(params).toEqual(PARAMS);
		expect((await vault.ensureContentKey()).getFingerprint()).toBe(content.key.getFingerprint());
		expect((await vault.ensureMailKey()).getFingerprint()).toBe(mail.key.getFingerprint());
	});

	it('never derives with weaker parameters than the defaults, whatever KMS sends', async () => {
		const acct = await account();
		(acct.routes['/kms/keys/master'] as { key_params: unknown }).key_params = {
			time: 1,
			mem: 8,
			parallelism: 1
		};

		await vault.unlock(PASSWORD, EMAIL);

		expect(h.deriveKey.mock.calls[0][2]).toEqual(PARAMS);
	});

	it('says the password was wrong, and stays locked, when it does not decrypt', async () => {
		await account();

		await expect(vault.unlock('battery staple', EMAIL)).rejects.toThrow(
			'That password did not unlock your keys.'
		);
		expect(vault.unlocked).toBe(false);
		expect(vault.unlocking).toBe(false);
	});

	it('does not open a blob that belongs to another account', async () => {
		await account();
		await expect(vault.unlock(PASSWORD, 'someone-else@acme.test')).rejects.toThrow(
			'That password did not unlock your keys.'
		);
		expect(vault.unlocked).toBe(false);
	});

	it('asks for a password before calling KMS', async () => {
		await expect(vault.unlock('')).rejects.toThrow('Enter your password.');
		expect(h.get).not.toHaveBeenCalled();
	});

	it('sends an account without KDF parameters to the mail app instead of guessing them', async () => {
		h.get.mockResolvedValue({ encrypted_private_key: 'AAAA', key_iv: 'AAAA' });

		await expect(vault.unlock('pw')).rejects.toThrow('cannot be unlocked here');
		expect(h.deriveKey).not.toHaveBeenCalled();
		expect(vault.unlocked).toBe(false);
	});

	it('passes a KMS failure through rather than blaming the password', async () => {
		h.get.mockRejectedValue(new Error('key service unavailable'));

		await expect(vault.unlock('pw')).rejects.toThrow('key service unavailable');
		expect(vault.unlocking).toBe(false);
	});

	// The form accounts had before the root secret: the Master key encrypted under the
	// password, with a random IV where the marker is now.
	it('refuses a key blob without the marker of an account, in words', async () => {
		const acct = await account();
		(acct.routes['/kms/keys/master'] as { key_iv: string }).key_iv = toBase64(
			crypto.getRandomValues(new Uint8Array(12))
		);

		await expect(vault.unlock(PASSWORD, EMAIL)).rejects.toThrow(UNSUPPORTED_ACCOUNT_KEYS);
		expect(vault.unlocked).toBe(false);
	});

	// A Master key is a version 6 key that signs with ML-DSA-65 with Ed25519.
	it('refuses a Master key of an older kind, and stays locked', async () => {
		await account(PASSWORD, { master: oldKind });

		await expect(vault.unlock(PASSWORD, EMAIL)).rejects.toThrow(UNSUPPORTED_ACCOUNT_KEYS);
		expect(vault.unlocked).toBe(false);
		expect(vault.privateKey).toBeNull();
		await expect(vault.recoveryPayload()).rejects.toThrow('Unlock your keys first');
	});
});

// The usual way in: the login origin hands over the Master key and the root together.
describe('vault.unlockFromLogin', () => {
	it('takes the Master key and the root secret, and opens the child keys with the root', async () => {
		await account();

		expect(await vault.unlockFromLogin('session')).toBe(true);
		expect(h.handoff).toHaveBeenCalledWith('session');
		expect(vault.privateKey!.getFingerprint()).toBe(master.key.getFingerprint());
		expect((await vault.ensureContentKey()).getFingerprint()).toBe(content.key.getFingerprint());
		expect((await vault.ensureMailKey()).getFingerprint()).toBe(mail.key.getFingerprint());
	});

	it('stays locked when the hand-off payload is not one it knows', async () => {
		await account();
		h.handoff.mockResolvedValue('{"v":9,"root":"AA==","master":"x"}');
		expect(await vault.unlockFromLogin('session')).toBe(false);
		expect(vault.unlocked).toBe(false);

		h.handoff.mockResolvedValue(null);
		expect(await vault.unlockFromLogin('session')).toBe(false);
	});

	// What the login page handed over before accounts had a root secret: the Master key alone.
	it('stays locked when the Master key comes without a root secret', async () => {
		await account();
		h.handoff.mockResolvedValue(master.privateKey);
		expect(await vault.unlockFromLogin('session')).toBe(false);
		expect(vault.unlocked).toBe(false);
		expect(vault.privateKey).toBeNull();
	});

	it('stays locked when the Master key is of an older kind', async () => {
		await account(PASSWORD, { master: oldKind });
		expect(await vault.unlockFromLogin('session')).toBe(false);
		expect(vault.unlocked).toBe(false);
		expect(vault.privateKey).toBeNull();
		expect(console.error).toHaveBeenCalledWith(
			expect.stringContaining('not accepted'),
			expect.objectContaining({ message: UNSUPPORTED_ACCOUNT_KEYS })
		);
	});

	it('discards keys that arrive after the vault was locked', async () => {
		const acct = await account();
		const payload = encodeVaultPayload({
			format: 2,
			masterArmor: master.privateKey,
			root: acct.root
		});
		h.handoff.mockImplementation(async () => {
			vault.lock();
			return payload;
		});
		expect(await vault.unlockFromLogin('session')).toBe(false);
		expect(vault.unlocked).toBe(false);
	});
});

describe('vault child keys', () => {
	it('refuses to open a child key while locked', async () => {
		await expect(vault.ensureContentKey()).rejects.toThrow('Unlock your keys first.');
		await expect(vault.ensureMailKey()).rejects.toThrow('Unlock your keys first.');
		expect(h.get).not.toHaveBeenCalled();
	});

	it('opens the Content key with the root and keeps it until lock', async () => {
		await account();
		await vault.unlockFromLogin('session');

		const first = await vault.ensureContentKey();
		const second = await vault.ensureContentKey();

		expect(first.getFingerprint()).toBe(content.key.getFingerprint());
		expect(second).toBe(first);
		expect(h.get.mock.calls.filter(([p]) => p === '/kms/keys/content-wrapping')).toHaveLength(1);

		// Sign-out forgets it: nothing opens until the next unlock.
		vault.lock();
		expect(vault.unlocked).toBe(false);
		expect(vault.privateKey).toBeNull();
		await expect(vault.ensureContentKey()).rejects.toThrow('Unlock your keys first.');
	});

	// A Content key is a version 6 key whose only encryption subkey is ML-KEM. A key of another
	// kind in its place is refused with an error that says so, and is not kept.
	it('refuses a Content key of an older kind, and a Mail key in its place', async () => {
		const acct = await account(PASSWORD, { content: oldKind });
		await vault.unlockFromLogin('session');
		await expect(vault.ensureContentKey()).rejects.toThrow(UNSUPPORTED_ACCOUNT_KEYS);

		acct.routes['/kms/keys/content-wrapping'] = {
			encrypted_private_key: toBase64(
				await wrapOwnPrivateKey(acct.root, WRAP_PURPOSE.contentKey, mail.privateKey, EMAIL)
			)
		};
		await expect(vault.ensureContentKey()).rejects.toThrow(UNSUPPORTED_ACCOUNT_KEYS);

		// Nothing was kept: with the right key stored, it opens.
		acct.routes['/kms/keys/content-wrapping'] = {
			encrypted_private_key: toBase64(
				await wrapOwnPrivateKey(acct.root, WRAP_PURPOSE.contentKey, content.privateKey, EMAIL)
			)
		};
		expect((await vault.ensureContentKey()).getFingerprint()).toBe(content.key.getFingerprint());
	});

	// The server only needs a public key to encrypt a private key of its own to the Master
	// key. It holds no root, and the vault takes nothing else.
	it('refuses a child key the server wrapped to the Master public key', async () => {
		const acct = await account();
		const planted = await generatePostQuantumKeyPair('Planted', `content+${EMAIL}`);
		(
			acct.routes['/kms/keys/content-wrapping'] as { encrypted_private_key: string }
		).encrypted_private_key = toBase64(
			await encryptChildKey(master.publicKey, planted.privateKeyArmor)
		);
		await vault.unlockFromLogin('session');
		await expect(vault.ensureContentKey()).rejects.toThrow('Not a format 2');
	});

	it('opens the primary Mail key, the first one KMS lists', async () => {
		await account();
		await vault.unlockFromLogin('session');

		const key = await vault.ensureMailKey();

		expect(key.getFingerprint()).toBe(mail.key.getFingerprint());
		// A Mail key keeps its classical subkey next to the ML-KEM one.
		expect(key.subkeys).toHaveLength(2);
	});

	it('says so when the account has no Mail key', async () => {
		const acct = await account();
		acct.routes['/kms/keys/mail'] = [];
		await vault.unlockFromLogin('session');

		await expect(vault.ensureMailKey()).rejects.toThrow('This account has no mail key.');
	});
});

describe('what the vault does with the root secret', () => {
	it('escrows the root with the Master key for recovery, and nothing while locked', async () => {
		const acct = await account();
		await vault.unlockFromLogin('session');

		const escrow = decodeVaultPayload(await vault.recoveryPayload());
		expect(escrow.format).toBe(2);
		expect(escrow.root).toEqual(acct.root);
		expect(escrow.masterArmor).toBe(master.key.armor());

		vault.lock();
		await expect(vault.recoveryPayload()).rejects.toThrow('Unlock your keys first');
	});

	it('wraps the trust store under the root, bound to this account', async () => {
		await account();
		expect(await vault.sealTrustStore(new Uint8Array([1]))).toBeNull();
		await expect(vault.openTrustStore(new Uint8Array([2]))).rejects.toThrow(
			'Unlock your keys first'
		);

		await vault.unlockFromLogin('session');
		const sealed = await vault.sealTrustStore(new TextEncoder().encode('pins'));
		expect(sealed![0]).toBe(2);
		expect(new TextDecoder().decode(await vault.openTrustStore(sealed!))).toBe('pins');
		const foreign = await wrapWithRoot(generateRootSecret(), new TextEncoder().encode('x'), {
			purpose: WRAP_PURPOSE.trustStore,
			owner: EMAIL
		});
		await expect(vault.openTrustStore(foreign)).rejects.toThrow();

		vault.lock();
		expect(await vault.sealTrustStore(new Uint8Array([1]))).toBeNull();
	});
});

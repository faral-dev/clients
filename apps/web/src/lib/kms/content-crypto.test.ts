import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMessage, encrypt } from 'openpgp';

// getOrCreateContentKey with the real wrap under the account root. KMS is a map with the
// insert-only create it has, the keyring a map of unwrapped keys. Only someone who holds the
// root can make a wrap: a key the server stores under a reference is refused.
const h = vi.hoisted(() => {
	class APIError extends Error {
		constructor(
			public status: number,
			message: string
		) {
			super(message);
		}
	}
	return {
		APIError,
		vault: {
			ensureContentKey: async () => true,
			contentPublicKey: null as unknown,
			contentPrivateKey: null as unknown
		},
		// Runs inside a create, before the insert: another device getting there first.
		beforeCreate: null as (() => Promise<void>) | null,
		kms: new Map<string, string>(),
		cache: new Map<string, CryptoKey>()
	};
});

vi.mock('$lib/api/client.js', () => ({ APIError: h.APIError }));
vi.mock('$lib/vault/vault.svelte.js', () => ({ vault: h.vault }));
vi.mock('./keyring.js', () => ({
	keyring: {
		loadContentKey: async (ref: string) => h.cache.get(ref) ?? null,
		storeContentKey: async (ref: string, raw: ArrayBuffer) => {
			const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [
				'encrypt',
				'decrypt'
			]);
			h.cache.set(ref, key);
			return key;
		}
	}
}));
vi.mock('./client.js', () => ({
	fetchContentKey: async (ref: string) => {
		const wrapped = h.kms.get(ref);
		if (!wrapped) throw new h.APIError(404, 'key not found');
		return { encrypted_content_key: wrapped };
	},
	createContentKey: async (ref: string, wrapped: Uint8Array) => {
		if (h.beforeCreate) await h.beforeCreate();
		if (h.kms.has(ref)) throw new h.APIError(409, 'content key already exists');
		h.kms.set(ref, Buffer.from(wrapped).toString('base64'));
	},
	deleteContentKey: async () => undefined
}));

import { getOrCreateContentKey } from './content-crypto.js';
import { testAccount, wrapItemKey, type TestAccount } from '$lib/testing/account.js';

let alice: TestAccount;
let mallory: TestAccount;

/** What a server can make without the root: a key encrypted to the account's Content public key. */
async function plant(ref: string, signer?: TestAccount) {
	const message = await createMessage({ binary: crypto.getRandomValues(new Uint8Array(32)) });
	const wrapped = (await encrypt({
		message,
		encryptionKeys: alice.content.pub,
		...(signer ? { signingKeys: signer.content.priv } : {}),
		format: 'binary'
	})) as Uint8Array;
	h.kms.set(ref, Buffer.from(wrapped).toString('base64'));
}

beforeAll(async () => {
	alice = await testAccount('alice@example.test');
	mallory = await testAccount('mallory@example.test');
});

function signIn(account: TestAccount | null) {
	Object.assign(h.vault, {
		contentPublicKey: account?.content.pub ?? null,
		contentPrivateKey: account?.content.priv ?? null,
		rootSecret: account?.root ?? null,
		privateKey: account?.master.priv ?? null
	});
}

beforeEach(() => {
	h.kms.clear();
	h.cache.clear();
	h.beforeCreate = null;
	signIn(alice);
});

describe('content keys', () => {
	it('are stored as a wrap under the root, not as an OpenPGP message', async () => {
		const key = await getOrCreateContentKey('search:alice@example.test', 'search');
		expect(key.type).toBe('secret');
		const stored = Buffer.from(h.kms.get('search:alice@example.test')!, 'base64');
		expect(stored[0]).toBe(2);
		expect(stored).toHaveLength(1 + 12 + 32 + 16);
	});

	it('give the same key back on another device', async () => {
		const first = await getOrCreateContentKey('rules:alice@example.test', 'rules');
		h.cache.clear();
		const second = await getOrCreateContentKey('rules:alice@example.test', 'rules');
		const iv = new Uint8Array(12);
		const ct = await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv },
			first,
			new TextEncoder().encode('same key')
		);
		expect(
			new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, second, ct))
		).toBe('same key');
	});

	// Another device created the key first: KMS answers 409 and keeps the stored key.
	it('use the stored key, never the losing one, when another device was first', async () => {
		const winner = crypto.getRandomValues(new Uint8Array(32));
		const ref = 'drive-tree:u1';
		// The other device's insert lands between this device's 404 and its create.
		h.beforeCreate = async () => {
			h.beforeCreate = null;
			h.kms.set(ref, Buffer.from(await wrapItemKey(alice, ref, winner)).toString('base64'));
		};
		const key = await getOrCreateContentKey(ref, 'drive_tree');
		const iv = new Uint8Array(12);
		const expected = await crypto.subtle.importKey('raw', winner, 'AES-GCM', false, [
			'encrypt',
			'decrypt'
		]);
		const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, expected, new Uint8Array([7]));
		expect(new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct))).toEqual(
			new Uint8Array([7])
		);
	});

	// The server holds the Content public key and could encrypt a key of its own to it. It
	// holds no root secret.
	it('refuse a key the server planted, signed or not', async () => {
		await plant('search:alice@example.test');
		await expect(getOrCreateContentKey('search:alice@example.test', 'search')).rejects.toThrow(
			'Not a format 2'
		);
		await plant('search:alice@example.test', mallory);
		await expect(getOrCreateContentKey('search:alice@example.test', 'search')).rejects.toThrow(
			'Not a format 2'
		);
		expect(h.cache.size).toBe(0);
	});

	it('refuse a wrap moved from another reference', async () => {
		await getOrCreateContentKey('contacts:alice@example.test', 'contacts');
		h.kms.set('search:alice@example.test', h.kms.get('contacts:alice@example.test')!);
		h.cache.clear();
		await expect(getOrCreateContentKey('search:alice@example.test', 'search')).rejects.toThrow(
			'could not be opened'
		);
	});

	it('refuse a wrap made under another account root', async () => {
		await getOrCreateContentKey('search:alice@example.test', 'search');
		h.cache.clear();
		signIn(mallory);
		await expect(getOrCreateContentKey('search:alice@example.test', 'search')).rejects.toThrow();
		expect(h.cache.size).toBe(0);
	});

	it('are not made or read while the vault is locked', async () => {
		signIn(null);
		await expect(getOrCreateContentKey('search:alice@example.test', 'search')).rejects.toThrow(
			'Content key not available'
		);
		expect(h.kms.size).toBe(0);
	});
});

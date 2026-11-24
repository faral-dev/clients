import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// The search index is the user's mail, decrypted and tokenised. It is stored in Garage as
// one AES-256-GCM blob per index, under a per-user key that only ever leaves the browser
// wrapped under the account's root secret. These tests run the real WebCrypto and wrap code;
// only the vault, the keyring cache and the KMS client are stand-ins.

const h = vi.hoisted(() => ({
	ensureContentKey: vi.fn(),
	contentPublicKey: null as unknown,
	contentPrivateKey: null as unknown,
	rootSecret: null as Uint8Array | null,
	privateKey: null as unknown,
	email: 'zq1-alba@faralmail.com' as string | undefined,
	keyringStore: new Map<string, CryptoKey>(),
	fetchContentKey: vi.fn(),
	createContentKey: vi.fn(),
	kms: new Map<string, string>(), // ref -> base64 wrapped key
	APIError: class APIError extends Error {
		constructor(
			public status: number,
			message: string
		) {
			super(message);
		}
	}
}));

vi.mock('$lib/vault/vault.svelte.js', () => ({
	vault: {
		ensureContentKey: h.ensureContentKey,
		get contentPublicKey() {
			return h.contentPublicKey;
		},
		get contentPrivateKey() {
			return h.contentPrivateKey;
		},
		get rootSecret() {
			return h.rootSecret;
		},
		get privateKey() {
			return h.privateKey;
		}
	}
}));
vi.mock('$lib/stores/auth.svelte.js', () => ({
	auth: {
		get user() {
			return h.email ? { email: h.email } : null;
		}
	}
}));
vi.mock('$lib/kms/keyring.js', () => ({
	keyring: {
		loadContentKey: vi.fn(async (ref: string) => h.keyringStore.get(ref) ?? null),
		storeContentKey: vi.fn(async (ref: string, raw: ArrayBuffer) => {
			const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, true, [
				'encrypt',
				'decrypt'
			]);
			h.keyringStore.set(ref, key);
			return key;
		})
	}
}));
vi.mock('$lib/kms/client.js', () => ({
	fetchContentKey: h.fetchContentKey,
	createContentKey: h.createContentKey
}));
vi.mock('$lib/api/client.js', () => ({ APIError: h.APIError }));

import { SCHEMA_VERSION, decryptIndexBlob, encryptIndexBlob } from './crypto.js';
import { openItemKey, testAccount, wrapItemKey, type TestAccount } from '$lib/testing/account.js';

const REF = 'search:zq1-alba@faralmail.com';

let alice: TestAccount;

beforeAll(async () => {
	alice = await testAccount('zq1-alba@faralmail.com');
});

beforeEach(() => {
	h.keyringStore.clear();
	h.ensureContentKey.mockReset().mockResolvedValue(undefined);
	h.contentPublicKey = alice.content.pub;
	h.contentPrivateKey = alice.content.priv;
	h.rootSecret = alice.root;
	h.privateKey = alice.master.priv;
	h.email = 'zq1-alba@faralmail.com';
	h.kms.clear();
	// A KMS stand-in: 404 for a ref with no key, and insert-only creates that answer 409.
	h.fetchContentKey.mockReset().mockImplementation(async (ref: string) => {
		const wrapped = h.kms.get(ref);
		if (!wrapped) throw new h.APIError(404, 'key not found');
		return { encrypted_content_key: wrapped };
	});
	h.createContentKey.mockReset().mockImplementation(async (ref: string, wrapped: Uint8Array) => {
		if (h.kms.has(ref)) throw new h.APIError(409, 'content key already exists');
		h.kms.set(ref, btoa(String.fromCharCode(...wrapped)));
	});
});

async function rawKey(key: CryptoKey): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.exportKey('raw', key));
}

function contains(haystack: Uint8Array, needle: Uint8Array): boolean {
	outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
		for (let j = 0; j < needle.length; j++) {
			if (haystack[i + j] !== needle[j]) continue outer;
		}
		return true;
	}
	return false;
}

const SERIALIZED = JSON.stringify({
	documentCount: 2,
	docs: { e1: { subject: 'Quarterly salary review', body: 'confidential numbers' } }
});

describe('encryptIndexBlob / decryptIndexBlob', () => {
	it('round-trips the serialized index and the cursor', async () => {
		const blob = await encryptIndexBlob(SERIALIZED, 'state-42');
		const out = await decryptIndexBlob(blob);
		expect(out).toEqual({ cursor: 'state-42', serialized: SERIALIZED });
	});

	it('round-trips an empty cursor and a large, non-ASCII index', async () => {
		const big = JSON.stringify({ body: 'Grüße — 東京 '.repeat(20_000) });
		const out = await decryptIndexBlob(await encryptIndexBlob(big, ''));
		expect(out).toEqual({ cursor: '', serialized: big });
	});

	it('stores nothing in plaintext', async () => {
		const blob = new Uint8Array(await encryptIndexBlob(SERIALIZED, 'cursor-secret'));
		const enc = new TextEncoder();
		for (const needle of ['salary', 'confidential', 'cursor-secret', 'documentCount']) {
			expect(contains(blob, enc.encode(needle)), needle).toBe(false);
		}
		// Not a bare gzip stream either (gzip magic 1f 8b at the start of the payload).
		expect(blob[12] === 0x1f && blob[13] === 0x8b).toBe(false);
	});

	it('uses a fresh IV for every snapshot', async () => {
		const a = new Uint8Array(await encryptIndexBlob(SERIALIZED, 'c'));
		const b = new Uint8Array(await encryptIndexBlob(SERIALIZED, 'c'));
		expect(a.slice(0, 12)).not.toEqual(b.slice(0, 12));
		expect(a).not.toEqual(b);
	});

	it('cannot be read with another user key', async () => {
		const blob = await encryptIndexBlob(SERIALIZED, 'c');
		// A different user (different key ref → different, freshly minted key).
		h.email = 'zq4-mox@faralmail.com';
		await expect(decryptIndexBlob(blob)).rejects.toThrow();
	});

	it('rejects a tampered blob', async () => {
		const blob = new Uint8Array(await encryptIndexBlob(SERIALIZED, 'c'));
		blob[blob.length - 1] ^= 0x01;
		await expect(decryptIndexBlob(blob.buffer)).rejects.toThrow();
	});

	it('returns null for a snapshot written under another schema version', async () => {
		// Write a well-formed blob with the user's real key but an old version byte.
		await encryptIndexBlob('{}', 'c'); // mints and caches the key
		const key = h.keyringStore.get(REF)!;
		const plaintext = new Uint8Array([
			SCHEMA_VERSION - 1,
			...new TextEncoder().encode('c\0'),
			1,
			2,
			3
		]);
		const iv = crypto.getRandomValues(new Uint8Array(12));
		const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext));
		const blob = new Uint8Array(12 + ct.length);
		blob.set(iv, 0);
		blob.set(ct, 12);

		expect(await decryptIndexBlob(blob.buffer)).toBeNull();
	});
});

describe('search key management', () => {
	it('mints a key on first use, wraps it under the account root and stores it in KMS', async () => {
		await encryptIndexBlob('{}', '');

		expect(h.fetchContentKey).toHaveBeenCalledWith(REF);
		expect(h.createContentKey).toHaveBeenCalledTimes(1);
		const [ref, wrapped, contentType] = h.createContentKey.mock.calls[0];
		expect(ref).toBe(REF);
		expect(contentType).toBe('search');

		// What KMS holds is the cached AES key, readable only with the account's root secret.
		expect(await openItemKey(alice, REF, wrapped as Uint8Array)).toEqual(
			await rawKey(h.keyringStore.get(REF)!)
		);
		await expect(
			openItemKey({ ...alice, root: new Uint8Array(32).fill(9) }, REF, wrapped as Uint8Array)
		).rejects.toThrow();
		expect((wrapped as Uint8Array).length).toBeGreaterThan(32);
	});

	it('unwraps the key from KMS on a new device instead of minting another', async () => {
		// Device 1 writes a snapshot and the wrapped key lands in KMS.
		const blob = await encryptIndexBlob(SERIALIZED, 'c');
		const wrapped = h.createContentKey.mock.calls[0][1] as Uint8Array;

		// Device 2: empty keyring, KMS returns the wrapped key.
		h.keyringStore.clear();
		h.createContentKey.mockClear();
		h.fetchContentKey.mockResolvedValue({
			encrypted_content_key: btoa(String.fromCharCode(...wrapped))
		});

		expect(await decryptIndexBlob(blob)).toEqual({ cursor: 'c', serialized: SERIALIZED });
		expect(h.createContentKey).not.toHaveBeenCalled();
	});

	it('uses the cached key without calling KMS', async () => {
		await encryptIndexBlob('{}', '');
		h.fetchContentKey.mockClear();
		h.createContentKey.mockClear();

		await encryptIndexBlob('{}', '');
		expect(h.fetchContentKey).not.toHaveBeenCalled();
		expect(h.createContentKey).not.toHaveBeenCalled();
	});

	// Any KMS failure used to be read as "no key yet", minting a new key over the stored one.
	it('does not mint a key when KMS fails for a reason other than 404', async () => {
		h.fetchContentKey.mockRejectedValue(new h.APIError(503, 'kms unavailable'));
		await expect(encryptIndexBlob('{}', '')).rejects.toThrow('kms unavailable');
		h.fetchContentKey.mockRejectedValue(new TypeError('Failed to fetch'));
		await expect(encryptIndexBlob('{}', '')).rejects.toThrow('Failed to fetch');
		expect(h.createContentKey).not.toHaveBeenCalled();
	});

	// Another device created the key between our 404 and our create: KMS answers 409, and the
	// stored key is the one used and cached, not the one minted here.
	it('on 409, uses the stored key and never the losing one', async () => {
		const winner = crypto.getRandomValues(new Uint8Array(32));
		const winnerWrapped = await wrapItemKey(alice, REF, winner);
		h.createContentKey.mockImplementationOnce(async (ref: string) => {
			h.kms.set(ref, btoa(String.fromCharCode(...winnerWrapped)));
			throw new h.APIError(409, 'content key already exists');
		});

		await encryptIndexBlob('{}', '');

		expect(h.createContentKey).toHaveBeenCalledTimes(1);
		const losing = h.createContentKey.mock.calls[0][1] as Uint8Array;
		expect(h.kms.get(REF)).toBe(btoa(String.fromCharCode(...winnerWrapped)));
		expect(h.kms.get(REF)).not.toBe(btoa(String.fromCharCode(...losing)));
		expect(new Uint8Array(await crypto.subtle.exportKey('raw', h.keyringStore.get(REF)!))).toEqual(
			winner
		);
	});

	it('refuses to work while the vault is locked', async () => {
		h.contentPublicKey = null;
		h.contentPrivateKey = null;
		h.rootSecret = null;
		h.privateKey = null;
		await expect(encryptIndexBlob('{}', '')).rejects.toThrow('Content key not available');
		expect(h.ensureContentKey).toHaveBeenCalled();
		expect(h.createContentKey).not.toHaveBeenCalled();
	});
});

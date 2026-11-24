import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';

const h = vi.hoisted(() => ({
	ensureContentKey: vi.fn(),
	contentPublicKey: null as unknown,
	contentPrivateKey: null as unknown,
	rootSecret: null as Uint8Array | null,
	privateKey: null as unknown,
	email: 'zq1-alba@faralmail.com',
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
			return { email: h.email };
		}
	}
}));
vi.mock('$lib/kms/keyring.js', () => ({
	keyring: {
		loadContentKey: async (ref: string) => h.keyringStore.get(ref) ?? null,
		storeContentKey: async (ref: string, raw: ArrayBuffer) => {
			const key = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, true, [
				'encrypt',
				'decrypt'
			]);
			h.keyringStore.set(ref, key);
			return key;
		}
	}
}));
vi.mock('$lib/kms/client.js', () => ({
	fetchContentKey: h.fetchContentKey,
	createContentKey: h.createContentKey
}));
vi.mock('$lib/api/client.js', () => ({ APIError: h.APIError }));

import {
	AMAL_SCHEMA_VERSION,
	encryptWithKey,
	decryptWithKey,
	encryptConversation,
	decryptConversation,
	getAmalKey,
	type ConversationDocument
} from './crypto.js';
import { openItemKey, testAccount, wrapItemKey, type TestAccount } from '$lib/testing/account.js';

async function freshKey(): Promise<CryptoKey> {
	return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
}

function sampleDoc(): ConversationDocument {
	return {
		id: 'c-1',
		title: 'Q3 strategy',
		model: 'mistral-medium-latest',
		messages: [
			{ role: 'user', content: 'draft something for me' },
			{ role: 'assistant', content: 'sure, drafting now' }
		],
		drafts: [],
		createdAt: '2026-04-29T10:00:00Z',
		updatedAt: '2026-04-29T10:00:01Z'
	};
}

describe('amal crypto round-trip', () => {
	let key: CryptoKey;
	beforeAll(async () => {
		key = await freshKey();
	});

	it('round-trips a document through AES-GCM', async () => {
		const doc = sampleDoc();
		const blob = await encryptWithKey(key, doc);
		const back = await decryptWithKey(key, blob);
		expect(back).toEqual(doc);
	});

	it('produces a different IV (and ciphertext) on each encrypt', async () => {
		const doc = sampleDoc();
		const a = new Uint8Array(await encryptWithKey(key, doc));
		const b = new Uint8Array(await encryptWithKey(key, doc));
		// First 12 bytes are the IV; must differ across encrypts.
		expect(a.slice(0, 12)).not.toEqual(b.slice(0, 12));
		// And the ciphertext bodies should differ too.
		expect(a.slice(12)).not.toEqual(b.slice(12));
	});

	it('refuses to decrypt with the wrong key', async () => {
		const doc = sampleDoc();
		const blob = await encryptWithKey(key, doc);
		const otherKey = await freshKey();
		await expect(decryptWithKey(otherKey, blob)).rejects.toThrow();
	});

	it('rejects truncated ciphertext', async () => {
		const tooShort = new ArrayBuffer(12);
		await expect(decryptWithKey(key, tooShort)).rejects.toThrow(/too short/);
	});

	it('returns null on version-byte mismatch (forward-compat)', async () => {
		// Hand-build a v2 ciphertext and verify v1 decrypters skip it
		// gracefully rather than throwing.
		const v2Plaintext = new Uint8Array([0x02, ...new TextEncoder().encode('{}')]);
		const iv = crypto.getRandomValues(new Uint8Array(12));
		const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, v2Plaintext);
		const blob = new Uint8Array(12 + ct.byteLength);
		blob.set(iv, 0);
		blob.set(new Uint8Array(ct), 12);
		const back = await decryptWithKey(key, blob.buffer);
		expect(back).toBeNull();
	});

	it('keeps the version byte at AMAL_SCHEMA_VERSION', () => {
		// Loud regression catcher: bumping the version means old blobs
		// stop decrypting (intentional, but only on a deliberate change).
		expect(AMAL_SCHEMA_VERSION).toBe(0x01);
	});
});

// --- Per-user key management (real wrapping under the account root, stand-in vault/keyring/KMS) ---

let alice: TestAccount;

beforeAll(async () => {
	alice = await testAccount('zq1-alba@faralmail.com');
});

describe('amal key management', () => {
	const REF = 'amal:zq1-alba@faralmail.com';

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

	it('mints a key on first use, wraps it under the account root and stores it in KMS', async () => {
		const key = await getAmalKey();

		expect(h.createContentKey).toHaveBeenCalledTimes(1);
		const [ref, wrapped, contentType] = h.createContentKey.mock.calls[0];
		expect(ref).toBe(REF);
		expect(contentType).toBe('amal');

		const raw = new Uint8Array(await crypto.subtle.exportKey('raw', key));
		expect(await openItemKey(alice, REF, wrapped as Uint8Array)).toEqual(raw);
		expect(raw).toHaveLength(32);
	});

	it('recovers the same key from KMS on another device', async () => {
		const blob = await encryptConversation(sampleDoc());
		const wrapped = h.createContentKey.mock.calls[0][1] as Uint8Array;

		h.keyringStore.clear();
		h.createContentKey.mockClear();
		h.fetchContentKey.mockResolvedValue({
			encrypted_content_key: btoa(String.fromCharCode(...wrapped))
		});

		expect(await decryptConversation(blob)).toEqual(sampleDoc());
		expect(h.fetchContentKey).toHaveBeenCalledWith(REF);
		expect(h.createContentKey).not.toHaveBeenCalled();
	});

	it('reuses the cached key without asking KMS', async () => {
		const first = await getAmalKey();
		h.fetchContentKey.mockClear();
		expect(await getAmalKey()).toBe(first);
		expect(h.fetchContentKey).not.toHaveBeenCalled();
	});

	it("keeps one user's conversations unreadable with another user's key", async () => {
		const blob = await encryptConversation(sampleDoc());
		h.email = 'zq4-mox@faralmail.com';
		await expect(decryptConversation(blob)).rejects.toThrow();
	});

	// Any KMS failure used to be read as "no key yet", minting a new key over the stored one.
	it('does not mint a key when KMS fails for a reason other than 404', async () => {
		h.fetchContentKey.mockRejectedValue(new h.APIError(503, 'kms unavailable'));
		await expect(getAmalKey()).rejects.toThrow('kms unavailable');
		h.fetchContentKey.mockRejectedValue(new TypeError('Failed to fetch'));
		await expect(getAmalKey()).rejects.toThrow('Failed to fetch');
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

		await getAmalKey();

		expect(h.createContentKey).toHaveBeenCalledTimes(1);
		const losing = h.createContentKey.mock.calls[0][1] as Uint8Array;
		expect(h.kms.get(REF)).toBe(btoa(String.fromCharCode(...winnerWrapped)));
		expect(h.kms.get(REF)).not.toBe(btoa(String.fromCharCode(...losing)));
		expect(new Uint8Array(await crypto.subtle.exportKey('raw', h.keyringStore.get(REF)!))).toEqual(
			winner
		);
	});

	it('refuses while the vault is locked', async () => {
		h.contentPrivateKey = null;
		await expect(encryptConversation(sampleDoc())).rejects.toThrow('Content key not available');
		expect(h.createContentKey).not.toHaveBeenCalled();
	});
});

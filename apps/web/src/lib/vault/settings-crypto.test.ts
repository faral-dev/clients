import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// Mail rules and signatures are stored encrypted under the user's own content keys, one per
// kind. Real crypto end to end (settings-crypto -> content-crypto -> AES-GCM, keys wrapped
// under a real account root); only storage is faked.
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
			ensureContentKey: vi.fn(async () => true),
			contentPublicKey: null as unknown,
			contentPrivateKey: null as unknown,
			rootSecret: null as Uint8Array | null,
			privateKey: null as unknown
		},
		auth: { user: { email: 'zq1-alba@faralmail.com' } as { email: string } | null },
		kms: new Map<string, { wrapped: string; type: string }>(),
		cache: new Map<string, CryptoKey>()
	};
});

vi.mock('$lib/api/client.js', () => ({ APIError: h.APIError }));
vi.mock('$lib/vault/vault.svelte.js', () => ({ vault: h.vault }));
vi.mock('$lib/stores/auth.svelte.js', () => ({ auth: h.auth }));
vi.mock('$lib/kms/keyring.js', () => ({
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
vi.mock('$lib/kms/client.js', () => ({
	fetchContentKey: async (ref: string) => {
		const stored = h.kms.get(ref);
		if (!stored) throw new h.APIError(404, 'key not found');
		return { encrypted_content_key: stored.wrapped };
	},
	createContentKey: async (ref: string, wrapped: Uint8Array, type: string) => {
		if (h.kms.has(ref)) throw new h.APIError(409, 'content key already exists');
		h.kms.set(ref, { wrapped: Buffer.from(wrapped).toString('base64'), type });
	}
}));

import { decryptRule, decryptSignature, encryptRule, encryptSignature } from './settings-crypto.js';
import { testAccount, type TestAccount } from '$lib/testing/account.js';

let alice: TestAccount;
let bob: TestAccount;

function signIn(account: TestAccount) {
	h.auth.user = { email: account.email };
	h.vault.contentPublicKey = account.content.pub;
	h.vault.contentPrivateKey = account.content.priv;
	h.vault.rootSecret = account.root;
	h.vault.privateKey = account.master.priv;
}

beforeAll(async () => {
	[alice, bob] = await Promise.all([
		testAccount('zq1-alba@faralmail.com'),
		testAccount('zq2-bix@faralmail.com')
	]);
});

beforeEach(() => {
	h.kms.clear();
	h.cache.clear();
	signIn(alice);
});

const rule = {
	name: 'Invoices',
	conditions: [{ field: 'from', op: 'contains', value: 'billing@' }]
} as any;
const signature = { name: 'Work', html: '<p>— Alice, Finance</p>' } as any;

describe('settings encryption', () => {
	it('round-trips a rule and a signature without storing them in the clear', async () => {
		const encRule = await encryptRule(rule);
		const encSig = await encryptSignature(signature);
		expect(encRule).not.toContain('Invoices');
		expect(atob(encSig)).not.toContain('Finance');

		expect(await decryptRule(encRule)).toEqual(rule);
		expect(await decryptSignature(encSig)).toEqual(signature);
		expect(h.vault.ensureContentKey).toHaveBeenCalled();
	});

	it('keeps one key per kind, per user', async () => {
		await encryptRule(rule);
		await encryptSignature(signature);
		expect([...h.kms.entries()].map(([ref, v]) => [ref, v.type])).toEqual([
			['rules:zq1-alba@faralmail.com', 'rule'],
			['signatures:zq1-alba@faralmail.com', 'signature']
		]);
	});

	it('reuses the stored key after the device cache is gone', async () => {
		const enc = await encryptRule(rule);
		h.cache.clear();
		expect(await decryptRule(enc)).toEqual(rule);
		expect(h.kms.size).toBe(1);
	});

	it('another account cannot read them, even holding the ciphertext and its own keys', async () => {
		const enc = await encryptRule(rule);
		h.cache.clear();

		signIn(bob);
		h.auth.user = { email: alice.email };
		await expect(decryptRule(enc)).rejects.toThrow(); // Alice's wrapped key does not open for Bob

		h.auth.user = { email: bob.email };
		await expect(decryptRule(enc)).rejects.toThrow(); // and Bob's own rules key is not Alice's
	});
});

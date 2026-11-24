import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateRootSecret, unwrapWithRoot, WRAP_PURPOSE } from '@faral/keys/wrap';

// The mail app's trust store: pins in this browser, merged with the account's encrypted copy
// in KMS. KMS and the vault are stand-ins; the wraps are real.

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
		vault: { privateKey: null as unknown, rootSecret: null as Uint8Array | null },
		server: null as { body: string; version: number } | null,
		failRead: 0,
		local: new Map<string, string>()
	};
});

vi.mock('$lib/api/client.js', () => ({ APIError: h.APIError }));
vi.mock('$lib/vault/vault.svelte.js', () => ({ vault: h.vault }));
vi.mock('@faral/keys/account', () => ({ accountOwnerOf: (k: { email: string }) => k.email }));
vi.mock('./client.js', () => ({
	async fetchTrustStore() {
		if (h.failRead) throw new h.APIError(h.failRead, 'failed');
		return h.server;
	},
	async putTrustStore(body: string, version: number) {
		if ((h.server?.version ?? 0) !== version) throw new h.APIError(409, 'changed');
		h.server = { body, version: version + 1 };
		return h.server.version;
	}
}));

vi.stubGlobal('localStorage', {
	get length() {
		return h.local.size;
	},
	key: (i: number) => [...h.local.keys()][i] ?? null,
	getItem: (k: string) => h.local.get(k) ?? null,
	setItem: (k: string, v: string) => void h.local.set(k, v)
});

import { trustStorage, trustStoreReady, trustStoreSettled } from './trust-store.js';

const ANNA = { email: 'anna@example.test' };

async function accountEntries(
	root: Uint8Array,
	owner = ANNA.email
): Promise<Record<string, string>> {
	const blob = new Uint8Array(Buffer.from(h.server!.body, 'base64'));
	return JSON.parse(
		new TextDecoder().decode(
			await unwrapWithRoot(root, blob, { purpose: WRAP_PURPOSE.trustStore, owner })
		)
	).entries;
}

beforeEach(() => {
	h.vault.privateKey = null;
	h.vault.rootSecret = null;
	h.server = null;
	h.failRead = 0;
	h.local.clear();
});

describe('the mail app trust store', () => {
	it('uses the browser alone while the vault is locked', async () => {
		await trustStoreReady();
		trustStorage().setItem('faral:key-pin:bob@example.test', 'B');
		await trustStoreSettled();
		expect(trustStorage().getItem('faral:key-pin:bob@example.test')).toBe('B');
		expect(h.server).toBeNull();
	});

	it('keeps the pins in the account, bound to that account', async () => {
		const root = generateRootSecret();
		h.vault.privateKey = { ...ANNA };
		h.vault.rootSecret = root;
		await trustStoreReady();
		trustStorage().setItem('faral:key-pin:bob@example.test', 'B');
		trustStorage().setItem('faral:org-key-pin:org-1', 'ABCD');
		await trustStoreSettled();

		expect(await accountEntries(root)).toEqual({
			'faral:key-pin:bob@example.test': 'B',
			'faral:org-key-pin:org-1': 'ABCD'
		});
		// The blob does not open as another account's.
		await expect(accountEntries(root, 'eve@example.test')).rejects.toThrow();
	});

	it('gives a new browser of the same account the pins the account holds', async () => {
		const root = generateRootSecret();
		h.vault.privateKey = { ...ANNA };
		h.vault.rootSecret = root;
		await trustStoreReady();
		trustStorage().setItem('faral:key-pin:bob@example.test', 'B');
		await trustStoreSettled();

		// A new browser: empty storage, a fresh unlock of the same account.
		h.local.clear();
		h.vault.privateKey = { ...ANNA };
		await trustStoreReady();
		expect(trustStorage().getItem('faral:key-pin:bob@example.test')).toBe('B');
		expect(h.local.get('faral:key-pin:bob@example.test')).toBe('B');
	});

	it('merges once per unlocked account', async () => {
		const root = generateRootSecret();
		h.vault.privateKey = { ...ANNA };
		h.vault.rootSecret = root;
		const first = trustStoreReady();
		expect(trustStoreReady()).toBe(first);
		await first;
		trustStorage().setItem('faral:key-pin:bob@example.test', 'B');
		await trustStoreSettled();
		expect(await accountEntries(root)).toEqual({ 'faral:key-pin:bob@example.test': 'B' });
		expect(h.local.get('faral:key-pin:bob@example.test')).toBe('B');
	});

	it('falls back to the browser when the account copy cannot be read', async () => {
		h.local.set('faral:key-pin:bob@example.test', 'B');
		h.vault.privateKey = { ...ANNA };
		h.vault.rootSecret = generateRootSecret();
		h.failRead = 500;
		await trustStoreReady();
		expect(trustStorage().getItem('faral:key-pin:bob@example.test')).toBe('B');
	});
});

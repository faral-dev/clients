import { beforeEach, describe, expect, it, vi } from 'vitest';

// The admin portal's trust store: pins in this browser, merged with the account's copy. The
// vault and the server are stand-ins; the shared store has its own tests in @faral/keys.

const h = vi.hoisted(() => ({
	vault: {
		privateKey: null as unknown,
		canSeal: true,
		async sealTrustStore(plain: Uint8Array) {
			return this.canSeal ? new Uint8Array([2, ...plain]) : null;
		},
		async openTrustStore(blob: Uint8Array) {
			return blob.slice(1);
		}
	},
	server: null as { body: string; version: number } | null,
	readFails: 0,
	conflictOnce: false,
	writeFails: false,
	local: new Map<string, string>()
}));

vi.mock('./vault.svelte.js', () => ({ vault: h.vault }));
vi.mock('$lib/api.js', () => ({
	api: {
		async get() {
			if (h.readFails) throw Object.assign(new Error('failed'), { status: h.readFails });
			if (!h.server) throw Object.assign(new Error('no trust store'), { status: 404 });
			return h.server;
		},
		async put(_path: string, body: { body: string; version: number }) {
			if (h.writeFails) throw Object.assign(new Error('failed'), { status: 500 });
			if (h.conflictOnce) {
				h.conflictOnce = false;
				// Another browser wrote first.
				const other = JSON.stringify({ v: 1, entries: { 'faral:key-pin:carol@acme.test': 'C' } });
				h.server = {
					body: Buffer.from(new Uint8Array([2, ...new TextEncoder().encode(other)])).toString(
						'base64'
					),
					version: (h.server?.version ?? 0) + 1
				};
			}
			if ((h.server?.version ?? 0) !== body.version)
				throw Object.assign(new Error('changed'), { status: 409 });
			h.server = { body: body.body, version: body.version + 1 };
			return { version: h.server.version };
		}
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

const accountEntries = () =>
	JSON.parse(
		new TextDecoder().decode(new Uint8Array(Buffer.from(h.server!.body, 'base64')).slice(1))
	).entries;

beforeEach(() => {
	h.vault.privateKey = null;
	h.vault.canSeal = true;
	h.server = null;
	h.readFails = 0;
	h.conflictOnce = false;
	h.writeFails = false;
	h.local.clear();
});

describe('the admin portal trust store', () => {
	it('uses the browser alone while locked', async () => {
		await trustStoreReady();
		trustStorage().setItem('faral:key-pin:bob@acme.test', 'B');
		await trustStoreSettled();
		expect(h.server).toBeNull();
		expect(trustStorage().getItem('faral:key-pin:bob@acme.test')).toBe('B');
	});

	it('starts from what the account already trusts, and adds to it', async () => {
		const held = JSON.stringify({ v: 1, entries: { 'faral:key-pin:bob@acme.test': 'B' } });
		h.server = {
			body: Buffer.from(new Uint8Array([2, ...new TextEncoder().encode(held)])).toString('base64'),
			version: 5
		};
		h.vault.privateKey = {};
		const first = trustStoreReady();
		expect(trustStoreReady()).toBe(first);
		await first;
		expect(trustStorage().getItem('faral:key-pin:bob@acme.test')).toBe('B');

		trustStorage().setItem('faral:org-admin-copy-signed:org-1', '1');
		await trustStoreSettled();
		expect(accountEntries()).toEqual({
			'faral:key-pin:bob@acme.test': 'B',
			'faral:org-admin-copy-signed:org-1': '1'
		});
		expect(h.server!.version).toBe(6);
	});

	it('merges when another browser wrote first', async () => {
		h.vault.privateKey = {};
		await trustStoreReady();
		h.conflictOnce = true;
		trustStorage().setItem('faral:key-pin:bob@acme.test', 'B');
		await trustStoreSettled();
		expect(accountEntries()).toEqual({
			'faral:key-pin:bob@acme.test': 'B',
			'faral:key-pin:carol@acme.test': 'C'
		});
	});

	it('keeps the pin in the browser when the account copy cannot be written', async () => {
		h.vault.privateKey = {};
		await trustStoreReady();
		h.writeFails = true;
		trustStorage().setItem('faral:key-pin:bob@acme.test', 'B');
		await trustStoreSettled();
		expect(h.server).toBeNull();
		expect(trustStorage().getItem('faral:key-pin:bob@acme.test')).toBe('B');
	});

	it('keeps to the browser when the vault cannot wrap the store and when the account copy cannot be read', async () => {
		h.vault.privateKey = {};
		h.vault.canSeal = false;
		await trustStoreReady();
		trustStorage().setItem('faral:key-pin:bob@acme.test', 'B');
		await trustStoreSettled();
		expect(h.server).toBeNull();

		h.vault.privateKey = {};
		h.vault.canSeal = true;
		h.readFails = 500;
		await trustStoreReady();
		expect(trustStorage().getItem('faral:key-pin:bob@acme.test')).toBe('B');
	});
});

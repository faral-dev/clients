import { IDBFactory } from 'fake-indexeddb';
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The keyring caches private keys in IndexedDB so a reload does not ask for the password again.
// What it stores must not be the keys themselves: PGP armor is sealed with a per-browser AES key
// that cannot be exported, and AES content keys are stored as non-extractable CryptoKeys.

async function freshKeyring() {
	vi.resetModules();
	return (await import('./keyring.js')).keyring;
}

/** Every raw record in the keyring database, as something with page access could read it. */
async function rawRecords(): Promise<any[]> {
	const db: IDBDatabase = await new Promise((resolve, reject) => {
		const req = indexedDB.open('faral_keyring', 1);
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
	const all: any[] = await new Promise((resolve) => {
		const req = db.transaction('keys', 'readonly').objectStore('keys').getAll();
		req.onsuccess = () => resolve(req.result);
	});
	db.close();
	return all;
}

async function overwrite(record: any): Promise<void> {
	const db: IDBDatabase = await new Promise((resolve) => {
		const req = indexedDB.open('faral_keyring', 1);
		req.onsuccess = () => resolve(req.result);
	});
	await new Promise<void>((resolve) => {
		const tx = db.transaction('keys', 'readwrite');
		tx.objectStore('keys').put(record);
		tx.oncomplete = () => resolve();
	});
	db.close();
}

const ARMOR =
	'-----BEGIN PGP PRIVATE KEY BLOCK-----\n\nsecret-material\n-----END PGP PRIVATE KEY BLOCK-----';

beforeEach(() => {
	globalThis.indexedDB = new IDBFactory();
});

describe('keyring', () => {
	it('round-trips every kind of private key, sealed at rest', async () => {
		const keyring = await freshKeyring();
		await keyring.init();
		expect(await keyring.hasPersonalKey()).toBe(false);
		expect(await keyring.loadMasterKey()).toBeNull();

		await keyring.storeMasterKey(ARMOR + 'master');
		await keyring.storeMailKey('Admin@Faral.io', ARMOR + 'mail');
		await keyring.storeContentPrivKey(ARMOR + 'content');
		await keyring.storeResourceKey('res-1', ARMOR + 'resource');

		const reloaded = await freshKeyring();
		expect(await reloaded.hasPersonalKey()).toBe(true);
		expect(await reloaded.loadMasterKey()).toBe(ARMOR + 'master');
		expect(await reloaded.loadMailKey('admin@faral.io')).toBe(ARMOR + 'mail');
		expect(await reloaded.loadContentPrivKey()).toBe(ARMOR + 'content');
		expect(await reloaded.loadResourceKey('res-1')).toBe(ARMOR + 'resource');
		expect(await reloaded.loadMailKey('other@faral.io')).toBeNull();
		expect(await reloaded.loadResourceKey('res-2')).toBeNull();
		expect(await reloaded.loadContentPrivKey()).not.toBeNull();

		const serialized = JSON.stringify(
			(await rawRecords()).map((r) => ({
				...r,
				encrypted: r.encrypted && Array.from(new Uint8Array(r.encrypted))
			}))
		);
		expect(serialized).not.toContain('secret-material');
		const sessionKey = (await rawRecords()).find((r) => r.id === 'session_key').key as CryptoKey;
		expect(sessionKey.extractable).toBe(false);
		await expect(crypto.subtle.exportKey('raw', sessionKey)).rejects.toThrow();
	});

	it('stores AES content keys as usable but non-extractable keys', async () => {
		const keyring = await freshKeyring();
		const raw = crypto.getRandomValues(new Uint8Array(32));
		const stored = await keyring.storeContentKey('doc:1', raw.buffer);
		expect(stored.extractable).toBe(false);

		const loaded = await (await freshKeyring()).loadContentKey('doc:1');
		expect(loaded).not.toBeNull();
		const iv = new Uint8Array(12);
		const ct = await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv },
			loaded!,
			new TextEncoder().encode('hello')
		);
		const reference = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']);
		const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, reference, ct);
		expect(new TextDecoder().decode(pt)).toBe('hello');
		expect(await keyring.loadContentKey('doc:2')).toBeNull();
	});

	it('remembers whose cache it is', async () => {
		const keyring = await freshKeyring();
		expect(await keyring.getMeta()).toBeNull();
		await keyring.setMeta('user-1');
		const meta = await keyring.getMeta();
		expect(meta?.user_id).toBe('user-1');
		expect(meta!.created).toBeGreaterThan(0);
	});

	it('is emptied on sign-out', async () => {
		const keyring = await freshKeyring();
		await keyring.storeMasterKey(ARMOR);
		await keyring.storeContentKey('doc:1', new Uint8Array(32).buffer);
		await keyring.clear();
		expect(await rawRecords()).toEqual([]);
		expect(await keyring.loadMasterKey()).toBeNull();
	});

	it('is emptied on sign-out in the desktop app too', async () => {
		// The desktop webview is recognised by this marker on `window`.
		vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
		try {
			const keyring = await freshKeyring();
			// What the desktop app keeps in this database: shared resource keys and content keys.
			await keyring.storeResourceKey('res-1:v1', ARMOR);
			await keyring.storeContentKey('doc:1', new Uint8Array(32).buffer);
			expect((await rawRecords()).length).toBeGreaterThan(0);
			await keyring.clear();
			expect(await rawRecords()).toEqual([]);
			expect(await keyring.loadResourceKey('res-1:v1')).toBeNull();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('treats a record it cannot unseal as absent, and drops a broken Master key entirely', async () => {
		const keyring = await freshKeyring();
		await keyring.storeMasterKey(ARMOR);
		await keyring.storeMailKey('a@faral.io', ARMOR);
		await keyring.storeContentPrivKey(ARMOR);
		await keyring.storeResourceKey('r', ARMOR);
		for (const r of await rawRecords()) {
			if (r.encrypted) {
				const bytes = new Uint8Array(r.encrypted);
				bytes[0] ^= 0xff; // AES-GCM rejects any change
				await overwrite({ ...r, encrypted: bytes.buffer });
			}
		}

		const reloaded = await freshKeyring();
		expect(await reloaded.loadMailKey('a@faral.io')).toBeNull();
		expect(await reloaded.loadContentPrivKey()).toBeNull();
		expect(await reloaded.loadResourceKey('r')).toBeNull();
		expect(await reloaded.loadMasterKey()).toBeNull();
		expect(await rawRecords(), 'a Master key that fails to unseal clears the cache').toEqual([]);
	});
});

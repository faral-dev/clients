/**
 * IndexedDB-backed key cache with non-extractable CryptoKey protection.
 *
 * PGP keys (Master, Mail, Content) are encrypted with a non-extractable
 * AES-256-GCM session key before storage. XSS can call decrypt() but
 * cannot extract the raw key bytes.
 *
 * AES content keys are imported as non-extractable CryptoKey objects.
 */

const DB_NAME = 'faral_keyring';
const STORE_NAME = 'keys';
const DB_VERSION = 1;

const SESSION_KEY_ID = 'session_key';
const META_ID = '_meta';
const MASTER_KEY_ID = 'master_privkey';
const CONTENT_PRIVKEY_ID = 'content_privkey';
const ROOT_SECRET_ID = 'root_secret';

function mailKeyId(address: string): string {
	return `mail_privkey:${address.toLowerCase()}`;
}

function resourceKeyId(id: string): string {
	return `resource:${id}`;
}

function contentKeyId(ref: string): string {
	return `content:${ref}`;
}

function nodeVersionId(nodeId: string): string {
	return `drive_node:${nodeId}`;
}

let db: IDBDatabase | null = null;

function openDB(): Promise<IDBDatabase> {
	if (db) return Promise.resolve(db);
	return new Promise((resolve, reject) => {
		const request = indexedDB.open(DB_NAME, DB_VERSION);
		request.onupgradeneeded = () => {
			const database = request.result;
			if (!database.objectStoreNames.contains(STORE_NAME)) {
				database.createObjectStore(STORE_NAME, { keyPath: 'id' });
			}
		};
		request.onsuccess = () => {
			db = request.result;
			resolve(db);
		};
		request.onerror = () => reject(request.error);
	});
}

async function getEntry(id: string): Promise<any | null> {
	const database = await openDB();
	return new Promise((resolve, reject) => {
		const tx = database.transaction(STORE_NAME, 'readonly');
		const store = tx.objectStore(STORE_NAME);
		const req = store.get(id);
		req.onsuccess = () => resolve(req.result ?? null);
		req.onerror = () => reject(req.error);
	});
}

async function putEntry(entry: any): Promise<void> {
	const database = await openDB();
	return new Promise((resolve, reject) => {
		const tx = database.transaction(STORE_NAME, 'readwrite');
		const store = tx.objectStore(STORE_NAME);
		store.put(entry);
		tx.oncomplete = () => resolve();
		tx.onerror = () => reject(tx.error);
	});
}

// --- Session Key Management ---

// In Tauri (desktop), non-extractable CryptoKeys cause WebKit to store them
// in the macOS Keychain, triggering a password prompt. The XSS threat model
// that non-extractable keys protect against doesn't apply to a desktop app
// (single-origin webview, no shared cookies). So we make keys extractable
// in Tauri to avoid the Keychain prompt.
const _isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

async function getOrCreateSessionKey(): Promise<CryptoKey> {
	const existing = await getEntry(SESSION_KEY_ID);
	if (existing?.key) return existing.key;

	const key = await crypto.subtle.generateKey(
		{ name: 'AES-GCM', length: 256 },
		_isTauri, // extractable in Tauri (avoids Keychain prompt), non-extractable in browser
		['encrypt', 'decrypt']
	);
	await putEntry({ id: SESSION_KEY_ID, key });
	return key;
}

async function encryptWithSessionKey(
	plaintext: string
): Promise<{ encrypted: ArrayBuffer; iv: Uint8Array }> {
	const key = await getOrCreateSessionKey();
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const encrypted = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv },
		key,
		new TextEncoder().encode(plaintext)
	);
	return { encrypted, iv };
}

async function decryptWithSessionKey(encrypted: ArrayBuffer, iv: Uint8Array): Promise<string> {
	const key = await getOrCreateSessionKey();
	const plaintext = await crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv: iv.buffer.slice(0) as ArrayBuffer },
		key,
		encrypted
	);
	return new TextDecoder().decode(plaintext);
}

// --- Public API ---

export const keyring = {
	/** Initialize the keyring (open IndexedDB). */
	async init(): Promise<void> {
		if (_isTauri) return; // Desktop uses native secret manager, not IndexedDB
		await openDB();
	},

	/** Check if the personal (Master) key is cached. */
	async hasPersonalKey(): Promise<boolean> {
		if (_isTauri) return false; // Desktop checks native secret manager via vault
		const entry = await getEntry(MASTER_KEY_ID);
		return !!entry?.encrypted;
	},

	/** Store the Master private key (PGP armor) encrypted with session key. */
	async storeMasterKey(armor: string): Promise<void> {
		if (_isTauri) return; // Stored in native secret manager by vault
		const { encrypted, iv } = await encryptWithSessionKey(armor);
		await putEntry({ id: MASTER_KEY_ID, encrypted, iv });
	},

	/** Load and decrypt the Master private key from cache. */
	async loadMasterKey(): Promise<string | null> {
		if (_isTauri) return null; // Loaded from native secret manager by vault
		const entry = await getEntry(MASTER_KEY_ID);
		if (!entry?.encrypted) return null;
		try {
			return await decryptWithSessionKey(entry.encrypted, new Uint8Array(entry.iv));
		} catch {
			await this.clear();
			return null;
		}
	},

	/** Store the account root secret, base64, encrypted with the session key. */
	async storeRootSecret(rootBase64: string): Promise<void> {
		if (_isTauri) return; // Stored in native secret manager by vault
		const { encrypted, iv } = await encryptWithSessionKey(rootBase64);
		await putEntry({ id: ROOT_SECRET_ID, encrypted, iv });
	},

	/** Load the cached account root secret, base64. Null when none is cached. */
	async loadRootSecret(): Promise<string | null> {
		if (_isTauri) return null; // Loaded from native secret manager by vault
		const entry = await getEntry(ROOT_SECRET_ID);
		if (!entry?.encrypted) return null;
		try {
			return await decryptWithSessionKey(entry.encrypted, new Uint8Array(entry.iv));
		} catch {
			return null;
		}
	},

	/** Store a Mail private key for a specific email address. */
	async storeMailKey(address: string, armor: string): Promise<void> {
		if (_isTauri) return;
		const { encrypted, iv } = await encryptWithSessionKey(armor);
		await putEntry({ id: mailKeyId(address), encrypted, iv });
	},

	/** Load a cached Mail private key. */
	async loadMailKey(address: string): Promise<string | null> {
		if (_isTauri) return null;
		const entry = await getEntry(mailKeyId(address));
		if (!entry?.encrypted) return null;
		try {
			return await decryptWithSessionKey(entry.encrypted, new Uint8Array(entry.iv));
		} catch {
			return null;
		}
	},

	/** Store the Content wrapping private key. */
	async storeContentPrivKey(armor: string): Promise<void> {
		if (_isTauri) return; // Stored in native secret manager by vault
		const { encrypted, iv } = await encryptWithSessionKey(armor);
		await putEntry({ id: CONTENT_PRIVKEY_ID, encrypted, iv });
	},

	/** Load the cached Content wrapping private key. */
	async loadContentPrivKey(): Promise<string | null> {
		if (_isTauri) return null; // Loaded from native secret manager by vault
		const entry = await getEntry(CONTENT_PRIVKEY_ID);
		if (!entry?.encrypted) return null;
		try {
			return await decryptWithSessionKey(entry.encrypted, new Uint8Array(entry.iv));
		} catch {
			return null;
		}
	},

	/** Store a shared resource private key. */
	async storeResourceKey(id: string, armor: string): Promise<void> {
		const { encrypted, iv } = await encryptWithSessionKey(armor);
		await putEntry({ id: resourceKeyId(id), encrypted, iv });
	},

	/** Load a cached shared resource private key. */
	async loadResourceKey(id: string): Promise<string | null> {
		const entry = await getEntry(resourceKeyId(id));
		if (!entry?.encrypted) return null;
		try {
			return await decryptWithSessionKey(entry.encrypted, new Uint8Array(entry.iv));
		} catch {
			return null;
		}
	},

	/**
	 * Store an AES content key as a non-extractable CryptoKey.
	 * XSS can use it as an oracle but cannot extract the raw bytes.
	 */
	async storeContentKey(ref: string, rawKey: ArrayBuffer): Promise<CryptoKey> {
		const cryptoKey = await crypto.subtle.importKey(
			'raw',
			rawKey,
			{ name: 'AES-GCM' },
			_isTauri, // extractable in Tauri (avoids Keychain prompt)
			['encrypt', 'decrypt']
		);
		await putEntry({
			id: contentKeyId(ref),
			as_cryptokey: cryptoKey,
			cached_at: Date.now()
		});
		return cryptoKey;
	},

	/** Load a cached AES content key (non-extractable CryptoKey). */
	async loadContentKey(ref: string): Promise<CryptoKey | null> {
		const entry = await getEntry(contentKeyId(ref));
		if (!entry?.as_cryptokey) return null;
		return entry.as_cryptokey;
	},

	/**
	 * The highest Drive node key version this device has seen for a node, or null. Kept so a
	 * server can't roll a node back to a key that was rotated away (drive-key-tree, Rollback).
	 */
	async loadNodeVersion(nodeId: string): Promise<number | null> {
		const entry = await getEntry(nodeVersionId(nodeId));
		return typeof entry?.version === 'number' ? entry.version : null;
	},

	async storeNodeVersion(nodeId: string, version: number): Promise<void> {
		await putEntry({ id: nodeVersionId(nodeId), version });
	},

	/** Store metadata about the current session. */
	async setMeta(userId: string): Promise<void> {
		await putEntry({ id: META_ID, user_id: userId, created: Date.now() });
	},

	/** Get the cached user ID (to detect stale caches from different users). */
	async getMeta(): Promise<{ user_id: string; created: number } | null> {
		const entry = await getEntry(META_ID);
		if (!entry?.user_id) return null;
		return { user_id: entry.user_id, created: entry.created };
	},

	/**
	 * Clear the entire keyring (on logout). On desktop too: the account keys are in the native
	 * secret manager there, which vault.lock() clears, but shared resource keys, content keys
	 * and the session key that seals them are in this database on every platform.
	 */
	async clear(): Promise<void> {
		try {
			const database = await openDB();
			const tx = database.transaction(STORE_NAME, 'readwrite');
			tx.objectStore(STORE_NAME).clear();
			await new Promise<void>((resolve, reject) => {
				tx.oncomplete = () => resolve();
				tx.onerror = () => reject(tx.error);
			});
		} catch {
			// IndexedDB unavailable — nothing to clear
		}
	}
};

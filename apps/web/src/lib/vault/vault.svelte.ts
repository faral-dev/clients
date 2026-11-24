import type { PrivateKey, Key } from 'openpgp';
import * as vaultApi from '$lib/api/vault.js';
import { readPrivateKey, readPublicKey } from './openpgp.js';
import { keyring } from '$lib/kms/keyring.js';
import * as kmsClient from '$lib/kms/client.js';
import { isTauri } from '$lib/utils/platform.js';
import {
	accountOwnerOf,
	decodeVaultPayload,
	openChildPrivateKey,
	UNSUPPORTED_ACCOUNT_KEYS,
	type AccountKeys
} from '@faral/keys/account';
import { isPostQuantumSigningKey } from '@faral/keys/certify';
import { WRAP_PURPOSE } from '@faral/keys/wrap';
import { hasPostQuantumSubkey, isFaralOnlyKey } from '@faral/keys/post-quantum';

// Lazy-loaded Tauri invoke for native secret manager
let _invoke: ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>) | null = null;
async function nativeGet(key: string): Promise<string | null> {
	if (!isTauri()) return null;
	if (!_invoke) {
		try {
			const mod = await import('@tauri-apps/api/core');
			_invoke = mod.invoke;
		} catch {
			return null;
		}
	}
	try {
		return (await _invoke!('keychain_get', { key })) as string | null;
	} catch {
		return null;
	}
}
async function nativeSet(key: string, value: string): Promise<void> {
	if (!isTauri() || !_invoke) return;
	try {
		await _invoke!('keychain_set', { key, value });
	} catch {
		/* best effort */
	}
}
async function nativeDelete(key: string): Promise<void> {
	if (!isTauri() || !_invoke) return;
	try {
		await _invoke!('keychain_delete', { key });
	} catch {
		/* best effort */
	}
}

let fingerprint = $state<string | null>(null);
let privateKey = $state<PrivateKey | null>(null);
// The account root secret; null while the vault is locked. The account's own keys are opened
// from wraps under the root and nothing else is accepted.
let rootSecret = $state<Uint8Array | null>(null);

function rootToBase64(root: Uint8Array): string {
	let s = '';
	for (const b of root) s += String.fromCharCode(b);
	return btoa(s);
}

/**
 * Read a Master private key. A Master key is a version 6 key that signs with ML-DSA-65 with
 * Ed25519; a key of any other kind in its place is refused, not used.
 */
async function readMasterKey(armor: string): Promise<PrivateKey> {
	const key = await readPrivateKey(armor);
	if (!isPostQuantumSigningKey(key)) throw new Error(UNSUPPORTED_ACCOUNT_KEYS);
	return key;
}

/**
 * Read a Content private key. A Content key is a version 6 key whose only encryption subkey
 * is ML-KEM-768 with X25519; a key of any other kind in its place is refused, not used.
 */
async function readContentKey(armor: string): Promise<PrivateKey> {
	if (!(await isFaralOnlyKey(armor))) throw new Error(UNSUPPORTED_ACCOUNT_KEYS);
	return readPrivateKey(armor);
}

/** Take unlocked account keys into the vault and its caches. */
async function adopt(keys: AccountKeys): Promise<void> {
	const key = await readMasterKey(keys.masterArmor);
	privateKey = key;
	rootSecret = keys.root;
	await nativeSet('master-key', keys.masterArmor);
	await keyring.storeMasterKey(keys.masterArmor);
	await nativeSet('root-secret', rootToBase64(keys.root));
	await keyring.storeRootSecret(rootToBase64(keys.root));
}

// Child keys — lazy-loaded on first use
let contentPrivateKey = $state<PrivateKey | null>(null);
let contentPublicKey = $state<Key | null>(null);
let mailPrivateKeys = $state<Map<string, PrivateKey>>(new Map());
// Mail keys the account replaced by a new one. They are not used to encrypt or sign; they
// open mail that arrived while they were current (docs/designs/mail-key-rollover.md).
let retiredMailKeys = $state<PrivateKey[]>([]);

async function restoreFromKeyring(): Promise<boolean> {
	try {
		// Desktop: try native secret manager first
		// A Master key is only restored together with the root secret: without the root none
		// of the account's other keys open.
		const nativeArmor = await nativeGet('master-key');
		const nativeRoot = nativeArmor ? await nativeGet('root-secret') : null;
		if (nativeArmor && nativeRoot) {
			const key = await readMasterKey(nativeArmor);
			privateKey = key;
			rootSecret = base64ToUint8(nativeRoot);
			return true;
		}
		// Web/fallback: try IndexedDB keyring
		const armor = await keyring.loadMasterKey();
		if (!armor) return false;
		const root = await keyring.loadRootSecret();
		if (!root) throw new Error(UNSUPPORTED_ACCOUNT_KEYS);
		const key = await readMasterKey(armor);
		privateKey = key;
		rootSecret = base64ToUint8(root);
		return true;
	} catch (err) {
		console.error('[vault] Failed to restore from keyring:', err);
		await keyring.clear();
		return false;
	}
}

async function loadContentKey(): Promise<void> {
	if (contentPrivateKey) return;
	if (!privateKey || !rootSecret) return;

	// A cached copy is used only when it is a Content key of the kind the account has now. A
	// copy of any other kind is not used: KMS is asked.
	const current = async (armor: string | null) => !!armor && (await isFaralOnlyKey(armor));

	// Desktop: try native secret manager first
	const nativeArmor = await nativeGet('content-key');
	if (nativeArmor && (await current(nativeArmor))) {
		contentPrivateKey = await readPrivateKey(nativeArmor);
		contentPublicKey = contentPrivateKey.toPublic();
		return;
	}

	// Web: try IndexedDB keyring cache
	const cachedArmor = await keyring.loadContentPrivKey();
	if (cachedArmor && (await current(cachedArmor))) {
		contentPrivateKey = await readPrivateKey(cachedArmor);
		contentPublicKey = contentPrivateKey.toPublic();
		return;
	}

	// Fetch from KMS and unwrap with Master key
	try {
		const resp = await kmsClient.fetchContentWrappingKey();
		if (!resp.encrypted_private_key || !resp.public_key_armor) {
			throw new Error('KMS returned no content wrapping key. User may need to be recreated.');
		}
		// A wrap under the account root.
		const armor = await openChildPrivateKey(
			{ root: rootSecret },
			WRAP_PURPOSE.contentKey,
			base64ToUint8(resp.encrypted_private_key),
			accountOwnerOf(privateKey!)
		);
		// Refused when it is not a Content key of the kind the account has now.
		contentPrivateKey = await readContentKey(armor);
		// The public half comes from the private key we just unwrapped, never from the server.
		// New content keys are wrapped to it and Drive root-key signatures are verified with it,
		// so a served key the server generated would let it read every new content key and
		// plant a Drive root key. A served key that differs means tampering or a broken row.
		contentPublicKey = contentPrivateKey.toPublic();
		const served = await readPublicKey(resp.public_key_armor);
		if (served.getFingerprint() !== contentPublicKey.getFingerprint()) {
			console.warn(
				"[vault] KMS served a content public key that does not match the content private key; using the private key's own"
			);
		}
		await nativeSet('content-key', armor);
		await keyring.storeContentPrivKey(armor);
	} catch (err) {
		console.error('[vault] Failed to load content key from KMS:', err);
		throw new Error(err instanceof Error ? err.message : 'Failed to load content encryption key.');
	}
}

async function loadMailKey(email?: string): Promise<void> {
	if (!privateKey || !rootSecret) return;

	const addr = (email ?? '').toLowerCase();

	// If requesting a specific key and we already have it, done
	if (addr && mailPrivateKeys.has(addr)) return;

	// If we have any keys loaded and no specific address requested, done
	if (!addr && mailPrivateKeys.size > 0) return;

	// Try keyring cache for specific address. The mail server encrypts new mail to the ML-KEM
	// subkey of a Mail key. A cached copy without that subkey could not open new mail, so it
	// is not trusted as current: KMS is asked.
	if (addr) {
		const cachedArmor = await keyring.loadMailKey(addr);
		if (cachedArmor && (await hasPostQuantumSubkey(cachedArmor))) {
			// A new Map, not a change in place: Svelte does not see `set` on a Map, and a
			// message that is already on screen would keep saying the vault is locked.
			mailPrivateKeys = new Map(mailPrivateKeys).set(addr, await readPrivateKey(cachedArmor));
			return;
		}
	}

	// Fetch ALL keys from KMS and unwrap with Master key
	try {
		const keys = await kmsClient.fetchAllMailKeys();
		// The wraps are bound to the account.
		const owner = accountOwnerOf(privateKey!);
		const loaded = new Map(mailPrivateKeys);
		for (const key of keys) {
			const a = key.email_address.toLowerCase();
			if (loaded.has(a)) continue;
			const armor = await openChildPrivateKey(
				{ root: rootSecret },
				WRAP_PURPOSE.mailKey,
				base64ToUint8(key.encrypted_private_key),
				owner,
				a
			);
			loaded.set(a, await readPrivateKey(armor));
			await keyring.storeMailKey(a, armor);
		}
		// Assigned, so that whatever is on screen is drawn again with the keys (see above).
		mailPrivateKeys = loaded;
		await loadRetiredMailKeys(owner);
	} catch (err) {
		console.error('[vault] Failed to load mail keys from KMS:', err);
		throw new Error('Failed to load mail encryption key. Please log out and log back in.');
	}
}

/**
 * Load the Mail keys the account replaced. A
 * failure is not fatal: current mail still opens; mail from before a replacement does not
 * until the next load.
 */
async function loadRetiredMailKeys(owner: string): Promise<void> {
	if (!rootSecret || !privateKey) return;
	try {
		const retired: PrivateKey[] = [];
		for (const key of await kmsClient.fetchRetiredMailKeys()) {
			const armor = await openChildPrivateKey(
				{ root: rootSecret },
				WRAP_PURPOSE.mailKey,
				base64ToUint8(key.encrypted_private_key),
				owner,
				key.email_address.toLowerCase()
			);
			retired.push(await readPrivateKey(armor));
		}
		retiredMailKeys = retired;
	} catch (err) {
		console.error('[vault] Failed to load replaced mail keys from KMS:', err);
	}
}

/**
 * Remove the login→app handoff cookie from every scope it may have been set in.
 *
 * It carries the raw key that unwraps the master private key and is readable by scripts on
 * any faral.io host, so it is deleted as soon as it has been used rather than left to expire.
 */
function clearSessionKeyCookie(): void {
	try {
		document.cookie = 'faral_sk=; domain=.faral.io; path=/; max-age=0; secure; samesite=lax';
		document.cookie = 'faral_sk=; path=/; max-age=0; samesite=lax';
	} catch {
		// A document without cookie access has nothing to clear.
	}
}

function base64ToUint8(b64: string): Uint8Array {
	const binary = atob(b64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

export const vault = {
	get fingerprint() {
		return fingerprint;
	},
	/** Master private key — root of trust. */
	get privateKey() {
		return privateKey;
	},
	/** The account root secret; null while the vault is locked. */
	get rootSecret() {
		return rootSecret;
	},
	/**
	 * Take the new Mail key of an address after KMS stored it in place of the old one
	 * (mail-key-rollover.ts). The old key stays, for reading only.
	 */
	async replaceMailKey(address: string, armor: string) {
		const a = address.toLowerCase();
		const key = await readPrivateKey(armor);
		const held = mailPrivateKeys.get(a);
		if (held && held.getFingerprint() !== key.getFingerprint())
			retiredMailKeys = [...retiredMailKeys, held];
		mailPrivateKeys = new Map(mailPrivateKeys).set(a, key);
		await keyring.storeMailKey(a, armor);
	},
	/** Read every Mail key again from KMS, when another browser changed one. */
	async reloadMailKeys() {
		mailPrivateKeys = new Map();
		retiredMailKeys = [];
		await loadMailKey();
	},
	/** The Mail keys the account replaced. They open and check older mail; nothing else. */
	get retiredMailKeys(): PrivateKey[] {
		return retiredMailKeys;
	},
	/** The account's Mail keys by address. */
	get mailKeysByAddress(): Map<string, PrivateKey> {
		return mailPrivateKeys;
	},
	/** Content wrapping private key — for AES content key operations. */
	get contentPrivateKey() {
		return contentPrivateKey;
	},
	/** Content wrapping public key — for encrypting new AES content keys. */
	get contentPublicKey() {
		return contentPublicKey;
	},
	/**
	 * The account's primary mail key — the oldest, which is the one for `primary_email`
	 * (KMS returns them `ORDER BY created_at`). Use it to SIGN or to encrypt to yourself:
	 * outbound mail should carry one stable identity.
	 */
	get mailPrivateKey(): PrivateKey | null {
		if (mailPrivateKeys.size === 0) return null;
		return mailPrivateKeys.values().next().value ?? null;
	},

	/**
	 * Every mail key the account holds, for DECRYPTION.
	 *
	 * An address other than the primary one — an alias on a custom domain, say — has its own
	 * keypair, and we publish its public half to WKD, so external senders do encrypt to it.
	 * Decrypting with the primary key alone would fail on exactly that mail. OpenPGP.js
	 * selects the key the message names, so handing it the whole set is both correct and
	 * cheap.
	 */
	get mailPrivateKeys(): PrivateKey[] {
		return [...mailPrivateKeys.values(), ...retiredMailKeys];
	},

	/** Get mail private key for a specific email address (alias support). */
	getMailKey(email: string): PrivateKey | null {
		return mailPrivateKeys.get(email.toLowerCase()) ?? null;
	},

	/** Ensure Master private key is available. */
	async ensureReady(): Promise<boolean> {
		if (privateKey) return true;
		return restoreFromKeyring();
	},

	/** Ensure Content Key is available (lazy-loads from KMS on first call). */
	async ensureContentKey(): Promise<boolean> {
		const ready = await this.ensureReady();
		if (!privateKey) {
			console.error(
				'[vault] ensureContentKey: master key not available (ensureReady=' + ready + ')'
			);
			return false;
		}
		await loadContentKey();
		return !!contentPrivateKey;
	},

	/** Ensure Mail Key is available (lazy-loads all from KMS on first call). */
	async ensureMailKey(email?: string): Promise<boolean> {
		await this.ensureReady();
		if (!privateKey) return false;
		await loadMailKey(email);
		return mailPrivateKeys.size > 0;
	},

	/** Restore vault from keyring + fetch fingerprint from server. */
	async checkStatus() {
		if (!privateKey) {
			await restoreFromKeyring();
		}
		try {
			const status = await vaultApi.getStatus();
			fingerprint = status.fingerprint ?? null;
		} catch {
			fingerprint = null;
		}
	},

	/** Obtain the personal Master key from the login-origin vault broker. */
	async unlockFromLogin(): Promise<boolean> {
		const { requestVaultHandoff } = await import('@faral/keys/handoff');
		const { tokens } = await import('$lib/stores/tokens.svelte.js');
		const token = tokens.sessionToken;
		if (!token) return false;
		const payload = await requestVaultHandoff(token);
		if (!payload || tokens.sessionToken !== token) return false;
		try {
			// The Master key and the root secret. Any other payload is refused.
			const keys = decodeVaultPayload(payload);
			await readMasterKey(keys.masterArmor);
			if (tokens.sessionToken !== token) return false;
			await adopt(keys);
			clearSessionKeyCookie();
			return true;
		} catch (err) {
			console.error('[vault] The keys from the sign-in page were not accepted:', err);
			return false;
		}
	},

	/**
	 * Verify the full session is intact: master key + mail key + content key + KMS reachable.
	 * Returns true if everything is loaded. Returns false if any piece is missing.
	 * Call after OIDC session is confirmed — if false, force a clean logout/re-login.
	 */
	async verifyFullSession(): Promise<boolean> {
		const masterOk = await this.ensureReady();
		if (!masterOk || !privateKey) return false;

		try {
			const [mailOk, contentOk] = await Promise.all([
				this.ensureMailKey(),
				this.ensureContentKey()
			]);
			return mailOk && contentOk;
		} catch {
			return false;
		}
	},

	/** Clear the vault (on logout). */
	async lock() {
		privateKey = null;
		rootSecret?.fill(0);
		rootSecret = null;
		contentPrivateKey = null;
		contentPublicKey = null;
		mailPrivateKeys = new Map();
		retiredMailKeys = [];
		fingerprint = null;
		await nativeDelete('master-key');
		await nativeDelete('root-secret');
		await nativeDelete('content-key');
		await keyring.clear();
		// Drop the Drive node keys unwrapped this session along with everything else.
		const { resetDriveKeys } = await import('./drive-keys.js');
		resetDriveKeys();
		// And the shared mailbox keys that were parsed and kept in memory.
		const { clearSharedMailboxKeys } = await import('./shared-mailbox-crypto.js');
		clearSharedMailboxKeys();
		// And what was checked about resource keys: the next account checks for itself.
		const { resetResourceKeyChecks } = await import('$lib/kms/resource-key-check.js');
		resetResourceKeyChecks();
	}
};

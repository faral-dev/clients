/** Admin holds decrypted keys in memory. Login-origin handoff restores them
 * after sign-in/refresh; password unlock remains available when that session
 * has expired. Organization keys still require their own wrapped-key grant. */

import type { PrivateKey } from 'openpgp';
import { api } from '$lib/api.js';
import { accountOwnerOf, openChildPrivateKey, UNSUPPORTED_ACCOUNT_KEYS } from '@faral/keys/account';
import { isPostQuantumSigningKey } from '@faral/keys/certify';
import { isFaralOnlyKey } from '@faral/keys/post-quantum';
import { WRAP_PURPOSE } from '@faral/keys/wrap';

interface MasterKeyBlob {
	encrypted_private_key: string;
	key_iv: string;
	encryption_salt?: string;
	key_params?: { time: number; mem: number; parallelism: number };
}

/**
 * The KMS routes this vault calls.
 *
 * Every user-scoped KMS route lives under `/keys`; `/kms/org/{id}/admin` is a 404 that surfaces as
 * a failed unlock explaining nothing. A path is a string, so nothing type-checks it — these are
 * pinned by vault-paths.test.ts instead.
 */
export const kmsPaths = {
	master: '/kms/keys/master',
	mail: '/kms/keys/mail',
	contentWrapping: '/kms/keys/content-wrapping',
	orgAdminKey: (tenantId: string) => `/kms/keys/org/${encodeURIComponent(tenantId)}/admin`
};

let masterKey = $state<PrivateKey | null>(null);
// The account root secret; null while the vault is locked.
let rootSecret: Uint8Array | null = null;
let contentKey = $state<PrivateKey | null>(null);
let unlocking = $state(false);
let generation = 0;

function base64ToUint8(b64: string): Uint8Array {
	const binary = atob(b64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/**
 * Read a Master private key. A Master key is a version 6 key that signs with ML-DSA-65 with
 * Ed25519; a key of any other kind in its place is refused, not used.
 */
async function readMasterKey(armor: string): Promise<PrivateKey> {
	const key = await (await import('openpgp')).readPrivateKey({ armoredKey: armor });
	if (!isPostQuantumSigningKey(key)) throw new Error(UNSUPPORTED_ACCOUNT_KEYS);
	return key;
}

/**
 * Open one of this account's own private keys as KMS stores it: a wrap under the account
 * root. A Content key that is not of the kind the account has now (a version 6 key whose only
 * encryption subkey is ML-KEM-768 with X25519) is refused, not used.
 */
async function openOwnKey(
	account: { master: PrivateKey; root: Uint8Array },
	blobBase64: string,
	purpose: 'mail' | 'content',
	address: string
): Promise<PrivateKey> {
	const owner = accountOwnerOf(account.master);
	const blob = base64ToUint8(blobBase64);
	const armor =
		purpose === 'mail'
			? await openChildPrivateKey(account, WRAP_PURPOSE.mailKey, blob, owner, address.toLowerCase())
			: await openChildPrivateKey(account, WRAP_PURPOSE.contentKey, blob, owner);
	if (purpose === 'content' && !(await isFaralOnlyKey(armor)))
		throw new Error(UNSUPPORTED_ACCOUNT_KEYS);
	return (await import('openpgp')).readPrivateKey({ armoredKey: armor });
}

export const vault = {
	get unlocked(): boolean {
		return masterKey !== null;
	},
	get unlocking(): boolean {
		return unlocking;
	},
	/** The Master private key. Null until unlocked. */
	get privateKey(): PrivateKey | null {
		return masterKey;
	},
	/**
	 * What is escrowed to the organization key so the account can be recovered: the Master
	 * key and the root secret. The Master key alone does not open an account.
	 */
	async recoveryPayload(): Promise<string> {
		if (!masterKey || !rootSecret) throw new Error('Unlock your keys first');
		const { encodeVaultPayload } = await import('@faral/keys/account');
		return encodeVaultPayload({ format: 2, masterArmor: masterKey.armor(), root: rootSecret });
	},
	/**
	 * Wrap the account's trust store under its root secret. Null for a locked vault: there
	 * is nothing to wrap with, and the pins stay in the browser.
	 */
	async sealTrustStore(plaintext: Uint8Array): Promise<Uint8Array | null> {
		if (!masterKey || !rootSecret) return null;
		const { accountOwnerOf } = await import('@faral/keys/account');
		const { wrapWithRoot, WRAP_PURPOSE } = await import('@faral/keys/wrap');
		return wrapWithRoot(rootSecret, plaintext, {
			purpose: WRAP_PURPOSE.trustStore,
			owner: accountOwnerOf(masterKey)
		});
	},
	/** Open the account's trust store. Throws when it is not this account's. */
	async openTrustStore(blob: Uint8Array): Promise<Uint8Array> {
		if (!masterKey || !rootSecret) throw new Error('Unlock your keys first');
		const { accountOwnerOf } = await import('@faral/keys/account');
		const { unwrapWithRoot, WRAP_PURPOSE } = await import('@faral/keys/wrap');
		return unwrapWithRoot(rootSecret, blob, {
			purpose: WRAP_PURPOSE.trustStore,
			owner: accountOwnerOf(masterKey)
		});
	},

	async unlockFromLogin(token: string): Promise<boolean> {
		const current = generation;
		unlocking = true;
		try {
			const { requestVaultHandoff } = await import('@faral/keys/handoff');
			const payload = await requestVaultHandoff(token);
			if (!payload || current !== generation) return false;
			// The Master key and the root secret. Any other payload, and a Master key of
			// another kind than an account has, is refused.
			const { decodeVaultPayload } = await import('@faral/keys/account');
			const keys = decodeVaultPayload(payload);
			const key = await readMasterKey(keys.masterArmor);
			if (current !== generation) return false;
			rootSecret = keys.root;
			masterKey = key;
			return true;
		} catch (err) {
			console.error('[vault] The keys from the sign-in page were not accepted:', err);
			return false;
		} finally {
			unlocking = false;
		}
	},

	/**
	 * Derive the key-encryption key from the password and open the Master private key.
	 *
	 * The KDF salt and parameters come from the server with the encrypted blob; they are not
	 * secret (the SRP challenge publishes them to anyone who knows the address), and having
	 * them here is what lets this app unlock without a cross-app key handoff.
	 */
	async unlock(password: string, accountEmail = ''): Promise<void> {
		if (!password) throw new Error('Enter your password.');
		unlocking = true;
		try {
			const blob = await api.get<MasterKeyBlob>(kmsPaths.master);
			if (!blob.encryption_salt || !blob.key_params) {
				throw new Error('This account cannot be unlocked here — sign in to the mail app instead.');
			}

			// The narrow subpath, not the package root: the root re-exports recovery, which
			// pulls in @scure/bip39 for a BIP39 phrase this app never handles.
			const { deriveKey, keyParamsWithFloor } = await import('@faral/keys/passphrase');
			// Server-supplied, so never below the defaults (see keyParamsWithFloor).
			const kek = await deriveKey(
				password,
				base64ToUint8(blob.encryption_salt),
				keyParamsWithFloor(blob.key_params)
			);
			// The blob is bound to the signed-in account.
			const { openAccountKeys } = await import('@faral/keys/account');
			const keys = await openAccountKeys(
				kek,
				base64ToUint8(blob.encrypted_private_key),
				base64ToUint8(blob.key_iv),
				accountEmail
			);

			// Refused when it is not a Master key of the kind an account has.
			const key = await readMasterKey(keys.masterArmor);
			masterKey = key;
			rootSecret = keys.root;
		} catch (err) {
			// A wrong password fails as a decryption error; say the useful thing rather than
			// surfacing "OperationError".
			if (
				err instanceof Error &&
				/decrypt|operation|integrity|could not be opened/i.test(err.message)
			) {
				throw new Error('That password did not unlock your keys.');
			}
			throw err;
		} finally {
			unlocking = false;
		}
	},

	/**
	 * The Content private key, which a calendar or drive resource key is wrapped to.
	 * Loaded on demand once the vault is unlocked.
	 */
	async ensureContentKey(): Promise<PrivateKey> {
		if (contentKey) return contentKey;
		if (!masterKey || !rootSecret) throw new Error('Unlock your keys first.');
		const account = { master: masterKey, root: rootSecret };
		const resp = await api.get<{ encrypted_private_key: string }>(kmsPaths.contentWrapping);
		// Refused when it is not a Content key of the kind an account has (see openOwnKey).
		contentKey = await openOwnKey(account, resp.encrypted_private_key, 'content', '');
		return contentKey;
	},

	/**
	 * The Mail private key for this admin, which a mailbox resource key is wrapped to.
	 * KMS returns every address the account holds; the oldest is the primary.
	 */
	async ensureMailKey(): Promise<PrivateKey> {
		if (!masterKey || !rootSecret) throw new Error('Unlock your keys first.');
		const account = { master: masterKey, root: rootSecret };
		const keys = await api.get<{ email_address: string; encrypted_private_key: string }[]>(
			kmsPaths.mail
		);
		if (!keys.length) throw new Error('This account has no mail key.');
		return openOwnKey(account, keys[0].encrypted_private_key, 'mail', keys[0].email_address);
	},

	/** Forget everything. Called on sign-out and when leaving an admin screen. */
	lock(): void {
		generation++;
		masterKey = null;
		rootSecret?.fill(0);
		rootSecret = null;
		contentKey = null;
	}
};

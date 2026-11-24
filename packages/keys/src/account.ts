/**
 * An account's keys.
 *
 * The account has a root secret (wrap.ts). The password and the recovery phrase each wrap the
 * root; the Master, Mail and Content private keys are wrapped under keys derived from the
 * root. The stored shapes:
 *
 *   encrypted_private_key  = wrap(password key, root)   61 bytes
 *                            || wrap(root, Master private key armor)
 *   key_iv                 = the 12 ASCII bytes "FARALKEYFMT2" (a marker; each wrap has its own IV)
 *   recovery blob          = wrap(phrase key, root)     61 bytes
 *   mail / content keys    = wrap(root, private key armor)
 *
 * This is the only form. An earlier form (the Master key encrypted under the password, and
 * the other keys OpenPGP-encrypted to it) is not read and not written: a blob without the
 * marker is refused. The stored fields still carry the name "key format 2" where the mobile
 * apps and the server read it.
 */

import * as openpgp from 'openpgp';
import { type KeyHierarchy } from './keygen.js';
import { addressOfUserIDs } from './owner-address.js';
import { generateMailKeyPair, generatePostQuantumKeyPair } from './post-quantum.js';
import {
	argon2Hash,
	defaultKeyParams,
	deriveKey,
	generateSalt,
	type KeyParams
} from './passphrase.js';
import { generateRecoveryPhrase } from './recovery.js';
import { fromBase64, toBase64 } from './utils.js';
import {
	generateRootSecret,
	isWrapV2,
	ROOT_SECRET_LENGTH,
	unwrap,
	unwrapWithRoot,
	wrap,
	wrapWithRoot,
	WRAP_PURPOSE,
	type WrapPurpose
} from './wrap.js';

/** `key_iv` of a format 2 account. */
export const FORMAT2_IV_MARKER = new TextEncoder().encode('FARALKEYFMT2');
/** Length of a wrapped root secret: format byte, IV, 32 bytes, tag. */
export const WRAPPED_ROOT_LENGTH = 1 + 12 + ROOT_SECRET_LENGTH + 16;

/** An account's unlocked keys: the Master private key and the root secret. */
export interface AccountKeys {
	format: 2;
	masterArmor: string;
	root: Uint8Array;
}

/** What a client says when it is given account keys in a form it does not read. */
export const UNSUPPORTED_ACCOUNT_KEYS =
	"This account's keys are in a form that Faral no longer reads.";

export type KeyHierarchyV2 = KeyHierarchy & {
	keyFormat: 2;
	rootSecret: Uint8Array;
	/** Proof of the recovery phrase. The server stores its SHA-256 (see deriveRecoveryKeys). */
	recoveryAuth: Uint8Array;
};

/**
 * The two keys a recovery phrase gives in key format 2.
 *
 *   K        = Argon2id(phrase, recovery salt, parameters), 32 bytes
 *   wrap key = HKDF-SHA-256(K, salt = empty, info = "faral/v2/recovery/wrap")   wraps the root
 *   auth     = HKDF-SHA-256(K, salt = empty, info = "faral/v2/recovery/auth")   32 bytes
 *
 * `auth` is what the client shows the server to be given the recovery blob; the server keeps
 * SHA-256(auth). So the blob is only handed to someone who already knows the phrase, and what
 * the server stores gives no way to test a guess that is cheaper than Argon2id — and the phrase
 * has 256 bits of entropy. `auth` and the wrap key come from separate HKDF outputs, so showing
 * one says nothing about the other.
 */
export async function deriveRecoveryKeys(
	phrase: string,
	salt: Uint8Array,
	params: KeyParams
): Promise<{ wrapKey: CryptoKey; auth: Uint8Array }> {
	const k = await argon2Hash(phrase, salt, params);
	const ikm = await crypto.subtle.importKey('raw', new Uint8Array(k), 'HKDF', false, [
		'deriveKey',
		'deriveBits'
	]);
	k.fill(0);
	const hkdf = (info: string) => ({
		name: 'HKDF',
		hash: 'SHA-256',
		salt: new Uint8Array(0),
		info: utf8(info)
	});
	const wrapKey = await crypto.subtle.deriveKey(
		hkdf('faral/v2/recovery/wrap'),
		ikm,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt']
	);
	const auth = new Uint8Array(
		await crypto.subtle.deriveBits(hkdf('faral/v2/recovery/auth'), ikm, 256)
	);
	return { wrapKey, auth };
}

const utf8 = (s: string) => new TextEncoder().encode(s);
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const owner = (email: string) => email.trim().toLowerCase();

/** True when `key_iv` carries the marker of an account key blob. */
export function isFormat2Account(keyIV: Uint8Array | null | undefined): boolean {
	if (!keyIV || keyIV.length !== FORMAT2_IV_MARKER.length) return false;
	return keyIV.every((b, i) => b === FORMAT2_IV_MARKER[i]);
}

/**
 * The account a Master key belongs to: its lower-case email, which is what format 2 wraps are
 * bound to as their owner. Reading it from the key means a client needs nothing but the key.
 *
 * A Master key made at signup has the user ID `master+<email>`. One made in the system-admin
 * portal has the account's address itself. Both give the address.
 */
export function accountOwnerOf(masterKey: openpgp.PrivateKey | openpgp.Key): string {
	const address = addressOfUserIDs(masterKey.getUserIDs());
	if (address) return address;
	throw new Error('Master key has no user ID with an address');
}

/** Wrap one of the account's own private keys (armored) under the root. */
export function wrapOwnPrivateKey(
	root: Uint8Array,
	purpose: WrapPurpose,
	armor: string,
	email: string,
	ref = ''
): Promise<Uint8Array> {
	return wrapWithRoot(root, utf8(armor), { purpose, owner: owner(email), ref });
}

/** Open one of the account's own private keys. Returns the armored key. */
export async function unwrapOwnPrivateKey(
	root: Uint8Array,
	purpose: WrapPurpose,
	blob: Uint8Array,
	email: string,
	ref = ''
): Promise<string> {
	const armor = text(await unwrapWithRoot(root, blob, { purpose, owner: owner(email), ref }));
	if (!armor.includes('BEGIN PGP PRIVATE KEY BLOCK'))
		throw new Error('Wrapped key is not a private key');
	return armor;
}

/** The `encrypted_private_key` and `key_iv` of a format 2 account, for a password-derived key. */
export async function sealAccountKeys(
	passwordKey: CryptoKey,
	root: Uint8Array,
	masterArmor: string,
	email: string
): Promise<{ encryptedMasterKey: Uint8Array; masterKeyIV: Uint8Array }> {
	const wrappedRoot = await wrap(passwordKey, root, {
		purpose: WRAP_PURPOSE.rootPassword,
		owner: owner(email)
	});
	const wrappedMaster = await wrapOwnPrivateKey(root, WRAP_PURPOSE.masterKey, masterArmor, email);
	const out = new Uint8Array(wrappedRoot.length + wrappedMaster.length);
	out.set(wrappedRoot, 0);
	out.set(wrappedMaster, wrappedRoot.length);
	return { encryptedMasterKey: out, masterKeyIV: FORMAT2_IV_MARKER.slice() };
}

/**
 * The recovery parameters to upload for a format 2 account: the KDF parameters, and the hash
 * of the recovery proof as `auth_hash`. The server keeps the hash and gives the recovery blob
 * only to a caller who shows the proof it is the hash of.
 */
export async function recoveryParamsForUpload(
	params: KeyParams,
	auth: Uint8Array
): Promise<KeyParams & { auth_hash: string }> {
	const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(auth)));
	return { ...params, auth_hash: toBase64(hash) };
}

/** The recovery blob of a format 2 account, for the wrap key of deriveRecoveryKeys. */
export function sealRootForRecovery(
	phraseKey: CryptoKey,
	root: Uint8Array,
	email: string
): Promise<Uint8Array> {
	return wrap(phraseKey, root, { purpose: WRAP_PURPOSE.rootRecovery, owner: owner(email) });
}

function splitAccountBlob(blob: Uint8Array): {
	wrappedRoot: Uint8Array;
	wrappedMaster: Uint8Array;
} {
	const wrappedRoot = blob.subarray(0, WRAPPED_ROOT_LENGTH);
	const wrappedMaster = blob.subarray(WRAPPED_ROOT_LENGTH);
	if (
		!isWrapV2(wrappedRoot) ||
		wrappedRoot.length !== WRAPPED_ROOT_LENGTH ||
		!isWrapV2(wrappedMaster)
	) {
		throw new Error('Malformed account key blob');
	}
	return { wrappedRoot, wrappedMaster };
}

async function openWithRoot(
	root: Uint8Array,
	wrappedMaster: Uint8Array,
	email: string
): Promise<AccountKeys> {
	if (root.length !== ROOT_SECRET_LENGTH) throw new Error('Malformed root secret');
	const masterArmor = await unwrapOwnPrivateKey(root, WRAP_PURPOSE.masterKey, wrappedMaster, email);
	return { format: 2, masterArmor, root };
}

/**
 * Open an account's keys with the password-derived key. `email` is the account being signed in
 * to: a blob that belongs to another account does not open. A blob without the marker is
 * refused.
 */
export async function openAccountKeys(
	passwordKey: CryptoKey,
	encryptedMasterKey: Uint8Array,
	keyIV: Uint8Array,
	email: string
): Promise<AccountKeys> {
	if (!isFormat2Account(keyIV)) throw new Error(UNSUPPORTED_ACCOUNT_KEYS);
	const { wrappedRoot, wrappedMaster } = splitAccountBlob(encryptedMasterKey);
	const root = await unwrap(passwordKey, wrappedRoot, {
		purpose: WRAP_PURPOSE.rootPassword,
		owner: owner(email)
	});
	return openWithRoot(root, wrappedMaster, email);
}

/** Open a format 2 account's keys with the wrap key of deriveRecoveryKeys. */
export async function openAccountKeysWithPhrase(
	phraseKey: CryptoKey,
	recoveryBlob: Uint8Array,
	encryptedMasterKey: Uint8Array,
	email: string
): Promise<AccountKeys> {
	const { wrappedMaster } = splitAccountBlob(encryptedMasterKey);
	const root = await unwrap(phraseKey, recoveryBlob, {
		purpose: WRAP_PURPOSE.rootRecovery,
		owner: owner(email)
	});
	return openWithRoot(root, wrappedMaster, email);
}

/**
 * Generate a new account. `rootSecret` stays in the client; registration sends the rest.
 */
export async function generateKeyHierarchyV2(
	name: string,
	email: string,
	password: string
): Promise<KeyHierarchyV2> {
	// The Master key signs the statements that say which keys are this person's. Its signature
	// is ML-DSA-65 with Ed25519, so a quantum computer cannot forge a statement.
	const master = await generatePostQuantumKeyPair(name, `master+${email}`);
	// The Mail key is published: it has a classical subkey for outside senders and an ML-KEM
	// subkey that Faral's own apps and mail server use.
	const mail = await generateMailKeyPair(name, email);
	// Others encrypt shares, chat keys and shared calendar keys to the Content key, and that
	// is stored for years: its only encryption subkey is ML-KEM-768 with X25519.
	const content = await generatePostQuantumKeyPair(name, `content+${email}`);
	const root = generateRootSecret();

	const encryptionSalt = generateSalt();
	const keyParams = defaultKeyParams();
	const passwordKey = await deriveKey(password, encryptionSalt, keyParams);
	const { encryptedMasterKey, masterKeyIV } = await sealAccountKeys(
		passwordKey,
		root,
		master.privateKeyArmor,
		email
	);

	const recoveryPhrase = generateRecoveryPhrase();
	const recoverySalt = generateSalt();
	const recoveryParams = defaultKeyParams();
	const recovery = await deriveRecoveryKeys(recoveryPhrase, recoverySalt, recoveryParams);
	const recoveryBlob = await sealRootForRecovery(recovery.wrapKey, root, email);

	// Proof before commit: a new account that does not open is a lost account. The password
	// key and the phrase key are derived again from what will be uploaded, and both blobs are
	// opened (see prove.ts). The registration is not sent when either fails.
	const { provePasswordSeal, proveRecoveryBlob } = await import('./prove.js');
	await provePasswordSeal({
		password,
		encryptionSalt,
		keyParams,
		encryptedMasterKey,
		keyIV: masterKeyIV,
		email,
		keys: { format: 2, masterArmor: master.privateKeyArmor, root }
	});
	await proveRecoveryBlob({
		phrase: recoveryPhrase,
		salt: recoverySalt,
		params: recoveryParams,
		recoveryBlob,
		email,
		root
	});

	return {
		keyFormat: 2,
		rootSecret: root,
		recoveryAuth: recovery.auth,
		master,
		mail: {
			...mail,
			encryptedPrivateKey: await wrapOwnPrivateKey(
				root,
				WRAP_PURPOSE.mailKey,
				mail.privateKeyArmor,
				email,
				owner(email)
			)
		},
		content: {
			...content,
			encryptedPrivateKey: await wrapOwnPrivateKey(
				root,
				WRAP_PURPOSE.contentKey,
				content.privateKeyArmor,
				email
			)
		},
		encryptedMasterKey,
		masterKeyIV,
		encryptionSalt,
		keyParams,
		recoveryPhrase,
		recoveryBlob,
		recoverySalt,
		recoveryParams
	};
}

/**
 * Open a Mail or Content private key as stored in KMS: a wrap under the account's root. Any
 * other blob is refused: an OpenPGP message is something anyone with a public key could have
 * written.
 */
export async function openChildPrivateKey(
	keys: { root: Uint8Array },
	purpose: WrapPurpose,
	blob: Uint8Array,
	email: string,
	ref = ''
): Promise<string> {
	return unwrapOwnPrivateKey(keys.root, purpose, blob, email, ref);
}

/**
 * What the login origin hands to an app, and what an account escrows to its organization: the
 * Master private key and the root secret, as JSON.
 */
export function encodeVaultPayload(keys: AccountKeys): string {
	return JSON.stringify({ v: 2, root: toBase64(keys.root), master: keys.masterArmor });
}

export function decodeVaultPayload(payload: string): AccountKeys {
	if (!payload.trimStart().startsWith('{')) throw new Error(UNSUPPORTED_ACCOUNT_KEYS);
	const parsed = JSON.parse(payload) as {
		v?: number;
		root?: string;
		master?: string;
	};
	if (parsed.v !== 2 || typeof parsed.master !== 'string' || typeof parsed.root !== 'string') {
		throw new Error('Unknown vault payload');
	}
	const root = fromBase64(parsed.root);
	if (root.length !== ROOT_SECRET_LENGTH) throw new Error('Malformed root secret');
	return { format: 2, masterArmor: parsed.master, root };
}

// --- Operations on an unlocked account ---

/**
 * The master blob for a new password: what a password change uploads as `encrypted_private_key`
 * and `key_iv`. It re-wraps the root and leaves every other key as it is.
 */
export function sealForPassword(
	keys: AccountKeys,
	passwordKey: CryptoKey,
	email: string
): Promise<{ encryptedMasterKey: Uint8Array; masterKeyIV: Uint8Array }> {
	return sealAccountKeys(passwordKey, keys.root, keys.masterArmor, email);
}

/** A new recovery phrase for an unlocked account, and the blob, salt and parameters to upload. */
export async function newRecoveryPhrase(
	keys: AccountKeys,
	email: string
): Promise<{
	newPhrase: string;
	newBlob: Uint8Array;
	newSalt: Uint8Array;
	newParams: KeyParams;
	newAuth: Uint8Array;
}> {
	const newPhrase = generateRecoveryPhrase();
	const newSalt = generateSalt();
	const newParams = defaultKeyParams();
	const { wrapKey, auth } = await deriveRecoveryKeys(newPhrase, newSalt, newParams);
	return {
		newPhrase,
		newBlob: await sealRootForRecovery(wrapKey, keys.root, email),
		newSalt,
		newParams,
		newAuth: auth
	};
}

/** Wrap a new Mail private key (for an added address) under the root, for storage in KMS. */
export function wrapNewMailKey(
	keys: AccountKeys,
	mailPrivateKeyArmor: string,
	email: string,
	address: string
): Promise<Uint8Array> {
	return wrapOwnPrivateKey(
		keys.root,
		WRAP_PURPOSE.mailKey,
		mailPrivateKeyArmor,
		email,
		address.trim().toLowerCase()
	);
}

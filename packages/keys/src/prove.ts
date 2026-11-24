/**
 * Proof before commit: a client shows that a new wrapped key opens before it sends it
 * (docs/designs/key-history-and-rollback.md, "A client check before the server accepts a new
 * wrap").
 *
 * A wrapped key that does not open is lost data: the server cannot open it, and after the
 * write the client holds nothing else. So each check here does what the NEXT reader will do,
 * from the values that are about to be uploaded and nothing else, and compares the result
 * with the key that is in hand. A check that fails throws KeyWriteError; the caller sends
 * nothing.
 */

import { deriveRecoveryKeys, openAccountKeys, type AccountKeys } from './account.js';
import { deriveKey, type KeyParams } from './passphrase.js';
import { unwrap, WRAP_PURPOSE } from './wrap.js';

/** A new wrapped key did not open. Nothing was sent. */
export class KeyWriteError extends Error {
	constructor(what: string) {
		super(
			`${what} could not be checked, so nothing was changed. Try again; if this keeps happening, contact support.`
		);
		this.name = 'KeyWriteError';
	}
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	if (a.length !== b.length) return false;
	let diff = 0;
	for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
	return diff === 0;
}

/**
 * Show that the account opens at the next sign-in with `password`.
 *
 * The password key is derived again, from the salt and the parameters that will be uploaded,
 * and the blob that will be uploaded is opened with it. A blob sealed under a key from other
 * values (another salt, other parameters, another password field) fails here and not at the
 * next sign-in, when nothing could be done about it.
 */
export async function provePasswordSeal(o: {
	password: string;
	encryptionSalt: Uint8Array;
	keyParams: KeyParams;
	encryptedMasterKey: Uint8Array;
	keyIV: Uint8Array;
	email: string;
	/** The keys that are open now. */
	keys: AccountKeys;
}): Promise<void> {
	const fail = new KeyWriteError('Your new password');
	let opened: AccountKeys;
	try {
		const key = await deriveKey(o.password, o.encryptionSalt, o.keyParams);
		opened = await openAccountKeys(key, o.encryptedMasterKey, o.keyIV, o.email);
	} catch {
		throw fail;
	}
	if (opened.masterArmor !== o.keys.masterArmor || !sameBytes(opened.root, o.keys.root)) throw fail;
	opened.root.fill(0);
}

/**
 * Show that a format 2 recovery blob opens with the phrase that the user is about to be
 * shown, from the salt and the parameters that will be uploaded, and gives this account's
 * root.
 */
export async function proveRecoveryBlob(o: {
	phrase: string;
	salt: Uint8Array;
	params: KeyParams;
	recoveryBlob: Uint8Array;
	email: string;
	root: Uint8Array;
}): Promise<void> {
	const fail = new KeyWriteError('Your new recovery phrase');
	let root: Uint8Array;
	try {
		const { wrapKey } = await deriveRecoveryKeys(o.phrase, o.salt, o.params);
		root = await unwrap(wrapKey, o.recoveryBlob, {
			purpose: WRAP_PURPOSE.rootRecovery,
			owner: o.email.trim().toLowerCase()
		});
	} catch {
		throw fail;
	}
	const same = sameBytes(root, o.root);
	root.fill(0);
	if (!same) throw fail;
}

import { translate as faralTranslate } from '@faral/i18n';
/**
 * Recovering an account with its recovery phrase.
 *
 * The phrase never leaves the browser. From it the client derives a proof it shows the server,
 * and a key that opens the account's root secret (@faral/keys account.ts, deriveRecoveryKeys).
 * The server gives the recovery blob only for the proof, and accepts a new password only with
 * the one-time token it returns then.
 *
 *   1. start     → the recovery salt and KDF parameters
 *   2. open      → for the proof: the recovery blob, the account key blob, a token
 *   3. the client opens the root secret and the Master key, and wraps the root under the new
 *      password — nothing else about the account changes
 *   4. complete  → the new SRP verifier and password blob, with the token
 *
 * The recovery phrase stays valid afterwards.
 */

import { computeVerifier } from '@faral/keys/srp';
import {
	deriveRecoveryKeys,
	isFormat2Account,
	openAccountKeysWithPhrase,
	sealAccountKeys
} from '@faral/keys/account';
import {
	defaultKeyParams,
	deriveKey,
	generateSalt,
	keyParamsWithFloor,
	srpSecret,
	type KeyParams
} from '@faral/keys/passphrase';
import { detectPhraseFormat } from '@faral/keys/recovery';
import { fromBase64, toBase64 } from '@faral/keys/utils';
import { api } from './api/client.js';

export interface RecoveryStartResponse {
	recovery_salt: string;
	recovery_params?: Partial<KeyParams>;
}

export interface RecoveryOpenResponse {
	recovery_blob: string;
	encrypted_private_key: string;
	key_iv: string;
	recovery_token: string;
}

/** The phrase as typed, reduced to lower-case words separated by single spaces. */
export function normalizeRecoveryPhrase(phrase: string): string {
	return phrase.trim().toLowerCase().split(/\s+/).filter(Boolean).join(' ');
}

/** Why the form cannot be submitted, or '' when it can. */
export function recoveryFormError(
	email: string,
	phrase: string,
	password: string,
	confirm: string
): string {
	if (!email.trim() || !email.includes('@')) return faralTranslate('helper.7f171fde372c03a3');
	if (detectPhraseFormat(normalizeRecoveryPhrase(phrase)) !== 'bip39-24') {
		return faralTranslate('helper.ba2f3e2350a8eed9');
	}
	if (password.length < 8) return faralTranslate('helper.679c61cb07534e1e');
	if (password !== confirm) return faralTranslate('helper.f3f5591d558647b5');
	return '';
}

const PHRASE_REFUSED =
	'That recovery phrase does not open this account. Check the address and every word.';

/**
 * Recover the account and set a new password. Throws an Error whose message can be shown to
 * the user. `onStatus` reports progress, since the two key derivations take a few seconds.
 */
export async function recoverAccount(
	input: { email: string; phrase: string; newPassword: string },
	onStatus: (status: string) => void = () => {}
): Promise<void> {
	const email = input.email.trim().toLowerCase();
	const phrase = normalizeRecoveryPhrase(input.phrase);

	onStatus(faralTranslate('helper.f4a967e1222fe016'));
	const start = await api.post<RecoveryStartResponse>('/auth/recovery/start', { email });
	// Server-supplied parameters are never taken below the defaults.
	const recovery = await deriveRecoveryKeys(
		phrase,
		fromBase64(start.recovery_salt),
		keyParamsWithFloor(start.recovery_params)
	);

	let opened: RecoveryOpenResponse;
	try {
		opened = await api.post<RecoveryOpenResponse>('/auth/recovery/open', {
			email,
			auth: toBase64(recovery.auth)
		});
	} catch (err) {
		if ((err as { status?: number }).status === 403) throw new Error(PHRASE_REFUSED);
		throw err;
	}

	if (!isFormat2Account(fromBase64(opened.key_iv))) {
		throw new Error('This account cannot be recovered with a recovery phrase.');
	}
	let keys;
	try {
		keys = await openAccountKeysWithPhrase(
			recovery.wrapKey,
			fromBase64(opened.recovery_blob),
			fromBase64(opened.encrypted_private_key),
			email
		);
	} catch {
		// The server accepted the proof but the blob does not open: it is not this account's.
		throw new Error('The recovery data for this account could not be opened. Contact support.');
	}

	onStatus(faralTranslate('helper.977c94748a55bba8'));
	const srpSalt = generateSalt();
	const encryptionSalt = generateSalt();
	const keyParams = defaultKeyParams();
	const [x, passwordKey] = await Promise.all([
		srpSecret(input.newPassword, srpSalt),
		deriveKey(input.newPassword, encryptionSalt, keyParams)
	]);
	const sealed = await sealAccountKeys(passwordKey, keys.root, keys.masterArmor, email);
	// Proof before commit: the account must open with the new password, from the values that
	// are sent below. A recovery that ends in a blob nobody can open would be the last one.
	const { provePasswordSeal } = await import('@faral/keys/prove');
	try {
		await provePasswordSeal({
			password: input.newPassword,
			encryptionSalt,
			keyParams,
			encryptedMasterKey: sealed.encryptedMasterKey,
			keyIV: sealed.masterKeyIV,
			email,
			keys
		});
	} finally {
		keys.root.fill(0);
	}

	try {
		await api.post('/auth/recovery/complete', {
			email,
			recovery_token: opened.recovery_token,
			srp_verifier: toBase64(computeVerifier(x)),
			srp_salt: toBase64(srpSalt),
			encryption_salt: toBase64(encryptionSalt),
			encrypted_private_key: toBase64(sealed.encryptedMasterKey),
			key_iv: toBase64(sealed.masterKeyIV),
			key_params: keyParams
		});
	} catch (err) {
		if ((err as { status?: number }).status === 403)
			throw new Error('This took too long. Start the recovery again.');
		throw err;
	}
}

import argon2 from 'argon2-browser/dist/argon2-bundled.min.js';

const ARGON2_DEFAULTS = {
	time: 3,
	mem: 65536,
	parallelism: 1,
	hashLen: 32,
	type: 2 // Argon2id
} as const;

export type KeyParams = {
	time: number;
	mem: number;
	parallelism: number;
};

export function defaultKeyParams(): KeyParams {
	return {
		time: ARGON2_DEFAULTS.time,
		mem: ARGON2_DEFAULTS.mem,
		parallelism: ARGON2_DEFAULTS.parallelism
	};
}

/**
 * The KDF parameters to unlock with, given what the server returned. The server stores them, so
 * it can also return weak ones: a parameter below the default is raised to it, which makes a
 * weakened Master-key blob fail to open rather than open with a cheap derivation. Every account
 * is created with the defaults, so no legitimate account is affected. A value that is not a
 * whole number counts as absent.
 */
export function keyParamsWithFloor(served?: Partial<KeyParams> | null): KeyParams {
	const floor = defaultKeyParams();
	// The server can also return huge values, which would hang the tab or exhaust its memory
	// before the derivation fails. A value above the limit is refused, not lowered: a lowered
	// value would derive another key and report a wrong password.
	const at = (v: unknown, min: number, max: number, name: string) => {
		if (typeof v !== 'number' || !Number.isInteger(v) || v <= min) return min;
		if (v > max)
			throw new Error(
				`The server sent key settings that are out of range (${name}). Your keys were not opened.`
			);
		return v;
	};
	return {
		time: at(served?.time, floor.time, KEY_PARAMS_MAX.time, 'time'),
		mem: at(served?.mem, floor.mem, KEY_PARAMS_MAX.mem, 'memory'),
		parallelism: at(
			served?.parallelism,
			floor.parallelism,
			KEY_PARAMS_MAX.parallelism,
			'parallelism'
		)
	};
}

/** The most the client derives with: 16 passes, 1 GiB (in KiB), 8 lanes. */
export const KEY_PARAMS_MAX: KeyParams = { time: 16, mem: 1024 * 1024, parallelism: 8 };

export function generateSalt(): Uint8Array {
	return crypto.getRandomValues(new Uint8Array(16));
}

/** Argon2id → raw 32 bytes. */
export async function argon2Hash(
	passphrase: string,
	salt: Uint8Array,
	params: KeyParams = defaultKeyParams()
): Promise<Uint8Array> {
	const result = await argon2.hash({
		pass: passphrase,
		salt,
		time: params.time,
		mem: params.mem,
		parallelism: params.parallelism,
		hashLen: ARGON2_DEFAULTS.hashLen,
		type: ARGON2_DEFAULTS.type
	});
	return new Uint8Array(result.hash);
}

/**
 * The SRP private value x for a password: Argon2id over the SRP salt, always with the default
 * parameters. They are fixed, not taken from the server, because the client sends g^x back to
 * it: a server that could name cheap parameters would get a cheap way to test password guesses.
 */
export function srpSecret(password: string, srpSalt: Uint8Array): Promise<Uint8Array> {
	return argon2Hash(password, srpSalt, defaultKeyParams());
}

/** Derive an AES-GCM CryptoKey (encrypt+decrypt) from a passphrase via Argon2id. */
export async function deriveKey(
	passphrase: string,
	salt: Uint8Array,
	params: KeyParams = defaultKeyParams()
): Promise<CryptoKey> {
	const hash = await argon2Hash(passphrase, salt, params);
	return crypto.subtle.importKey(
		'raw',
		hash.buffer.slice(0) as ArrayBuffer,
		{ name: 'AES-GCM' },
		false,
		['encrypt', 'decrypt']
	);
}

export async function encryptAESGCM(
	key: CryptoKey,
	plaintext: Uint8Array
): Promise<{ ciphertext: Uint8Array; iv: Uint8Array }> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ciphertext = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv },
			key,
			plaintext.buffer.slice(0) as ArrayBuffer
		)
	);
	return { ciphertext, iv };
}

export async function decryptAESGCM(
	key: CryptoKey,
	ciphertext: Uint8Array,
	iv: Uint8Array
): Promise<Uint8Array> {
	const plaintext = await crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv: iv.buffer.slice(0) as ArrayBuffer },
		key,
		ciphertext.buffer.slice(0) as ArrayBuffer
	);
	return new Uint8Array(plaintext);
}

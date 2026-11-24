/**
 * Portal encryption using PBKDF2 + AES-256-GCM (pure WebCrypto, no dependencies).
 *
 * The passphrase NEVER leaves the browser. Only the encrypted blob, salt, and IV
 * are sent to the server. The recipient derives the same key from the passphrase
 * and decrypts client-side.
 */

const PBKDF2_ITERATIONS = 600_000;
const SALT_BYTES = 32;
const IV_BYTES = 12; // AES-GCM standard nonce

async function deriveKey(passphrase: string, salt: Uint8Array): Promise<CryptoKey> {
	const enc = new TextEncoder();
	const keyMaterial = await crypto.subtle.importKey(
		'raw',
		enc.encode(passphrase),
		'PBKDF2',
		false,
		['deriveKey']
	);
	return crypto.subtle.deriveKey(
		{ name: 'PBKDF2', salt: salt as BufferSource, iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
		keyMaterial,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt']
	);
}

export interface PortalEncryptResult {
	/** Base64-encoded ciphertext */
	ciphertext: string;
	/** Base64-encoded PBKDF2 salt */
	salt: string;
	/** Base64-encoded AES-GCM IV */
	iv: string;
}

/**
 * Encrypt plaintext for a portal recipient.
 * - New portal: generates random salt + IV.
 * - Existing portal: reuses the given salt, generates only a new IV.
 *   (AES-GCM requires unique nonces per encryption, but the same derived key is fine.)
 */
export async function encryptForPortal(
	plaintext: string,
	passphrase: string,
	existingSaltB64?: string
): Promise<PortalEncryptResult> {
	const salt = existingSaltB64
		? base64ToBuf(existingSaltB64)
		: crypto.getRandomValues(new Uint8Array(SALT_BYTES));
	const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
	const key = await deriveKey(passphrase, salt);

	const enc = new TextEncoder();
	const cipherBuf = await crypto.subtle.encrypt(
		{ name: 'AES-GCM', iv },
		key,
		enc.encode(plaintext)
	);

	return {
		ciphertext: bufToBase64(new Uint8Array(cipherBuf)),
		salt: bufToBase64(salt),
		iv: bufToBase64(iv)
	};
}

/**
 * Decrypt a portal message client-side.
 * Derives the same AES-256 key from passphrase + salt, decrypts with AES-GCM.
 * Throws on wrong passphrase (AES-GCM auth tag check fails).
 */
export async function decryptFromPortal(
	ciphertextB64: string,
	passphrase: string,
	saltB64: string,
	ivB64: string
): Promise<string> {
	const salt = base64ToBuf(saltB64);
	const iv = base64ToBuf(ivB64);
	const ciphertext = base64ToBuf(ciphertextB64);
	const key = await deriveKey(passphrase, salt);

	const plainBuf = await crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv: iv as BufferSource },
		key,
		ciphertext as BufferSource
	);
	return new TextDecoder().decode(plainBuf);
}

function bufToBase64(buf: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < buf.length; i++) binary += String.fromCharCode(buf[i]);
	return btoa(binary);
}

function base64ToBuf(b64: string): Uint8Array {
	const binary = atob(b64);
	const buf = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) buf[i] = binary.charCodeAt(i);
	return buf;
}

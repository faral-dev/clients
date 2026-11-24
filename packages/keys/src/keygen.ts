import * as openpgp from 'openpgp';
import { generatePostQuantumKeyPair } from './post-quantum.js';
import { type KeyParams } from './passphrase.js';

export type GeneratedKeypair = {
	publicKeyArmor: string;
	privateKeyArmor: string;
	fingerprint: string;
};

/** The keys and blobs of a new account (see generateKeyHierarchyV2 in account.ts). */
export type KeyHierarchy = {
	// Master key (never leaves the client unencrypted).
	master: GeneratedKeypair;
	// Mail key — per-address, PGP/MIME, published to WKD.
	mail: GeneratedKeypair & { encryptedPrivateKey: Uint8Array };
	// Content key — wraps AES content keys, never published.
	content: GeneratedKeypair & { encryptedPrivateKey: Uint8Array };

	// The account root wrapped under the password, and the Master key wrapped under the root.
	encryptedMasterKey: Uint8Array;
	masterKeyIV: Uint8Array;
	encryptionSalt: Uint8Array;
	keyParams: KeyParams;

	// Recovery material: the account root wrapped under the recovery phrase.
	recoveryPhrase: string;
	recoveryBlob: Uint8Array;
	recoverySalt: Uint8Array;
	recoveryParams: KeyParams;
};

/**
 * Generate an organization key: a version 6 key that signs with ML-DSA-65 with Ed25519 and
 * whose only encryption subkey is ML-KEM-768 with X25519 (RFC 9980).
 *
 * A member's Master key, and every shared key, is encrypted to the organization key and that
 * ciphertext is stored for years. There is deliberately no classical encryption subkey: a
 * client that cannot do ML-KEM fails with an error, and cannot fall back to a weaker key
 * without anyone noticing. The organization key is never published, so no outside software
 * has to read it.
 */
export async function generateOrgKeyPair(name: string, email: string): Promise<GeneratedKeypair> {
	return generatePostQuantumKeyPair(name, email);
}

export {
	generatePostQuantumKeyPair,
	hasPostQuantumSubkey,
	isPostQuantumKey,
	postQuantumPublicKey
} from './post-quantum.js';

/**
 * OpenPGP-encrypt an armored private key to a public key. The join page and the system-admin
 * console use it to give the organization its recovery copy of a new account's keys.
 */
export async function encryptChildKey(
	masterPublicKeyArmor: string,
	childPrivateKeyArmor: string
): Promise<Uint8Array> {
	const publicKey = await openpgp.readKey({ armoredKey: masterPublicKeyArmor });
	const message = await openpgp.createMessage({ text: childPrivateKeyArmor });
	const encrypted = (await openpgp.encrypt({
		message,
		encryptionKeys: publicKey,
		format: 'armored'
	})) as string;
	return new TextEncoder().encode(encrypted);
}

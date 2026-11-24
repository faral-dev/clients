// Re-export of the canonical passphrase helpers from @faral/keys.
// Historical imports `$lib/vault/passphrase.js` resolve through this shim.
export {
	defaultKeyParams,
	generateSalt,
	argon2Hash,
	srpSecret,
	deriveKey,
	encryptAESGCM,
	decryptAESGCM,
	type KeyParams
} from '@faral/keys';

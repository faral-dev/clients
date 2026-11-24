// Re-export of the canonical passphrase helpers from @faral/keys.
export {
	defaultKeyParams,
	keyParamsWithFloor,
	generateSalt,
	argon2Hash,
	deriveKey,
	encryptAESGCM,
	decryptAESGCM,
	type KeyParams
} from '@faral/keys';

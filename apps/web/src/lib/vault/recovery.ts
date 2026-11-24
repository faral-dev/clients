// Re-export of the canonical recovery helpers from @faral/keys.
// Historical imports `$lib/vault/recovery.js` resolve through this shim.
export {
	generateRecoveryPhrase,
	detectPhraseFormat,
	isValidRecoveryPhrase,
	type RecoveryPhraseFormat
} from '@faral/keys';

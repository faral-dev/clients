import { generateMnemonic, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { LEGACY_6WORD_WORDLIST } from './legacy.js';

export type RecoveryPhraseFormat = 'bip39-24' | 'legacy-6';

/**
 * Generate a fresh BIP39 24-word recovery phrase (256 bits of entropy).
 * This is the only format produced by the current codebase. 6-word phrases
 * are only supported for decrypting pre-existing recovery blobs.
 *
 * Uses @scure/bip39 (browser-native, zero deps) rather than `bip39@3` which
 * requires a Node `Buffer` polyfill.
 */
export function generateRecoveryPhrase(): string {
	return generateMnemonic(wordlist, 256);
}

/**
 * Detect which recovery-phrase format a user entered, based on word count
 * and wordlist membership. Returns null for anything that doesn't match a
 * supported shape — caller should surface a user-friendly error.
 */
export function detectPhraseFormat(phrase: string): RecoveryPhraseFormat | null {
	const normalized = phrase.trim().toLowerCase();
	if (!normalized) return null;

	// Legacy 6-word is hyphen-separated; BIP39 is space-separated.
	const legacyWords = normalized.split('-').filter(Boolean);
	if (legacyWords.length === 6 && legacyWords.every((w) => LEGACY_6WORD_WORDLIST.has(w))) {
		return 'legacy-6';
	}

	const bipWords = normalized.split(/\s+/).filter(Boolean);
	if (bipWords.length === 24 && validateMnemonic(bipWords.join(' '), wordlist)) {
		return 'bip39-24';
	}
	return null;
}

/** True if the phrase validates as a BIP39 24-word or legacy 6-word. */
export function isValidRecoveryPhrase(phrase: string): boolean {
	return detectPhraseFormat(phrase) !== null;
}

/**
 * A passphrase for a Drive link: six words from the BIP39 English list, about 66 bits. Generated,
 * never typed by the sharer, so it is never a password reused elsewhere, and online guessing
 * against the link's lockout is hopeless. Each word is a uniform pick: 2048 divides 65536.
 */
export function generateLinkPassphrase(words = 6): string {
	const picks = crypto.getRandomValues(new Uint16Array(words));
	return Array.from(picks, (n) => wordlist[n & 2047]).join(' ');
}

/** Normalize a typed link passphrase: lower case, single spaces, no surrounding whitespace. */
export function normalizeLinkPassphrase(phrase: string): string {
	return phrase
		.trim()
		.toLowerCase()
		.split(/[\s-]+/)
		.filter(Boolean)
		.join(' ');
}

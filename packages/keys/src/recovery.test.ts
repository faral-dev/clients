import { describe, it, expect } from 'vitest';
import {
	generateRecoveryPhrase,
	detectPhraseFormat,
	isValidRecoveryPhrase,
	generateLinkPassphrase,
	normalizeLinkPassphrase
} from './recovery.js';
import { LEGACY_6WORD_WORDLIST } from './legacy.js';

describe('generateRecoveryPhrase', () => {
	it('always produces a 24-word BIP39 phrase', () => {
		for (let i = 0; i < 5; i++) {
			const phrase = generateRecoveryPhrase();
			expect(phrase.split(/\s+/)).toHaveLength(24);
			expect(detectPhraseFormat(phrase)).toBe('bip39-24');
		}
	});

	it('produces different phrases each call (random)', () => {
		const a = generateRecoveryPhrase();
		const b = generateRecoveryPhrase();
		expect(a).not.toBe(b);
	});
});

describe('detectPhraseFormat', () => {
	it('recognizes a valid BIP39 24-word phrase', () => {
		const phrase = generateRecoveryPhrase();
		expect(detectPhraseFormat(phrase)).toBe('bip39-24');
	});

	it('recognizes a valid legacy 6-word phrase', () => {
		const words = Array.from(LEGACY_6WORD_WORDLIST).slice(0, 6);
		const phrase = words.join('-');
		expect(detectPhraseFormat(phrase)).toBe('legacy-6');
	});

	it('handles leading/trailing whitespace and mixed case', () => {
		const words = Array.from(LEGACY_6WORD_WORDLIST)
			.slice(0, 6)
			.map((w) => w.toUpperCase());
		const phrase = '   ' + words.join('-') + '  ';
		expect(detectPhraseFormat(phrase)).toBe('legacy-6');
	});

	it('rejects empty input', () => {
		expect(detectPhraseFormat('')).toBeNull();
		expect(detectPhraseFormat('   ')).toBeNull();
	});

	it('rejects a 12-word phrase', () => {
		const phrase = 'abandon '.repeat(12).trim();
		expect(detectPhraseFormat(phrase)).toBeNull();
	});

	it('rejects a 6-word string containing out-of-list words', () => {
		const phrase = 'abandon-ability-notinlist-above-absent-absorb';
		expect(detectPhraseFormat(phrase)).toBeNull();
	});

	it('rejects a 24-word string that fails BIP39 checksum', () => {
		// 24 copies of "abandon" is an invalid BIP39 mnemonic (checksum fails).
		const phrase = 'abandon '.repeat(24).trim();
		expect(detectPhraseFormat(phrase)).toBeNull();
	});
});

describe('isValidRecoveryPhrase', () => {
	it('returns true for a generated phrase', () => {
		expect(isValidRecoveryPhrase(generateRecoveryPhrase())).toBe(true);
	});
	it('returns false for garbage', () => {
		expect(isValidRecoveryPhrase('this is not a recovery phrase')).toBe(false);
	});
});

describe('generateLinkPassphrase', () => {
	it('picks six words from the BIP39 list, differently each time', async () => {
		const { wordlist } = await import('@scure/bip39/wordlists/english.js');
		const known = new Set(wordlist);
		const a = generateLinkPassphrase();
		expect(a.split(' ')).toHaveLength(6);
		for (const w of a.split(' ')) expect(known.has(w)).toBe(true);
		expect(generateLinkPassphrase()).not.toBe(a);
		expect(generateLinkPassphrase(3).split(' ')).toHaveLength(3);
	});

	it('normalizes what someone types back', () => {
		expect(normalizeLinkPassphrase('  Apple   BANANA-cherry ')).toBe('apple banana cherry');
		expect(normalizeLinkPassphrase('')).toBe('');
	});
});

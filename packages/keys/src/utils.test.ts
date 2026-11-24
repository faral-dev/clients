import { describe, it, expect } from 'vitest';
import { toBase64, fromBase64, concatIVCiphertext, splitIVCiphertext } from './utils.js';

describe('base64 round-trip', () => {
	it('encodes and decodes arbitrary bytes', () => {
		const bytes = new Uint8Array([0, 1, 2, 255, 128, 64]);
		const encoded = toBase64(bytes);
		const decoded = fromBase64(encoded);
		expect(Array.from(decoded)).toEqual(Array.from(bytes));
	});

	it('handles empty input', () => {
		expect(toBase64(new Uint8Array())).toBe('');
		expect(fromBase64('')).toHaveLength(0);
	});
});

describe('concat/split IV + ciphertext', () => {
	it('round-trips correctly with default 12-byte IV', () => {
		const iv = new Uint8Array(12).fill(7);
		const ct = new Uint8Array([10, 20, 30, 40, 50]);
		const blob = concatIVCiphertext(iv, ct);
		expect(blob).toHaveLength(17);

		const split = splitIVCiphertext(blob);
		expect(Array.from(split.iv)).toEqual(Array.from(iv));
		expect(Array.from(split.ciphertext)).toEqual(Array.from(ct));
	});

	it('accepts a custom IV length', () => {
		const iv = new Uint8Array(16).fill(3);
		const ct = new Uint8Array([1, 2, 3]);
		const blob = concatIVCiphertext(iv, ct);
		const split = splitIVCiphertext(blob, 16);
		expect(split.iv).toHaveLength(16);
		expect(Array.from(split.ciphertext)).toEqual(Array.from(ct));
	});
});

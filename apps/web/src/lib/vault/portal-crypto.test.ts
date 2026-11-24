import { describe, expect, it } from 'vitest';
import { decryptFromPortal, encryptForPortal } from './portal-crypto.js';

// The secure-message portal: the sender encrypts with a passphrase they share out of band; the
// recipient decrypts in the browser. Only ciphertext, salt and IV ever reach the server.

const b64len = (b64: string) => atob(b64).length;

describe('portal crypto', () => {
	it('round-trips a message with the right passphrase', async () => {
		const enc = await encryptForPortal('Contract attached — sign by Friday 🖊️', 'correct horse');
		expect(await decryptFromPortal(enc.ciphertext, 'correct horse', enc.salt, enc.iv)).toBe(
			'Contract attached — sign by Friday 🖊️'
		);
	});

	it('a new portal gets a 32-byte salt and a 12-byte IV; the ciphertext carries a 16-byte tag', async () => {
		const enc = await encryptForPortal('hello', 'pw');
		expect(b64len(enc.salt)).toBe(32);
		expect(b64len(enc.iv)).toBe(12);
		expect(b64len(enc.ciphertext)).toBe(5 + 16);
	});

	it('the ciphertext does not contain the plaintext or the passphrase', async () => {
		const enc = await encryptForPortal('top secret plan', 'hunter2');
		const raw = atob(enc.ciphertext);
		expect(raw).not.toContain('top secret');
		expect(JSON.stringify(enc)).not.toContain('hunter2');
	});

	it('a wrong passphrase fails instead of returning garbage', async () => {
		const enc = await encryptForPortal('hello', 'right');
		await expect(decryptFromPortal(enc.ciphertext, 'wrong', enc.salt, enc.iv)).rejects.toThrow();
	});

	it('a tampered ciphertext fails authentication', async () => {
		const enc = await encryptForPortal('pay 100 EUR', 'pw');
		const bytes = Uint8Array.from(atob(enc.ciphertext), (c) => c.charCodeAt(0));
		bytes[0] ^= 0x01;
		const tampered = btoa(String.fromCharCode(...bytes));
		await expect(decryptFromPortal(tampered, 'pw', enc.salt, enc.iv)).rejects.toThrow();
	});

	it('later messages in a portal reuse its salt but never an IV', async () => {
		const first = await encryptForPortal('one', 'pw');
		const second = await encryptForPortal('two', 'pw', first.salt);

		expect(second.salt).toBe(first.salt);
		expect(second.iv).not.toBe(first.iv);
		expect(await decryptFromPortal(second.ciphertext, 'pw', first.salt, second.iv)).toBe('two');
		// Each message must be opened with its own IV.
		await expect(
			decryptFromPortal(second.ciphertext, 'pw', first.salt, first.iv)
		).rejects.toThrow();
	});

	it('encrypting the same text twice gives different ciphertexts', async () => {
		const a = await encryptForPortal('same', 'pw');
		const b = await encryptForPortal('same', 'pw', a.salt);
		expect(a.ciphertext).not.toBe(b.ciphertext);
	});
});

import { describe, it, expect } from 'vitest';

// Test the AES-GCM encrypt/decrypt helpers using Web Crypto API directly,
// since argon2-browser requires WASM which isn't available in Node test env.

describe('AES-GCM round-trip (Web Crypto)', () => {
	async function makeKey(): Promise<CryptoKey> {
		return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
			'encrypt',
			'decrypt'
		]);
	}

	it('encrypts and decrypts correctly', async () => {
		const key = await makeKey();
		const iv = crypto.getRandomValues(new Uint8Array(12));
		const plaintext = new TextEncoder().encode('hello vault');

		const ciphertext = new Uint8Array(
			await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext)
		);

		const decrypted = new Uint8Array(
			await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext)
		);

		expect(new TextDecoder().decode(decrypted)).toBe('hello vault');
	});

	it('fails with wrong key', async () => {
		const key1 = await makeKey();
		const key2 = await makeKey();
		const iv = crypto.getRandomValues(new Uint8Array(12));
		const plaintext = new TextEncoder().encode('secret');

		const ciphertext = new Uint8Array(
			await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key1, plaintext)
		);

		await expect(
			crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key2, ciphertext)
		).rejects.toThrow();
	});

	it('fails with wrong IV', async () => {
		const key = await makeKey();
		const iv1 = crypto.getRandomValues(new Uint8Array(12));
		const iv2 = crypto.getRandomValues(new Uint8Array(12));
		const plaintext = new TextEncoder().encode('secret');

		const ciphertext = new Uint8Array(
			await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv1 }, key, plaintext)
		);

		await expect(
			crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv2 }, key, ciphertext)
		).rejects.toThrow();
	});
});

// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	key: null as CryptoKey | null,
	keyAvailable: true
}));

// The contacts key, held in memory here; content-crypto.ts has its own tests.
vi.mock('$lib/kms/content-crypto.js', () => {
	const need = async () => {
		if (!h.keyAvailable) throw new Error('Content key not available');
		h.key ??= await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
			'encrypt',
			'decrypt'
		]);
		return h.key;
	};
	const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
	return {
		encryptContent: async (_ref: string, _type: string, plaintext: string) => {
			const key = await need();
			const iv = crypto.getRandomValues(new Uint8Array(12));
			const ct = new Uint8Array(
				await crypto.subtle.encrypt(
					{ name: 'AES-GCM', iv },
					key,
					new TextEncoder().encode(plaintext)
				)
			);
			return b64(new Uint8Array([...iv, ...ct]));
		},
		decryptContent: async (_ref: string, data: string) => {
			const key = await need();
			const all = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
			return new TextDecoder().decode(
				await crypto.subtle.decrypt({ name: 'AES-GCM', iv: all.slice(0, 12) }, key, all.slice(12))
			);
		}
	};
});
vi.mock('$lib/vault/vault.svelte.js', () => ({
	vault: { ensureContentKey: async () => {}, contentPrivateKey: {} }
}));
vi.mock('$lib/stores/auth.svelte.js', () => ({ auth: { user: { email: 'me@example.test' } } }));

import { decryptContactPhoto, encryptContactPhoto } from './contact-crypto.js';

// The start of a JPEG file, then bytes that are easy to find again.
const JPEG = new Uint8Array([
	0xff,
	0xd8,
	0xff,
	0xe0,
	...new TextEncoder().encode('PHOTO-BYTES-7f3a')
]);

async function bytesOf(blob: Blob): Promise<Uint8Array> {
	return new Uint8Array(await blob.arrayBuffer());
}

beforeEach(() => {
	h.keyAvailable = true;
});

describe('contact photos', () => {
	it('uploads ciphertext: the stored bytes hold nothing of the image', async () => {
		const stored = await bytesOf(await encryptContactPhoto(JPEG));
		const text = new TextDecoder().decode(stored);
		expect(text.startsWith('FCP1:')).toBe(true);
		expect(text).not.toContain('PHOTO-BYTES-7f3a');
		expect(Array.from(stored.subarray(0, 3))).not.toEqual([0xff, 0xd8, 0xff]);
	});

	it('gives the image back when it is opened', async () => {
		const stored = await bytesOf(await encryptContactPhoto(JPEG));
		expect(await bytesOf(await decryptContactPhoto(stored.buffer as ArrayBuffer))).toEqual(JPEG);
	});

	it('refuses to produce anything without the key: there is no unencrypted upload', async () => {
		h.keyAvailable = false;
		await expect(encryptContactPhoto(JPEG)).rejects.toThrow('Content key not available');
	});

	it('still shows a photo that was stored before photos were encrypted', async () => {
		expect(await bytesOf(await decryptContactPhoto(JPEG.buffer as ArrayBuffer))).toEqual(JPEG);
	});

	it('refuses stored bytes that are neither', async () => {
		const html = new TextEncoder().encode('<html><script>alert(1)</script>');
		await expect(decryptContactPhoto(html.buffer as ArrayBuffer)).rejects.toThrow(
			'not a contact photo'
		);
	});

	it('refuses an encrypted blob whose content is not an image', async () => {
		const { encryptContent } = await import('$lib/kms/content-crypto.js');
		const inner = await encryptContent('x', 'contact', btoa('<svg onload=alert(1)>'));
		const stored = new TextEncoder().encode('FCP1:' + inner);
		await expect(decryptContactPhoto(stored.buffer as ArrayBuffer)).rejects.toThrow(
			'not a contact photo'
		);
	});

	it('refuses an encrypted photo that was altered', async () => {
		const stored = await bytesOf(await encryptContactPhoto(JPEG));
		stored[stored.length - 6] ^= 1;
		await expect(decryptContactPhoto(stored.buffer as ArrayBuffer)).rejects.toThrow();
	});
});

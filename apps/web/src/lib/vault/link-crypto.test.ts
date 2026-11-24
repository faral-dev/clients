import { describe, expect, it, vi } from 'vitest';

// Argon2id's WASM doesn't load under this test runner (packages/keys tests it); a stand-in that
// still depends on the passphrase, the salt and the parameters.
vi.mock('@faral/keys', async (importOriginal) => ({
	...(await importOriginal<typeof import('@faral/keys')>()),
	argon2Hash: async (pass: string, salt: Uint8Array, params: { time: number }) =>
		new Uint8Array(
			await crypto.subtle.digest(
				'SHA-256',
				new TextEncoder().encode(`${pass}|${Array.from(salt)}|${params.time}`)
			)
		)
}));

import { defaultKeyParams } from '@faral/keys';
import {
	deriveLinkKeys,
	fromBase64Url,
	linkAAD,
	linkIkm,
	passphraseHash,
	secretFromFragment,
	sha256,
	toBase64Url
} from './link-crypto.js';
import { unwrapNodeKey, wrapNodeKey } from './key-wrap.js';

// The link crypto with real WebCrypto: what the URL and the passphrase derive,
// and that each wrap opens only for its own link, kind and version.

const LINK = '0b8f2c1e-3d4a-4b5c-8d6e-7f8091a2b3c4';
const OTHER = '1c9f2c1e-3d4a-4b5c-8d6e-7f8091a2b3c4';
const secret = new Uint8Array(32).map((_, i) => i);

async function sealOpen(
	key: CryptoKey,
	sealAad: Uint8Array<ArrayBuffer>,
	openAad: Uint8Array<ArrayBuffer>
) {
	const raw = crypto.getRandomValues(new Uint8Array(32));
	return unwrapNodeKey(await wrapNodeKey(raw, key, sealAad), key, openAad);
}

describe('link crypto', () => {
	it('lays the AAD out as label, link id and version', () => {
		const aad = linkAAD('managerKek', LINK, 7);
		expect(aad.length).toBe(36);
		expect(new TextDecoder().decode(aad.slice(0, 16))).toBe('faral/dlink/mkek');
		expect(new DataView(aad.buffer).getUint32(32)).toBe(7);
		expect(linkAAD('recipient', LINK, 0)).not.toEqual(linkAAD('managerSecret', LINK, 0));
	});

	it('round-trips base64url and reads only a 32-byte secret from a fragment', () => {
		const text = toBase64Url(secret);
		expect(text).not.toMatch(/[+/=]/);
		expect(fromBase64Url(text)).toEqual(secret);
		expect(secretFromFragment('#' + text)).toEqual(secret);
		expect(secretFromFragment(toBase64Url(secret.slice(0, 16)))).toBeNull();
		expect(secretFromFragment('#not base64!')).toBeNull();
	});

	it('derives the same keys from the same link, and others from anything else', async () => {
		const a = await deriveLinkKeys(LINK, linkIkm(secret));
		const b = await deriveLinkKeys(LINK, linkIkm(secret));
		expect(a.auth).toEqual(b.auth);
		// The auth value the server sees is not the key that opens recipient_kek.
		const aad = linkAAD('recipient', LINK, 0);
		await expect(sealOpen(a.recipientKey, aad, aad)).resolves.toHaveLength(32);
		const sealed = await wrapNodeKey(new Uint8Array(32), a.recipientKey, aad);
		await expect(unwrapNodeKey(sealed, b.recipientKey, aad)).resolves.toHaveLength(32);

		const otherLink = await deriveLinkKeys(OTHER, linkIkm(secret));
		expect(otherLink.auth).not.toEqual(a.auth);
		await expect(unwrapNodeKey(sealed, otherLink.recipientKey, aad)).rejects.toThrow();

		const hash = new Uint8Array(32).fill(9);
		const withPass = await deriveLinkKeys(LINK, linkIkm(secret, hash));
		expect(withPass.auth).not.toEqual(a.auth);
		await expect(unwrapNodeKey(sealed, withPass.recipientKey, aad)).rejects.toThrow();
		expect(linkIkm(secret, hash).length).toBe(64);
	});

	it('refuses a wrap opened as another kind, link or version', async () => {
		const { recipientKey: key } = await deriveLinkKeys(LINK, linkIkm(secret));
		const aad = linkAAD('managerKek', LINK, 1);
		await expect(sealOpen(key, aad, linkAAD('managerSecret', LINK, 1))).rejects.toThrow();
		await expect(sealOpen(key, aad, linkAAD('managerKek', OTHER, 1))).rejects.toThrow();
		await expect(sealOpen(key, aad, linkAAD('managerKek', LINK, 2))).rejects.toThrow();
	});

	it('hashes a passphrase the same however it is typed', async () => {
		const salt = new Uint8Array(16).fill(1);
		const params = { ...defaultKeyParams(), mem: 1024, time: 1 };
		const a = await passphraseHash('apple banana cherry', salt, params);
		expect(a).toHaveLength(32);
		expect(await passphraseHash('  Apple  BANANA cherry ', salt, params)).toEqual(a);
		expect(await passphraseHash('apple banana grape', salt, params)).not.toEqual(a);
		expect(await sha256(new Uint8Array([1]))).toHaveLength(32);
	});
});

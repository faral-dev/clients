import { describe, expect, it } from 'vitest';
import {
	deriveWrapKey,
	generateRootSecret,
	isWrapV2,
	unwrap,
	unwrapWithRoot,
	wrapAAD,
	wrapWithRoot,
	WRAP_PURPOSE,
	type WrapContext
} from './wrap.js';

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (s: string) => Uint8Array.from(s.match(/../g)!.map((h) => parseInt(h, 16)));
const text = (s: string) => new TextEncoder().encode(s);

const OWNER = 'alice@example.test';
const mailCtx: WrapContext = { purpose: WRAP_PURPOSE.mailKey, owner: OWNER, ref: OWNER };

describe('key format 2 wrap', () => {
	it('opens what it wrapped', async () => {
		const root = generateRootSecret();
		const blob = await wrapWithRoot(root, text('PRIVATE KEY'), mailCtx);
		expect(blob[0]).toBe(2);
		expect(blob.length).toBe(1 + 12 + 'PRIVATE KEY'.length + 16);
		expect(isWrapV2(blob)).toBe(true);
		expect(new TextDecoder().decode(await unwrapWithRoot(root, blob, mailCtx))).toBe('PRIVATE KEY');
	});

	it('uses a fresh IV for every wrap', async () => {
		const root = generateRootSecret();
		const a = await wrapWithRoot(root, text('same'), mailCtx);
		const b = await wrapWithRoot(root, text('same'), mailCtx);
		expect(hex(a)).not.toBe(hex(b));
	});

	// The reason format 2 exists: the server holds every account's public keys, so it could
	// write a format 1 blob. It does not hold the root secret.
	it('cannot be opened, or made, without the root secret', async () => {
		const blob = await wrapWithRoot(generateRootSecret(), text('PRIVATE KEY'), mailCtx);
		await expect(unwrapWithRoot(generateRootSecret(), blob, mailCtx)).rejects.toThrow(
			'could not be opened'
		);
	});

	it('is bound to its owner, purpose, ref and version', async () => {
		const root = generateRootSecret();
		const blob = await wrapWithRoot(root, text('PRIVATE KEY'), mailCtx);
		const moved: WrapContext[] = [
			{ ...mailCtx, owner: 'mallory@example.test' },
			{ ...mailCtx, ref: 'alias@example.test' },
			{ ...mailCtx, version: 2 }
		];
		for (const ctx of moved) {
			await expect(unwrapWithRoot(root, blob, ctx)).rejects.toThrow('could not be opened');
		}
		// Another purpose is another wrap key and another AAD: a Mail key blob is not a Content key.
		await expect(
			unwrapWithRoot(root, blob, { purpose: WRAP_PURPOSE.contentKey, owner: OWNER, ref: OWNER })
		).rejects.toThrow('could not be opened');
		// Even under the right key, the purpose in the AAD must match.
		const mailKey = await deriveWrapKey(root, WRAP_PURPOSE.mailKey);
		await expect(
			unwrap(mailKey, blob, { ...mailCtx, purpose: WRAP_PURPOSE.itemKey })
		).rejects.toThrow();
	});

	it('treats the owner as case-insensitive, the way addresses are', async () => {
		const root = generateRootSecret();
		const blob = await wrapWithRoot(root, text('k'), { ...mailCtx, owner: ' Alice@Example.TEST ' });
		expect(await unwrapWithRoot(root, blob, mailCtx)).toEqual(text('k'));
	});

	it('refuses a damaged blob and anything that is not format 2', async () => {
		const root = generateRootSecret();
		const blob = await wrapWithRoot(root, text('PRIVATE KEY'), mailCtx);
		const flipped = blob.slice();
		flipped[flipped.length - 1] ^= 1;
		await expect(unwrapWithRoot(root, flipped, mailCtx)).rejects.toThrow('could not be opened');

		const armored = text('-----BEGIN PGP MESSAGE-----\n\nabc\n-----END PGP MESSAGE-----');
		expect(isWrapV2(armored)).toBe(false);
		expect(isWrapV2(Uint8Array.from([0xc1, 0x5e, ...new Uint8Array(40)]))).toBe(false);
		expect(isWrapV2(Uint8Array.from([2, 1, 2]))).toBe(false);
		expect(isWrapV2(null)).toBe(false);
		await expect(unwrapWithRoot(root, armored, mailCtx)).rejects.toThrow('Not a format 2');
	});

	it('refuses a bad root, owner or version', async () => {
		await expect(deriveWrapKey(new Uint8Array(16), WRAP_PURPOSE.mailKey)).rejects.toThrow(
			'32 bytes'
		);
		await expect(deriveWrapKey(generateRootSecret(), WRAP_PURPOSE.rootPassword)).rejects.toThrow(
			'not under itself'
		);
		expect(() => wrapAAD({ ...mailCtx, owner: '  ' })).toThrow('needs an owner');
		expect(() => wrapAAD({ ...mailCtx, version: 0 })).toThrow('Invalid key version');
		expect(() => wrapAAD({ ...mailCtx, ref: 'x'.repeat(70000) })).toThrow('too long');
	});
});

// Fixed vectors. The mobile and native clients are built against these, so a change here is a
// change of the format and must come with a new format byte.
describe('key format 2 vectors', () => {
	const root = fromHex('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f');

	it('AAD layout', () => {
		expect(
			hex(wrapAAD({ purpose: WRAP_PURPOSE.mailKey, owner: 'a@b.c', ref: 'x@y.z', version: 3 }))
		).toBe(
			'666172616c2f777261702f7632000000' + // "faral/wrap/v2" padded to 16
				'04' + // purpose: mail key
				'0005' +
				'6140622e63' + // owner
				'0005' +
				'7840792e7a' + // ref
				'00000003' // version
		);
		expect(hex(wrapAAD({ purpose: WRAP_PURPOSE.contentKey, owner: 'a@b.c' }))).toBe(
			'666172616c2f777261702f7632000000' + '05' + '0005' + '6140622e63' + '0000' + '00000001'
		);
	});

	it('opens a blob made with a known root, IV and context', async () => {
		// AES-256-GCM, key = HKDF-SHA-256(root, salt = "", info = "faral/v2/kek/content-key"),
		// IV = 0c..17, plaintext = "format 2 vector", AAD as in the second case above.
		const blob = fromHex(VECTOR_BLOB);
		expect(
			new TextDecoder().decode(
				await unwrapWithRoot(root, blob, { purpose: WRAP_PURPOSE.contentKey, owner: 'a@b.c' })
			)
		).toBe('format 2 vector');
	});
});

const VECTOR_BLOB =
	'020c0d0e0f1011121314151617274b5cc795ac342233630d320f94e443ebc3531c6773bafceb6ef6c4d18ade';

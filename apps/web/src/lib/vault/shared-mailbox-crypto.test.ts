import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ fetchResourceKeys: vi.fn() }));

vi.mock('$lib/kms/resource-crypto.js', () => ({
	fetchResourceKeys: h.fetchResourceKeys,
	fetchCurrentResourceKey: vi.fn()
}));

import {
	clearSharedMailboxKeys,
	decryptSharedMailboxBinary,
	decryptSharedMailboxBody,
	isEncryptedBody,
	sharedMailboxKeys,
	sharedMailboxKeyring,
	withSharedMailboxKeys
} from './shared-mailbox-crypto.js';

const RESOURCE_ID = 'cccccccc-0000-0000-0000-000000000001';

async function keypair(email: string) {
	const { generateKey } = await import('openpgp');
	return generateKey({
		type: 'ecc',
		curve: 'curve25519Legacy',
		userIDs: [{ name: email, email }],
		format: 'armored'
	});
}

/** Encrypt as Stalwart would: to the resource key of whatever version was current. */
async function encryptToResource(publicKeyArmor: string, text: string): Promise<string> {
	const { createMessage, encrypt, readKey } = await import('openpgp');
	return (await encrypt({
		message: await createMessage({ text }),
		encryptionKeys: await readKey({ armoredKey: publicKeyArmor }),
		format: 'armored'
	})) as string;
}

/** The same message as binary OpenPGP packets, which is what a PGP/MIME part carries. */
async function encryptToResourceBinary(publicKeyArmor: string, text: string): Promise<Uint8Array> {
	const { createMessage, encrypt, readKey } = await import('openpgp');
	return (await encrypt({
		message: await createMessage({ text }),
		encryptionKeys: await readKey({ armoredKey: publicKeyArmor }),
		format: 'binary'
	})) as Uint8Array;
}

describe('isEncryptedBody', () => {
	it('recognises a PGP body', () => {
		expect(isEncryptedBody('-----BEGIN PGP MESSAGE-----\nabc')).toBe(true);
		expect(isEncryptedBody('Hello there')).toBe(false);
		expect(isEncryptedBody('')).toBe(false);
		expect(isEncryptedBody(undefined)).toBe(false);
	});
});

describe('sharedMailboxKeyring', () => {
	beforeEach(() => h.fetchResourceKeys.mockReset());

	// The shared search snapshot names the version it was wrapped to, so versions must survive.
	it('returns every held version with its number, newest first', async () => {
		const [v2, v1] = await Promise.all([keypair('v2@faral.local'), keypair('v1@faral.local')]);
		h.fetchResourceKeys.mockResolvedValue([
			{ version: 2, privateKeyArmor: v2.privateKey },
			{ version: 1, privateKeyArmor: v1.privateKey }
		]);

		const ring = await sharedMailboxKeyring(RESOURCE_ID);

		expect(ring.map((k) => k.version)).toEqual([2, 1]);
		expect(ring[0].key.getUserIDs()[0]).toContain('v2@faral.local');
		expect(h.fetchResourceKeys).toHaveBeenCalledWith(RESOURCE_ID, 'mailbox');
	}, 30000);

	it('throws when the caller holds no key', async () => {
		h.fetchResourceKeys.mockResolvedValue([]);
		await expect(sharedMailboxKeyring(RESOURCE_ID)).rejects.toThrow(/do not have a key/i);
	});
});

describe('sharedMailboxKeys', () => {
	beforeEach(() => {
		h.fetchResourceKeys.mockReset();
		clearSharedMailboxKeys();
	});

	it('caches parsed keys so a mailbox full of messages parses them once', async () => {
		const resource = await keypair('resource@faral.local');
		h.fetchResourceKeys.mockResolvedValue([{ version: 1, privateKeyArmor: resource.privateKey }]);

		await sharedMailboxKeys(RESOURCE_ID);
		await sharedMailboxKeys(RESOURCE_ID);

		expect(h.fetchResourceKeys).toHaveBeenCalledTimes(1);
	}, 30000);

	// Holding no key is "you are not a member of this mailbox", not "the mailbox is empty".
	it('throws when the caller holds no key', async () => {
		h.fetchResourceKeys.mockResolvedValue([]);
		await expect(sharedMailboxKeys(RESOURCE_ID)).rejects.toThrow(/do not have a key/i);
	});

	it('forgets keys on demand, so a rotation is picked up', async () => {
		const resource = await keypair('resource@faral.local');
		h.fetchResourceKeys.mockResolvedValue([{ version: 1, privateKeyArmor: resource.privateKey }]);

		await sharedMailboxKeys(RESOURCE_ID);
		clearSharedMailboxKeys(RESOURCE_ID);
		await sharedMailboxKeys(RESOURCE_ID);

		expect(h.fetchResourceKeys).toHaveBeenCalledTimes(2);
	}, 30000);
});

describe('decryptSharedMailboxBody', () => {
	beforeEach(() => {
		h.fetchResourceKeys.mockReset();
		clearSharedMailboxKeys();
	});

	it('decrypts mail Stalwart encrypted to the resource key', async () => {
		const resource = await keypair('resource@faral.local');
		h.fetchResourceKeys.mockResolvedValue([{ version: 1, privateKeyArmor: resource.privateKey }]);
		const ciphertext = await encryptToResource(resource.publicKey, 'Invoice attached');

		const result = await decryptSharedMailboxBody(RESOURCE_ID, ciphertext);

		expect(result.text).toBe('Invoice attached');
	}, 30000);

	// A mailbox accumulates mail across rotations, so old and new messages must both open
	// while the member holds both versions.
	it('opens messages from any version the member holds', async () => {
		const v1 = await keypair('resource-v1@faral.local');
		const v2 = await keypair('resource-v2@faral.local');
		h.fetchResourceKeys.mockResolvedValue([
			{ version: 2, privateKeyArmor: v2.privateKey },
			{ version: 1, privateKeyArmor: v1.privateKey }
		]);

		const older = await encryptToResource(v1.publicKey, 'Before the rotation');
		const newer = await encryptToResource(v2.publicKey, 'After the rotation');

		expect((await decryptSharedMailboxBody(RESOURCE_ID, older)).text).toBe('Before the rotation');
		expect((await decryptSharedMailboxBody(RESOURCE_ID, newer)).text).toBe('After the rotation');
	}, 30000);

	// A member who joined after a rotation has no key for the older mail — that is the design,
	// and it must surface as an error rather than as blank content.
	it('fails on a version the member does not hold', async () => {
		const v1 = await keypair('resource-v1@faral.local');
		const v2 = await keypair('resource-v2@faral.local');
		h.fetchResourceKeys.mockResolvedValue([{ version: 2, privateKeyArmor: v2.privateKey }]);

		const older = await encryptToResource(v1.publicKey, 'Before they joined');

		await expect(decryptSharedMailboxBody(RESOURCE_ID, older)).rejects.toThrow();
	}, 30000);

	it('fetches newly granted historical keys after caching only the current version', async () => {
		const v1 = await keypair('old@faral.local');
		const v2 = await keypair('current@faral.local');
		h.fetchResourceKeys.mockResolvedValueOnce([{ version: 2, privateKeyArmor: v2.privateKey }]);
		await sharedMailboxKeys(RESOURCE_ID);
		// The administrator grants history while this reader has the mailbox open.
		h.fetchResourceKeys.mockResolvedValue([
			{ version: 2, privateKeyArmor: v2.privateKey },
			{ version: 1, privateKeyArmor: v1.privateKey }
		]);
		const ciphertext = await encryptToResource(v1.publicKey, 'Newly accessible history');
		expect((await decryptSharedMailboxBody(RESOURCE_ID, ciphertext)).text).toBe(
			'Newly accessible history'
		);
		expect(h.fetchResourceKeys).toHaveBeenCalledTimes(2);
	}, 30000);

	it('decrypts binary PGP/MIME parts too', async () => {
		const resource = await keypair('resource@faral.local');
		h.fetchResourceKeys.mockResolvedValue([{ version: 1, privateKeyArmor: resource.privateKey }]);
		const ciphertext = await encryptToResourceBinary(resource.publicKey, 'Binary body');

		const result = await decryptSharedMailboxBinary(RESOURCE_ID, ciphertext);

		expect(result.text).toBe('Binary body');
	}, 30000);
});

describe('reader refresh on recipient mismatch', () => {
	beforeEach(() => {
		h.fetchResourceKeys.mockReset();
		clearSharedMailboxKeys();
	});

	it.each(['inline', 'mime-armored', 'mime-binary'])(
		'refreshes through the viewer content pipeline for %s',
		async (format) => {
			const { decryptMailContent } = await import('./mail-content.js');
			const old = await keypair('old@faral.local');
			const current = await keypair('current@faral.local');
			h.fetchResourceKeys.mockResolvedValueOnce([
				{ version: 2, privateKeyArmor: current.privateKey }
			]);
			await sharedMailboxKeys(RESOURCE_ID);
			h.fetchResourceKeys.mockResolvedValue([
				{ version: 2, privateKeyArmor: current.privateKey },
				{ version: 1, privateKeyArmor: old.privateKey }
			]);
			const text = 'Content-Type: text/plain\r\n\r\nGranted history';
			const armor = await encryptToResource(old.publicKey, text);
			const bytes =
				format === 'mime-binary'
					? await encryptToResourceBinary(old.publicKey, text)
					: new TextEncoder().encode(armor);
			const content = await withSharedMailboxKeys(RESOURCE_ID, (keys) =>
				decryptMailContent(
					format === 'inline' ? armor : '',
					format === 'inline' ? undefined : bytes,
					keys
				)
			);
			expect(content.html).toContain('Granted history');
			expect(h.fetchResourceKeys).toHaveBeenCalledTimes(2);
		}
	);

	it('does not repeatedly retry a message without an actual grant', async () => {
		const old = await keypair('old@faral.local');
		const current = await keypair('current@faral.local');
		h.fetchResourceKeys.mockResolvedValue([{ version: 2, privateKeyArmor: current.privateKey }]);
		await expect(
			decryptSharedMailboxBody(RESOURCE_ID, await encryptToResource(old.publicKey, 'Not granted'))
		).rejects.toThrow('No decryption key packets found');
		expect(h.fetchResourceKeys).toHaveBeenCalledTimes(2);
	});

	it('does not refresh malformed ciphertext', async () => {
		const current = await keypair('current@faral.local');
		h.fetchResourceKeys.mockResolvedValue([{ version: 2, privateKeyArmor: current.privateKey }]);
		await expect(decryptSharedMailboxBody(RESOURCE_ID, 'invalid PGP')).rejects.toThrow();
		expect(h.fetchResourceKeys).toHaveBeenCalledTimes(1);
	});

	it('coalesces simultaneous refreshes for multiple messages', async () => {
		const old = await keypair('old@faral.local');
		const current = await keypair('current@faral.local');
		h.fetchResourceKeys.mockResolvedValueOnce([
			{ version: 2, privateKeyArmor: current.privateKey }
		]);
		await sharedMailboxKeys(RESOURCE_ID);
		h.fetchResourceKeys.mockResolvedValue([{ version: 1, privateKeyArmor: old.privateKey }]);
		const ciphertext = await encryptToResourceBinary(old.publicKey, 'History');
		const results = await Promise.all(
			Array.from({ length: 5 }, () => decryptSharedMailboxBinary(RESOURCE_ID, ciphertext))
		);
		expect(results.every((r) => r.text === 'History')).toBe(true);
		expect(h.fetchResourceKeys).toHaveBeenCalledTimes(2);
	});

	it('does not repopulate the cache after a lock during a request', async () => {
		const current = await keypair('current@faral.local');
		let resolve!: (keys: unknown[]) => void;
		h.fetchResourceKeys.mockImplementationOnce(
			() =>
				new Promise((r) => {
					resolve = r;
				})
		);
		const request = sharedMailboxKeys(RESOURCE_ID);
		clearSharedMailboxKeys();
		resolve([{ version: 2, privateKeyArmor: current.privateKey }]);
		await expect(request).rejects.toThrow('cleared');
		h.fetchResourceKeys.mockResolvedValue([]);
		await expect(sharedMailboxKeys(RESOURCE_ID)).rejects.toThrow('do not have a key');
		expect(h.fetchResourceKeys).toHaveBeenCalledTimes(2);
	});

	it('propagates a refresh failure and permits a later attempt', async () => {
		const old = await keypair('old@faral.local');
		const current = await keypair('current@faral.local');
		h.fetchResourceKeys
			.mockResolvedValueOnce([{ version: 2, privateKeyArmor: current.privateKey }])
			.mockRejectedValueOnce(new Error('KMS unavailable'));
		const ciphertext = await encryptToResource(old.publicKey, 'History');
		await expect(decryptSharedMailboxBody(RESOURCE_ID, ciphertext)).rejects.toThrow(
			'KMS unavailable'
		);
		h.fetchResourceKeys.mockResolvedValue([{ version: 1, privateKeyArmor: old.privateKey }]);
		expect((await decryptSharedMailboxBody(RESOURCE_ID, ciphertext)).text).toBe('History');
	});
});

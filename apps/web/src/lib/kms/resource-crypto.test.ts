import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	fetchResourceKeys: vi.fn(),
	loadResourceKey: vi.fn(),
	storeResourceKey: vi.fn(),
	ensureMailKey: vi.fn(),
	ensureContentKey: vi.fn(),
	mailPrivateKey: null as unknown,
	mailPrivateKeys: [] as unknown[],
	contentPrivateKey: null as unknown,
	rewrapResourceMemberRow: vi.fn(async () => false),
	checkCurrentResourceKey: vi.fn(async (..._a: unknown[]) => {})
}));

vi.mock('./client.js', () => ({ fetchResourceKeys: h.fetchResourceKeys }));
// Handing a mailbox key copy to the current Mail key has its own tests (rewrap.test.ts).
vi.mock('./rewrap.js', () => ({ rewrapResourceMemberRow: h.rewrapResourceMemberRow }));
// The check of the current key against the organization's statement has its own tests
// (resource-key-check.test.ts). Here: that it runs, on which key, and that a refusal stops.
vi.mock('./resource-key-check.js', () => ({ checkCurrentResourceKey: h.checkCurrentResourceKey }));
vi.mock('./keyring.js', () => ({
	keyring: { loadResourceKey: h.loadResourceKey, storeResourceKey: h.storeResourceKey }
}));
vi.mock('$lib/vault/vault.svelte.js', () => ({
	vault: {
		ensureMailKey: h.ensureMailKey,
		ensureContentKey: h.ensureContentKey,
		get mailPrivateKey() {
			return h.mailPrivateKey;
		},
		get mailPrivateKeys() {
			return h.mailPrivateKeys;
		},
		get contentPrivateKey() {
			return h.contentPrivateKey;
		}
	}
}));

import {
	fetchCurrentResourceKey,
	fetchResourceKeys,
	wrapForMember,
	wrappingKeyTypeFor
} from './resource-crypto.js';

/** A throwaway PGP keypair standing in for a member's Mail or Content key. */
async function testKeypair(email: string) {
	const { generateKey } = await import('openpgp');
	return generateKey({
		type: 'ecc',
		curve: 'curve25519Legacy',
		userIDs: [{ name: email, email }],
		format: 'armored'
	});
}

function toBase64(data: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < data.length; i++) binary += String.fromCharCode(data[i]);
	return btoa(binary);
}

describe('wrappingKeyTypeFor', () => {
	it('maps a shared mailbox to the Mail key and everything else to the Content key', () => {
		expect(wrappingKeyTypeFor('mailbox')).toBe('mail');
		expect(wrappingKeyTypeFor('calendar')).toBe('content');
		expect(wrappingKeyTypeFor('drive')).toBe('content');
	});
});

describe('wrapForMember', () => {
	it('wraps an existing resource key for a joining member', async () => {
		const resource = await testKeypair('resource@faral.local');
		const carol = await testKeypair('zq3-cuv@faralmail.com');

		const wrapped = await wrapForMember(resource.privateKey, carol.publicKey);

		const { readMessage, decrypt, readPrivateKey } = await import('openpgp');
		const { data } = await decrypt({
			message: await readMessage({
				binaryMessage: Uint8Array.from(atob(wrapped), (c) => c.charCodeAt(0))
			}),
			decryptionKeys: await readPrivateKey({ armoredKey: carol.privateKey }),
			format: 'utf8'
		});
		expect(data).toBe(resource.privateKey);
	}, 30000);
});

describe('fetchResourceKeys', () => {
	beforeEach(() => {
		h.fetchResourceKeys.mockReset();
		h.loadResourceKey.mockReset();
		h.storeResourceKey.mockReset();
		h.ensureMailKey.mockReset();
		h.ensureContentKey.mockReset();
		h.checkCurrentResourceKey.mockReset().mockResolvedValue(undefined);
		h.mailPrivateKey = null;
		h.contentPrivateKey = null;
	});

	it('returns an empty list for a resource the caller holds no key for', async () => {
		h.fetchResourceKeys.mockResolvedValue({ resource_id: 'r1', keys: [] });

		expect(await fetchResourceKeys('r1', 'calendar')).toEqual([]);
		expect(h.loadResourceKey).not.toHaveBeenCalled();
	});

	it('serves cached versions without unwrapping again', async () => {
		h.fetchResourceKeys.mockResolvedValue({
			resource_id: 'r1',
			keys: [
				{ key_version: 2, encrypted_private_key: 'ignored', wrapping_key_type: 'content' },
				{ key_version: 1, encrypted_private_key: 'ignored', wrapping_key_type: 'content' }
			]
		});
		h.loadResourceKey.mockImplementation(async (id: string) => `armor-for-${id}`);

		const keys = await fetchResourceKeys('r1', 'calendar');

		expect(keys).toEqual([
			{ version: 2, privateKeyArmor: 'armor-for-r1:v2' },
			{ version: 1, privateKeyArmor: 'armor-for-r1:v1' }
		]);
		// Cache hit: the vault is never touched, so a locked vault still serves cached keys.
		expect(h.ensureContentKey).not.toHaveBeenCalled();
		expect(h.storeResourceKey).not.toHaveBeenCalled();
		// The current key is checked even from the cache; an older one is only read with.
		expect(h.checkCurrentResourceKey).toHaveBeenCalledTimes(1);
		expect(h.checkCurrentResourceKey).toHaveBeenCalledWith(
			'r1',
			'calendar',
			expect.objectContaining({ key_version: 2 }),
			'armor-for-r1:v2'
		);
	});

	// The server serves a key of its own as the newest version. The check refuses it: nothing
	// is returned, so nothing is encrypted to it, and it is not kept.
	it('returns no key and caches nothing when the current key is refused', async () => {
		const member = await testKeypair('zq1-alba@faralmail.com');
		const planted = await testKeypair('resource@faral.local');
		const { createMessage, encrypt, readKey, readPrivateKey } = await import('openpgp');
		const wrapped = (await encrypt({
			message: await createMessage({ text: planted.privateKey }),
			encryptionKeys: await readKey({ armoredKey: member.publicKey }),
			format: 'binary'
		})) as Uint8Array;
		h.contentPrivateKey = await readPrivateKey({ armoredKey: member.privateKey });
		h.loadResourceKey.mockImplementation(async (id: string) =>
			id === 'r1:v1' ? 'older-key' : null
		);
		h.fetchResourceKeys.mockResolvedValue({
			resource_id: 'r1',
			keys: [
				{
					key_version: 2,
					encrypted_private_key: Buffer.from(wrapped).toString('base64'),
					wrapping_key_type: 'content'
				},
				{ key_version: 1, encrypted_private_key: 'ignored', wrapping_key_type: 'content' }
			]
		});
		h.checkCurrentResourceKey.mockRejectedValue(
			new Error('not the one your organization certified')
		);

		await expect(fetchResourceKeys('r1', 'calendar')).rejects.toThrow(
			'not the one your organization certified'
		);
		await expect(fetchCurrentResourceKey('r1', 'calendar')).rejects.toThrow(
			'not the one your organization certified'
		);
		expect(h.storeResourceKey).not.toHaveBeenCalled();
		// It was the newest version that was checked, with the key that was decrypted.
		expect(h.checkCurrentResourceKey.mock.calls[0][2]).toMatchObject({ key_version: 2 });
		expect(h.checkCurrentResourceKey.mock.calls[0][3]).toBe(planted.privateKey);
	});

	it('unwraps and caches a version that is not cached yet', async () => {
		const member = await testKeypair('zq1-alba@faralmail.com');
		const resource = await testKeypair('resource@faral.local');
		const { createMessage, encrypt, readKey, readPrivateKey } = await import('openpgp');
		const wrapped = (await encrypt({
			message: await createMessage({ text: resource.privateKey }),
			encryptionKeys: await readKey({ armoredKey: member.publicKey }),
			format: 'binary'
		})) as Uint8Array;

		h.fetchResourceKeys.mockResolvedValue({
			resource_id: 'r1',
			keys: [
				{ key_version: 4, encrypted_private_key: toBase64(wrapped), wrapping_key_type: 'mail' }
			]
		});
		h.loadResourceKey.mockResolvedValue(null);
		h.ensureMailKey.mockResolvedValue(true);
		h.mailPrivateKey = await readPrivateKey({ armoredKey: member.privateKey });
		h.mailPrivateKeys = [h.mailPrivateKey];

		const keys = await fetchResourceKeys('r1', 'mailbox');

		expect(keys).toHaveLength(1);
		expect(keys[0].privateKeyArmor).toBe(resource.privateKey);
		// A mailbox unwraps with the Mail key, and the result is cached per version.
		expect(h.ensureMailKey).toHaveBeenCalled();
		expect(h.storeResourceKey).toHaveBeenCalledWith('r1:v4', resource.privateKey);
	}, 30000);

	// A mailbox key copy is for the member's Mail key, which the account can replace: each
	// copy read is offered to the re-wrap. A calendar key copy is for the Content key, which
	// is not replaced: nothing is re-wrapped.
	it('offers a mailbox key copy to the Mail key re-wrap, and not a calendar key copy', async () => {
		h.loadResourceKey.mockResolvedValue('cached-armor');
		h.rewrapResourceMemberRow.mockClear();

		h.fetchResourceKeys.mockResolvedValue({
			resource_id: 'box',
			keys: [
				{ key_version: 2, encrypted_private_key: 'bWFpbC0y', wrapping_key_type: 'mail' },
				// No recorded type: a mailbox is wrapped to the Mail key.
				{ key_version: 1, encrypted_private_key: 'bWFpbC0x' }
			]
		});
		await fetchResourceKeys('box', 'mailbox');
		expect(h.rewrapResourceMemberRow.mock.calls).toEqual([
			['box', 2, 'bWFpbC0y'],
			['box', 1, 'bWFpbC0x']
		]);

		// A mailbox whose current key is refused: the account signs for no copy of it.
		h.rewrapResourceMemberRow.mockClear();
		h.checkCurrentResourceKey.mockRejectedValueOnce(
			new Error('not the one your organization certified')
		);
		await expect(fetchResourceKeys('box', 'mailbox')).rejects.toThrow('not the one');
		expect(h.rewrapResourceMemberRow).not.toHaveBeenCalled();

		h.rewrapResourceMemberRow.mockClear();
		h.fetchResourceKeys.mockResolvedValue({
			resource_id: 'cal',
			keys: [
				{ key_version: 2, encrypted_private_key: 'Y2FsLTI=', wrapping_key_type: 'content' },
				{ key_version: 1, encrypted_private_key: 'Y2FsLTE=' }
			]
		});
		await fetchResourceKeys('cal', 'calendar');
		expect(h.rewrapResourceMemberRow).not.toHaveBeenCalled();
	});

	it('asks the user to unlock instead of failing obscurely when the vault is locked', async () => {
		h.fetchResourceKeys.mockResolvedValue({
			resource_id: 'r1',
			keys: [{ key_version: 1, encrypted_private_key: 'YQ==', wrapping_key_type: 'content' }]
		});
		h.loadResourceKey.mockResolvedValue(null);
		h.ensureContentKey.mockResolvedValue(false);
		h.contentPrivateKey = null;

		await expect(fetchResourceKeys('r1', 'calendar')).rejects.toThrow(/unlock your vault/i);
	});

	it('picks the newest version as the current key', async () => {
		h.fetchResourceKeys.mockResolvedValue({
			resource_id: 'r1',
			keys: [
				{ key_version: 1, encrypted_private_key: 'x', wrapping_key_type: 'content' },
				{ key_version: 7, encrypted_private_key: 'x', wrapping_key_type: 'content' },
				{ key_version: 3, encrypted_private_key: 'x', wrapping_key_type: 'content' }
			]
		});
		h.loadResourceKey.mockImplementation(async (id: string) => `armor-${id}`);

		const current = await fetchCurrentResourceKey('r1', 'calendar');
		expect(current).toEqual({ version: 7, privateKeyArmor: 'armor-r1:v7' });
	});

	it('returns null when the caller holds no key at all', async () => {
		h.fetchResourceKeys.mockResolvedValue({ resource_id: 'r1', keys: [] });
		expect(await fetchCurrentResourceKey('r1', 'calendar')).toBeNull();
	});
});

// An account holds a keypair per address — every alias has its own — and the server wraps a
// member's copy to whichever key KMS returns for their address. Unwrapping with the primary key
// alone fails with OpenPGP's "No decryption key packets found", which the mail app showed as a
// mailbox that would not open rather than as the wrong key being offered.
describe('fetchResourceKeys with several mail keys', () => {
	it('unwraps a copy wrapped to a key that is not the primary one', async () => {
		const primary = await testKeypair('zq1-alba@faralmail.com');
		const alias = await testKeypair('alice@custom.example');
		const resource = await testKeypair('resource@faral.local');
		const { createMessage, encrypt, readKey, readPrivateKey } = await import('openpgp');

		// Wrapped to the ALIAS key, which is not the one `mailPrivateKey` returns.
		const wrapped = (await encrypt({
			message: await createMessage({ text: resource.privateKey }),
			encryptionKeys: await readKey({ armoredKey: alias.publicKey }),
			format: 'binary'
		})) as Uint8Array;

		h.fetchResourceKeys.mockResolvedValue({
			resource_id: 'r1',
			keys: [
				{ key_version: 1, encrypted_private_key: toBase64(wrapped), wrapping_key_type: 'mail' }
			]
		});
		h.loadResourceKey.mockResolvedValue(null);
		h.ensureMailKey.mockResolvedValue(true);
		h.mailPrivateKey = await readPrivateKey({ armoredKey: primary.privateKey });
		h.mailPrivateKeys = [h.mailPrivateKey, await readPrivateKey({ armoredKey: alias.privateKey })];

		const keys = await fetchResourceKeys('r1', 'mailbox');

		expect(keys).toHaveLength(1);
		expect(keys[0].privateKeyArmor).toBe(resource.privateKey);
	}, 30000);
});

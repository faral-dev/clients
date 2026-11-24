import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	fetchCurrentResourceKey: vi.fn(),
	fetchResourceKeys: vi.fn()
}));

vi.mock('$lib/kms/resource-crypto.js', () => ({
	fetchCurrentResourceKey: h.fetchCurrentResourceKey,
	fetchResourceKeys: h.fetchResourceKeys
}));

import {
	buildMarker,
	decryptSharedEventFields,
	decryptSharedEventList,
	encryptSharedEventFields,
	encryptSharedOverrideFields,
	isSharedEncryptedEvent,
	parseMarker
} from './shared-calendar-crypto.js';

const RESOURCE_ID = 'cccccccc-0000-0000-0000-000000000001';

/** A shared calendar's key: version 6, with only an ML-KEM subkey, as the admin portal makes it. */
async function resourceKeypair() {
	const { generatePostQuantumKeyPair } = await import('@faral/keys/post-quantum');
	const made = await generatePostQuantumKeyPair('Family calendar', 'resource@faral.local');
	return { privateKey: made.privateKeyArmor, publicKey: made.publicKeyArmor };
}

describe('marker', () => {
	it('round-trips resource id and version', () => {
		const marker = buildMarker(RESOURCE_ID, 4);
		const parsed = parseMarker(marker + 'CIPHERTEXT');
		expect(parsed).toEqual({ resourceId: RESOURCE_ID, version: 4, body: 'CIPHERTEXT' });
	});

	it('rejects anything that is not a shared marker', () => {
		expect(parseMarker('')).toBeNull();
		expect(parseMarker('[FARAL_ENCRYPTED]abc')).toBeNull(); // personal-event marker
		expect(parseMarker('plain description')).toBeNull();
		expect(parseMarker('[FARAL_SHARED:no-version]x')).toBeNull();
		expect(parseMarker(`[FARAL_SHARED:${RESOURCE_ID}:0]x`)).toBeNull();
		expect(parseMarker(`[FARAL_SHARED:${RESOURCE_ID}:abc]x`)).toBeNull();
	});

	it('identifies shared ciphertext', () => {
		expect(isSharedEncryptedEvent({ description: buildMarker(RESOURCE_ID, 1) + 'x' })).toBe(true);
		expect(isSharedEncryptedEvent({ description: 'lunch with Sam' })).toBe(false);
		expect(isSharedEncryptedEvent({ description: undefined })).toBe(false);
	});
});

describe('encryptSharedEventFields', () => {
	beforeEach(() => {
		h.fetchCurrentResourceKey.mockReset();
		h.fetchResourceKeys.mockReset();
	});

	it('encrypts description and location to the resource key', async () => {
		const resource = await resourceKeypair();
		h.fetchCurrentResourceKey.mockResolvedValue({
			version: 3,
			privateKeyArmor: resource.privateKey
		});

		const encrypted = await encryptSharedEventFields(
			{ title: 'Standup', description: 'Sprint sync', location: 'Room 2' } as never,
			RESOURCE_ID
		);

		// The title stays readable — Stalwart needs it for scheduling — while the sensitive
		// fields move into the ciphertext.
		expect((encrypted as Record<string, unknown>).title).toBe('Standup');
		expect((encrypted as Record<string, unknown>).location).toBeUndefined();
		const description = (encrypted as Record<string, string>).description;
		expect(description.startsWith(buildMarker(RESOURCE_ID, 3))).toBe(true);
		expect(description).not.toContain('Sprint sync');
		expect(description).not.toContain('Room 2');
	}, 30000);

	it('leaves an event with nothing sensitive untouched', async () => {
		h.fetchCurrentResourceKey.mockResolvedValue({ version: 1, privateKeyArmor: 'unused' });

		const out = await encryptSharedEventFields({ title: 'Lunch' } as never, RESOURCE_ID);

		expect(out).toEqual({ title: 'Lunch' });
	});

	// Writing the event in the clear because the key is missing would leak it to the server.
	it('refuses to write when the caller has no key', async () => {
		h.fetchCurrentResourceKey.mockResolvedValue(null);

		await expect(
			encryptSharedEventFields({ title: 'Standup', description: 'secret' } as never, RESOURCE_ID)
		).rejects.toThrow(/do not have a key/i);
	});
});

describe('decryptSharedEventFields', () => {
	beforeEach(() => {
		h.fetchCurrentResourceKey.mockReset();
		h.fetchResourceKeys.mockReset();
	});

	it('round-trips an event through encrypt and decrypt', async () => {
		const resource = await resourceKeypair();
		h.fetchCurrentResourceKey.mockResolvedValue({
			version: 2,
			privateKeyArmor: resource.privateKey
		});
		h.fetchResourceKeys.mockResolvedValue([{ version: 2, privateKeyArmor: resource.privateKey }]);

		const encrypted = await encryptSharedEventFields(
			{ title: 'Standup', description: 'Sprint sync', location: 'Room 2' } as never,
			RESOURCE_ID
		);
		const decrypted = await decryptSharedEventFields(encrypted as never);

		expect(decrypted.description).toBe('Sprint sync');
		expect(decrypted.location).toBe('Room 2');
	}, 30000);

	// An event written before the member joined may be under a version they never received.
	// One unreadable event must not blank the calendar.
	it('shows a placeholder when the version is not held', async () => {
		const resource = await resourceKeypair();
		h.fetchCurrentResourceKey.mockResolvedValue({
			version: 5,
			privateKeyArmor: resource.privateKey
		});
		h.fetchResourceKeys.mockResolvedValue([{ version: 5, privateKeyArmor: resource.privateKey }]);

		const encrypted = await encryptSharedEventFields(
			{ title: 'Standup', description: 'Sprint sync' } as never,
			RESOURCE_ID
		);
		// The member only holds v6 — the event was written under v5.
		h.fetchResourceKeys.mockResolvedValue([{ version: 6, privateKeyArmor: resource.privateKey }]);

		const decrypted = await decryptSharedEventFields(encrypted as never);
		expect(decrypted.description).toMatch(/do not have the key/i);
	}, 30000);

	it('passes personal and plaintext events through untouched', async () => {
		const personal = { id: '1', description: '[FARAL_ENCRYPTED]armored' } as never;
		const plain = { id: '2', description: 'lunch' } as never;

		expect(await decryptSharedEventFields(personal)).toBe(personal);
		expect(await decryptSharedEventFields(plain)).toBe(plain);
		expect(h.fetchResourceKeys).not.toHaveBeenCalled();
	});

	it('falls back to a placeholder when the key cannot be loaded', async () => {
		h.fetchResourceKeys.mockRejectedValue(new Error('vault locked'));

		const decrypted = await decryptSharedEventFields({
			id: '1',
			description: buildMarker(RESOURCE_ID, 1) + 'ciphertext'
		} as never);

		expect(decrypted.description).toMatch(/unlock your vault/i);
	});

	it('decrypts a mixed list without touching non-shared events', async () => {
		const resource = await resourceKeypair();
		h.fetchCurrentResourceKey.mockResolvedValue({
			version: 1,
			privateKeyArmor: resource.privateKey
		});
		h.fetchResourceKeys.mockResolvedValue([{ version: 1, privateKeyArmor: resource.privateKey }]);

		const shared = await encryptSharedEventFields(
			{ id: 'a', description: 'Shared detail' } as never,
			RESOURCE_ID
		);
		const list = await decryptSharedEventList([
			shared as never,
			{ id: 'b', description: 'plain' } as never
		]);

		expect(list[0].description).toBe('Shared detail');
		expect(list[1].description).toBe('plain');
	}, 30000);
});

// A change to one occurrence of a recurring event in a shared calendar.
describe('a change to one occurrence of a shared event', () => {
	beforeEach(() => {
		h.fetchCurrentResourceKey.mockReset();
		h.fetchResourceKeys.mockReset();
	});

	it('is encrypted to the calendar key and opens again for a member', async () => {
		const resource = await resourceKeypair();
		h.fetchCurrentResourceKey.mockResolvedValue({
			version: 3,
			privateKeyArmor: resource.privateKey
		});
		h.fetchResourceKeys.mockResolvedValue([{ version: 3, privateKeyArmor: resource.privateKey }]);

		const sealed = await encryptSharedOverrideFields(
			{ title: 'Moved', description: 'Bring the contract', location: 'Room 4' },
			RESOURCE_ID
		);
		expect(sealed.title).toBe('Moved');
		expect('location' in sealed).toBe(false);
		expect(parseMarker(String(sealed.description))).toMatchObject({
			resourceId: RESOURCE_ID,
			version: 3
		});
		expect(JSON.stringify(sealed)).not.toContain('Bring the contract');
		expect(JSON.stringify(sealed)).not.toContain('Room 4');

		const opened = await decryptSharedEventFields({
			id: 's',
			title: 'Weekly',
			recurrenceOverrides: {
				'2026-03-09T09:00:00': sealed,
				'2026-03-16T09:00:00': { excluded: true }
			}
		} as never);
		expect(opened.recurrenceOverrides).toEqual({
			'2026-03-09T09:00:00': {
				title: 'Moved',
				description: 'Bring the contract',
				location: 'Room 4'
			},
			'2026-03-16T09:00:00': { excluded: true }
		});
	}, 30000);

	it('passes a change with no text, and stops when the caller has no key', async () => {
		const timeOnly = { title: 'Moved' };
		expect(await encryptSharedOverrideFields(timeOnly, RESOURCE_ID)).toBe(timeOnly);
		expect(h.fetchCurrentResourceKey).not.toHaveBeenCalled();

		h.fetchCurrentResourceKey.mockResolvedValue(null);
		await expect(encryptSharedOverrideFields({ location: 'Room 4' }, RESOURCE_ID)).rejects.toThrow(
			'You do not have a key for this shared calendar'
		);
	});

	it('shows a placeholder when the member has no key of that version', async () => {
		const resource = await resourceKeypair();
		h.fetchCurrentResourceKey.mockResolvedValue({
			version: 5,
			privateKeyArmor: resource.privateKey
		});
		const sealed = await encryptSharedOverrideFields({ description: 'Earlier' }, RESOURCE_ID);
		h.fetchResourceKeys.mockResolvedValue([{ version: 6, privateKeyArmor: resource.privateKey }]);
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

		const opened = await decryptSharedEventFields({
			id: 's',
			recurrenceOverrides: { '2026-03-09T09:00:00': sealed }
		} as never);
		logged.mockRestore();

		const text = String(opened.recurrenceOverrides?.['2026-03-09T09:00:00'].description);
		expect(text).not.toContain('BEGIN PGP');
		expect(text).not.toBe('Earlier');
	}, 30000);
});

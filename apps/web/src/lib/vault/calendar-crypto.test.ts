import { describe, it, expect, vi, beforeEach } from 'vitest';

// Vault API: encryptEventFields/decryptEventFields use ensureMailKey() + mailPrivateKey.
vi.mock('$lib/vault/vault.svelte.js', () => ({
	vault: { ensureMailKey: async () => true, mailPrivateKey: null }
}));

const encryptCalls = vi.hoisted(() => [] as unknown[]);
const decryptFails = vi.hoisted(() => ({ next: false }));
/** A stand-in key with one classical and one ML-KEM subkey, newest last. */
const twoSubkeys = (id: string) => ({
	armor: id,
	subkeys: [
		{ keyPacket: { algorithm: 'ecdh' }, getKeyID: () => `${id}-classical` },
		{ keyPacket: { algorithm: 'pqc_mlkem_x25519' }, getKeyID: () => `${id}-pq` }
	]
});

vi.mock('openpgp', () => ({
	createMessage: async () => ({}),
	encrypt: async (opts: unknown) => {
		encryptCalls.push(opts);
		return '-----BEGIN PGP MESSAGE-----\nencrypted\n-----END PGP MESSAGE-----';
	},
	readMessage: async () => ({}),
	decrypt: async () => {
		if (decryptFails.next) {
			decryptFails.next = false;
			throw new Error('Session key decryption failed');
		}
		return { data: '{"description":"Secret meeting notes","location":"Room B"}' };
	}
}));

vi.mock('$lib/api/vault.js', () => ({
	getPublicKey: async () => ({
		publicKeyArmor: '-----BEGIN PGP PUBLIC KEY-----\nkey\n-----END PGP PUBLIC KEY-----'
	})
}));

const mockPubKey = twoSubkeys('mock-key');
vi.mock('$lib/vault/openpgp.js', () => ({
	readPublicKey: async () => mockPubKey
}));

// Mock key lookup: Faral users have keys, external users don't
vi.mock('$lib/vault/keys.js', () => ({
	lookupRecipientKey: async (email: string) => {
		if (email.includes('faralmail.com')) {
			return { email, status: 'verified', publicKey: twoSubkeys('attendee-key') };
		}
		if (email.includes('lookup-down')) return { email, status: 'error', publicKey: null };
		if (email.includes('revoked'))
			return { email, status: 'blocked', publicKey: null, reason: 'revoked' };
		return { email, status: 'portal', publicKey: null };
	}
}));

import { vault } from '$lib/vault/vault.svelte.js';
import {
	NoKeyForAttendeeError,
	encryptEventFields,
	encryptOverrideFields,
	splitOverride,
	decryptOverrides,
	decryptEventFields,
	decryptEventList
} from './calendar-crypto.js';
import type { CalendarEvent, CreateCalendarEventRequest } from '$lib/api/types.js';

// A fake mail private key whose toPublic() returns a usable encryption key.
const unlockedMailKey = { toPublic: () => mockPubKey } as any;

describe('encryptEventFields', () => {
	beforeEach(() => {
		(vault as any).mailPrivateKey = null;
	});

	it('throws when no mail key is available (vault locked)', async () => {
		const req: CreateCalendarEventRequest = {
			calendarId: 'cal-1',
			title: 'Meeting',
			start: '2026-03-15T10:00:00Z',
			description: 'Secret notes',
			location: 'Room B'
		};
		// Must refuse rather than emit sensitive fields as plaintext.
		await expect(encryptEventFields(req)).rejects.toThrow('Encryption key not available');
	});

	it('encrypts to the user alone when asked, even with an attendee who has no key', async () => {
		(vault as any).mailPrivateKey = unlockedMailKey;
		const req: CreateCalendarEventRequest = {
			calendarId: 'cal-1',
			title: 'Invitation',
			start: '2026-11-18T14:00:00',
			description: 'Agenda',
			location: 'Main Street 1',
			participants: {
				organizer: { calendarAddress: 'mailto:host@external.example', roles: { owner: true } }
			}
		};
		// For everyone on the event it cannot be encrypted, and there is no unencrypted form.
		await expect(encryptEventFields(req)).rejects.toThrow(
			/host@external\.example has no encryption key/
		);
		const own = await encryptEventFields(req, { selfOnly: true });
		expect(own.description?.startsWith('[FARAL_ENCRYPTED]')).toBe(true);
		expect(own.location).toBeUndefined();
		expect(own.title).toBe('Invitation');
	});

	it('encrypts for organizer only when no attendees', async () => {
		(vault as any).mailPrivateKey = unlockedMailKey;
		const req: CreateCalendarEventRequest = {
			calendarId: 'cal-1',
			title: 'Personal',
			start: '2026-03-15T10:00:00Z',
			description: 'Private notes'
		};
		const result = await encryptEventFields(req);
		expect(result.description).toContain('[FARAL_ENCRYPTED]');
		expect(result.title).toBe('Personal');
	});

	it('encrypts for all Faral attendees', async () => {
		(vault as any).mailPrivateKey = unlockedMailKey;
		const req: CreateCalendarEventRequest = {
			calendarId: 'cal-1',
			title: 'Team sync',
			start: '2026-03-15T10:00:00Z',
			description: 'Discuss roadmap',
			participants: {
				p1: { email: 'zq2-bix@faralmail.com', roles: { attendee: true } }
			}
		};
		encryptCalls.length = 0;
		const result = await encryptEventFields(req);
		expect(result.description).toContain('[FARAL_ENCRYPTED]');
		// Each key is encrypted to by its post-quantum subkey, not the classical one.
		expect((encryptCalls[0] as { encryptionKeyIDs: string[] }).encryptionKeyIDs).toEqual([
			'mock-key-pq',
			'attendee-key-pq'
		]);
	});

	it('refuses to save details when an attendee has no key, and says who', async () => {
		(vault as any).mailPrivateKey = unlockedMailKey;
		const req: CreateCalendarEventRequest = {
			calendarId: 'cal-1',
			title: 'External meeting',
			start: '2026-03-15T10:00:00Z',
			description: 'Sensitive agenda',
			participants: {
				p1: { email: 'zq2-bix@faralmail.com', roles: { attendee: true } },
				p2: { email: 'guest@example.com', roles: { attendee: true } }
			}
		};
		// There is no unencrypted form: the save stops and names the attendee.
		await expect(encryptEventFields(req)).rejects.toThrow(
			/guest@example\.com has no encryption key/
		);
		await expect(encryptEventFields(req)).rejects.toBeInstanceOf(NoKeyForAttendeeError);

		// Without a description or location there is nothing to protect, and the event saves.
		const bare = await encryptEventFields({ ...req, description: undefined });
		expect(bare.description).toBeUndefined();
	});

	it('refuses to save when an attendee key could not be checked or is unusable', async () => {
		(vault as any).mailPrivateKey = unlockedMailKey;
		for (const [attendee, message] of [
			['someone@lookup-down.example', "Couldn't check the encryption key"],
			['someone@revoked.example', "can't be used: revoked"]
		]) {
			const req: CreateCalendarEventRequest = {
				calendarId: 'cal-1',
				title: 'Meeting',
				start: '2026-03-15T10:00:00Z',
				description: 'Sensitive agenda',
				participants: { p1: { email: attendee, roles: { attendee: true } } }
			};
			await expect(encryptEventFields(req)).rejects.toThrow(message);
		}
	});

	it('does not encrypt when no sensitive fields', async () => {
		(vault as any).mailPrivateKey = unlockedMailKey;
		const req: CreateCalendarEventRequest = {
			calendarId: 'cal-1',
			title: 'Quick sync',
			start: '2026-03-15T10:00:00Z'
		};
		const result = await encryptEventFields(req);
		expect(result.title).toBe('Quick sync');
		expect(result.description).toBeUndefined();
	});
});

describe('decryptEventFields', () => {
	beforeEach(() => {
		(vault as any).mailPrivateKey = null;
	});

	it('returns unchanged event when vault is locked', async () => {
		const event = { id: '1', description: '[FARAL_ENCRYPTED]data' } as CalendarEvent;
		const result = await decryptEventFields(event);
		expect(result.description).toBe('[FARAL_ENCRYPTED]data');
	});

	it('returns unchanged event when description is not encrypted', async () => {
		(vault as any).mailPrivateKey = {} as any;
		const event = { id: '1', description: 'Regular description' } as CalendarEvent;
		const result = await decryptEventFields(event);
		expect(result.description).toBe('Regular description');
	});

	it('decrypts description and location when vault is unlocked', async () => {
		(vault as any).mailPrivateKey = {} as any;
		const event = {
			id: '1',
			title: 'Meeting',
			description: '[FARAL_ENCRYPTED]pgp-data'
		} as CalendarEvent;
		const result = await decryptEventFields(event);
		expect(result.title).toBe('Meeting');
		expect(result.description).toBe('Secret meeting notes');
		expect(result.location).toBe('Room B');
	});

	// An event that does not open is shown as locked. The ciphertext is never shown as the text.
	it('shows a placeholder when the event cannot be decrypted', async () => {
		(vault as any).mailPrivateKey = {} as any;
		decryptFails.next = true;
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const event = {
			id: '1',
			title: 'Meeting',
			description: '[FARAL_ENCRYPTED]pgp-data'
		} as CalendarEvent;
		const result = await decryptEventFields(event);
		logged.mockRestore();
		expect(result.title).toBe('Meeting');
		expect(result.description).toBe('(encrypted — unlock vault to view)');
		expect(result.description).not.toContain('pgp-data');
	});
});

describe('decryptEventList', () => {
	it('returns unchanged list when vault is locked', async () => {
		(vault as any).mailPrivateKey = null;
		const events = [{ id: '1', description: '[FARAL_ENCRYPTED]data' } as CalendarEvent];
		const result = await decryptEventList(events);
		expect(result[0].description).toBe('[FARAL_ENCRYPTED]data');
	});

	it('decrypts all events when vault is unlocked', async () => {
		(vault as any).mailPrivateKey = {} as any;
		const events = [
			{ id: '1', description: '[FARAL_ENCRYPTED]data1' } as CalendarEvent,
			{ id: '2', description: 'plain description' } as CalendarEvent
		];
		const result = await decryptEventList(events);
		expect(result[0].description).toBe('Secret meeting notes');
		expect(result[1].description).toBe('plain description');
	});
});

// A change to one occurrence of a recurring event carries its own description and location.
// They are protected as those of the event are.
describe('a change to one occurrence', () => {
	const attendees = { a: { email: 'zq5-anv@faralmail.com' } } as never;

	beforeEach(() => {
		(vault as any).mailPrivateKey = unlockedMailKey;
		encryptCalls.length = 0;
	});

	it('encrypts the description and the location, and leaves the title and the times', async () => {
		const sealed = await encryptOverrideFields(
			{ title: 'Moved', start: '2026-03-09T10:00:00', description: 'Private', location: 'Room 4' },
			attendees
		);
		expect(sealed.title).toBe('Moved');
		expect(sealed.start).toBe('2026-03-09T10:00:00');
		expect(String(sealed.description).startsWith('[FARAL_ENCRYPTED]')).toBe(true);
		expect('location' in sealed).toBe(false);
		expect(JSON.stringify(sealed)).not.toContain('Private');
		expect(JSON.stringify(sealed)).not.toContain('Room 4');
		// To the user and to the attendee.
		expect((encryptCalls[0] as { encryptionKeys: unknown[] }).encryptionKeys).toHaveLength(2);
	});

	it('encrypts a location alone', async () => {
		const sealed = await encryptOverrideFields({ location: 'Room 4' }, undefined);
		expect(String(sealed.description).startsWith('[FARAL_ENCRYPTED]')).toBe(true);
		expect('location' in sealed).toBe(false);
	});

	it('passes a change with no text to protect', async () => {
		const timeOnly = { title: 'Moved', duration: 'PT2H' };
		expect(await encryptOverrideFields(timeOnly, attendees)).toBe(timeOnly);
		const emptied = { description: '', location: '' };
		expect(await encryptOverrideFields(emptied, attendees)).toBe(emptied);
		expect(encryptCalls).toHaveLength(0);
	});

	it('keeps an emptied field with the encrypted text, so that it still empties the field', () => {
		expect(splitOverride({ title: 'T', description: '', location: 'Room 4' })).toEqual({
			sensitive: { description: '', location: 'Room 4' },
			rest: { title: 'T' }
		});
		expect(splitOverride({ title: 'T' })).toBeNull();
		expect(splitOverride({ description: 42 as never })).toBeNull();
	});

	it('stops when the event is not known, the vault is locked or an attendee has no key', async () => {
		await expect(encryptOverrideFields({ description: 'Private' }, null)).rejects.toThrow(
			'This event is not loaded'
		);
		// With no text there is nothing that needs the attendees.
		expect(await encryptOverrideFields({ title: 'Moved' }, null)).toEqual({ title: 'Moved' });

		await expect(
			encryptOverrideFields({ description: 'Private' }, {
				a: { email: 'someone@external.example' }
			} as never)
		).rejects.toBeInstanceOf(NoKeyForAttendeeError);

		(vault as any).mailPrivateKey = null;
		await expect(encryptOverrideFields({ description: 'Private' }, attendees)).rejects.toThrow(
			'Encryption key not available'
		);
		expect(encryptCalls).toHaveLength(0);
	});

	it('is decrypted with the event, also when the event has no description', async () => {
		(vault as any).mailPrivateKey = {} as any;
		const event = {
			id: 's',
			title: 'Weekly',
			recurrenceOverrides: {
				'2026-03-09T09:00:00': { title: 'Moved', description: '[FARAL_ENCRYPTED]pgp-data' },
				'2026-03-16T09:00:00': { excluded: true },
				'2026-03-23T09:00:00': { description: 'Saved before the fix', location: 'Old room' }
			}
		} as unknown as CalendarEvent;

		const result = await decryptEventFields(event);

		expect(result.recurrenceOverrides).toEqual({
			'2026-03-09T09:00:00': {
				title: 'Moved',
				description: 'Secret meeting notes',
				location: 'Room B'
			},
			'2026-03-16T09:00:00': { excluded: true },
			'2026-03-23T09:00:00': { description: 'Saved before the fix', location: 'Old room' }
		});
	});

	it('shows a placeholder for a change that does not open, never the ciphertext', async () => {
		(vault as any).mailPrivateKey = {} as any;
		decryptFails.next = true;
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const result = await decryptEventFields({
			id: 's',
			recurrenceOverrides: { '2026-03-09T09:00:00': { description: '[FARAL_ENCRYPTED]pgp-data' } }
		} as unknown as CalendarEvent);
		logged.mockRestore();
		expect(result.recurrenceOverrides?.['2026-03-09T09:00:00'].description).toBe(
			'(encrypted — unlock vault to view)'
		);
	});

	it('sets only the fields that the change holds', async () => {
		const event = {
			id: 's',
			recurrenceOverrides: {
				a: { title: 'T', description: 'cipher-1' },
				b: { description: 'cipher-2' }
			}
		} as unknown as CalendarEvent;
		const result = await decryptOverrides(
			event,
			async (text) => (text === 'cipher-1' ? { location: 'Room 4' } : { description: '' }),
			() => 'unreadable'
		);
		// A change of the location alone does not touch the description of the occurrence.
		expect(result.recurrenceOverrides).toEqual({
			a: { title: 'T', location: 'Room 4' },
			b: { description: '' }
		});
		// Nothing to decrypt: the same object comes back.
		const plain = {
			id: 'p',
			recurrenceOverrides: { a: { title: 'T' } }
		} as unknown as CalendarEvent;
		expect(
			await decryptOverrides(
				plain,
				async () => null,
				() => 'x'
			)
		).toBe(plain);
	});
});

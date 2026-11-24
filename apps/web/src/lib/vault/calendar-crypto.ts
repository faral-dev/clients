import { translate as faralTranslate } from '@faral/i18n';
/**
 * Calendar E2EE: encrypt event description and location before storage.
 *
 * Uses multi-recipient PGP encryption so all attendees with PGP keys
 * can decrypt the event details. This is intentional — AES content keys
 * are user-scoped and can't support shared calendar events.
 *
 * Encrypted: description, location
 * Plaintext: title, start, end, duration, timeZone, recurrenceRules,
 *            participants, organizerCalendarAddress, calendarIds
 */

import { postQuantumEncryptionKeyIDs } from '@faral/keys/post-quantum';
import type {
	CalendarEvent,
	CreateCalendarEventRequest,
	UpdateCalendarEventRequest,
	Participant
} from '$lib/api/types.js';
import { vault } from '$lib/vault/vault.svelte.js';

const ENCRYPTED_FIELDS = ['description', 'location'] as const;
const MARKER_PGP = '[FARAL_ENCRYPTED]';

interface EncryptedEventData {
	description?: string;
	location?: string;
}

function participantEmails(participants?: Record<string, Participant>): string[] {
	if (!participants) return [];
	const emails: string[] = [];
	for (const p of Object.values(participants)) {
		const email =
			p.email ||
			p.sendTo?.imip?.replace(/^mailto:/i, '') ||
			p.calendarAddress?.replace(/^mailto:/i, '');
		if (email) emails.push(email.toLowerCase());
	}
	return emails;
}

/** An attendee has no encryption key, so an event with a description or location cannot be saved. */
export class NoKeyForAttendeeError extends Error {
	constructor(readonly email: string) {
		super(
			`${email} has no encryption key, so the description and location can't be shared with them. Remove the description and location, or remove ${email} from the event.`
		);
		this.name = 'NoKeyForAttendeeError';
	}
}

/**
 * Encrypt the description and the location of an event to the user and to every attendee.
 * Returns the text that goes in the `description` field.
 *
 * It stops when a key is missing, could not be looked up or was refused: there is no
 * unencrypted form of these fields.
 */
async function sealEventData(
	sensitive: EncryptedEventData,
	participants: Record<string, Participant> | undefined,
	options: { selfOnly?: boolean }
): Promise<string> {
	await vault.ensureMailKey();
	if (!vault.mailPrivateKey) {
		throw new Error('Encryption key not available. Please log out and log back in.');
	}

	const { lookupRecipientKey } = await import('./keys.js');

	// Use the mail key for encryption (matches encrypt-on-arrival key).
	const organizerKey = vault.mailPrivateKey.toPublic();
	const encryptionKeys: any[] = [organizerKey];

	// Look up attendee PGP keys
	const attendeeEmails = options.selfOnly ? [] : participantEmails(participants);
	for (const email of attendeeEmails) {
		const info = await lookupRecipientKey(email);
		// A lookup that failed, or a key that was refused, says nothing about whether the
		// attendee has one. The save stops; the details are never stored in the clear.
		if (info.status === 'error' || info.status === 'blocked') {
			throw new Error(
				info.status === 'error'
					? `Couldn't check the encryption key for ${email}. Try again.`
					: `The encryption key for ${email} can't be used${info.reason ? `: ${info.reason}` : ''}.`
			);
		}
		if (!info.publicKey) {
			// There is no unencrypted form of an event. An attendee without a key cannot be
			// given the description or the location, so the save stops and says who it is.
			throw new NoKeyForAttendeeError(email);
		}
		encryptionKeys.push(info.publicKey);
	}

	const { createMessage, encrypt } = await import('openpgp');
	const message = await createMessage({ text: JSON.stringify(sensitive) });
	// To the post-quantum subkey of every key that has one, as mail and drafts do.
	const encrypted = (await encrypt({
		message,
		encryptionKeys,
		encryptionKeyIDs: postQuantumEncryptionKeyIDs(encryptionKeys),
		format: 'armored'
	})) as string;

	return `${MARKER_PGP}${encrypted}`;
}

/**
 * Encrypt sensitive event fields before sending to API.
 * Uses multi-recipient PGP so all attendees can decrypt.
 *
 * `selfOnly` encrypts to the user's own key and ignores the participants. Use it for a copy only
 * the user reads, such as an invitation added from a mail: the organizer keeps their own copy,
 * so an attendee without a key must not turn this copy into plaintext.
 */
export async function encryptEventFields<
	T extends CreateCalendarEventRequest | UpdateCalendarEventRequest
>(req: T, options: { selfOnly?: boolean } = {}): Promise<T> {
	await vault.ensureMailKey();
	if (!vault.mailPrivateKey) {
		throw new Error('Encryption key not available. Please log out and log back in.');
	}

	const sensitive: EncryptedEventData = {};
	const cleaned = { ...req };
	let hasSensitive = false;

	for (const field of ENCRYPTED_FIELDS) {
		if (field in cleaned && (cleaned as any)[field]) {
			(sensitive as any)[field] = (cleaned as any)[field];
			(cleaned as any)[field] = undefined;
			hasSensitive = true;
		}
	}

	if (!hasSensitive) return cleaned;

	cleaned.description = await sealEventData(sensitive, (req as any).participants, options);
	return cleaned;
}

/**
 * Encrypt the description and the location of a change to one occurrence of a recurring
 * event, for the attendees of that event. The other fields of the change (the title and the
 * times) are not encrypted in any event, and pass through.
 *
 * A change that only empties these fields holds nothing to protect and passes through.
 * `participants` is the attendees of the event, or `null` when the event is not known.
 */
export async function encryptOverrideFields(
	override: Record<string, unknown>,
	participants: Record<string, Participant> | undefined | null
): Promise<Record<string, unknown>> {
	const split = splitOverride(override);
	if (!split) return override;
	// `null`: the caller does not know the event, so it does not know the attendees.
	if (participants === null) {
		throw new Error('This event is not loaded. Reload the calendar and try again.');
	}
	return {
		...split.rest,
		description: await sealEventData(split.sensitive, participants, {})
	};
}

/**
 * The description and the location of a change to one occurrence, apart from the rest. An
 * emptied field stays in the encrypted part, so that it still empties the field of that
 * occurrence. Null when there is no text to protect.
 */
export function splitOverride(
	override: Record<string, unknown>
): { sensitive: EncryptedEventData; rest: Record<string, unknown> } | null {
	const sensitive: EncryptedEventData = {};
	const rest = { ...override };
	let hasText = false;
	for (const field of ENCRYPTED_FIELDS) {
		const value = rest[field];
		if (typeof value !== 'string') continue;
		sensitive[field] = value;
		delete rest[field];
		if (value) hasText = true;
	}
	return hasText ? { sensitive, rest } : null;
}

/**
 * Decrypt the changes to single occurrences of an event. `open` returns the encrypted fields
 * of a description, or null when the description is not encrypted (a change saved before
 * 2026-11-23 is not).
 */
export async function decryptOverrides(
	event: CalendarEvent,
	open: (description: string) => Promise<EncryptedEventData | null>,
	unreadable: () => string
): Promise<CalendarEvent> {
	const overrides = event.recurrenceOverrides;
	if (!overrides) return event;
	let changed = false;
	const next: NonNullable<CalendarEvent['recurrenceOverrides']> = {};
	for (const [date, override] of Object.entries(overrides)) {
		next[date] = override;
		if (typeof override?.description !== 'string' || !override.description) continue;
		let data: EncryptedEventData | null;
		try {
			data = await open(override.description);
		} catch (err) {
			console.error('Failed to decrypt a change to one occurrence:', err);
			next[date] = { ...override, description: unreadable() };
			changed = true;
			continue;
		}
		if (!data) continue;
		const opened: Record<string, unknown> = { ...override };
		delete opened.description;
		if (typeof data.description === 'string') opened.description = data.description;
		if (typeof data.location === 'string') opened.location = data.location;
		next[date] = opened;
		changed = true;
	}
	return changed ? { ...event, recurrenceOverrides: next } : event;
}

/** The encrypted fields in a description, or null when it is not encrypted. */
async function openEventData(description: string): Promise<EncryptedEventData | null> {
	if (!description.startsWith(MARKER_PGP)) return null;
	const { readMessage, decrypt } = await import('openpgp');
	const message = await readMessage({ armoredMessage: description.replace(MARKER_PGP, '') });
	const result = await decrypt({ message, decryptionKeys: vault.mailPrivateKeys });
	return JSON.parse(result.data as string);
}

/**
 * Decrypt sensitive fields from a calendar event, and from the changes to its single
 * occurrences.
 */
export async function decryptEventFields(event: CalendarEvent): Promise<CalendarEvent> {
	await vault.ensureMailKey();
	if (!vault.mailPrivateKey) return event;

	let opened = event;
	if (event.description?.startsWith(MARKER_PGP)) {
		try {
			const sensitive = (await openEventData(event.description)) ?? {};
			opened = {
				...event,
				description: sensitive.description ?? '',
				location: sensitive.location ?? event.location
			};
		} catch (err) {
			console.error('Failed to decrypt event:', err);
			opened = { ...event, description: faralTranslate('helper.32cc072c0436e52f') };
		}
	}

	return decryptOverrides(opened, openEventData, () => faralTranslate('helper.32cc072c0436e52f'));
}

/**
 * Decrypt a list of calendar events.
 */
export async function decryptEventList(events: CalendarEvent[]): Promise<CalendarEvent[]> {
	await vault.ensureMailKey();
	if (!vault.mailPrivateKey) return events;
	return Promise.all(events.map(decryptEventFields));
}

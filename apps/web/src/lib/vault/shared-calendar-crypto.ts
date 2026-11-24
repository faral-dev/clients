import { translate as faralTranslate } from '@faral/i18n';
/**
 * Shared-calendar E2EE (shared-resources Phase 3).
 *
 * A personal event is encrypted to the attendees' Mail keys (`calendar-crypto.ts`): the
 * reader set is the attendee list, and it is fixed when the event is written. That does not
 * work for a shared calendar, where the reader set is the resource's membership and changes
 * over time — a member who joins tomorrow must be able to read what was written today.
 *
 * So a shared event is encrypted to the **shared resource's key** instead: everyone who
 * holds the resource private key for that version can read it, and membership changes are a
 * key-wrapping problem (Phase 2) rather than a re-encryption problem.
 *
 * The version the event was encrypted under is written into the marker, because a resource
 * key rotates whenever a member leaves. Members keep every version they are entitled to, so
 * an event written under v3 stays readable after the key moves to v4 — and the member who
 * left before v4 never receives the v4 key, so anything written afterwards is closed to them.
 *
 * Encrypted: description, location (the same fields as a personal event).
 * Plaintext: title, times, recurrence, participants — Stalwart needs them for scheduling.
 */

import type {
	CalendarEvent,
	CreateCalendarEventRequest,
	UpdateCalendarEventRequest
} from '$lib/api/types.js';
import { fetchCurrentResourceKey, fetchResourceKeys } from '$lib/kms/resource-crypto.js';
import { decryptOverrides, splitOverride } from './calendar-crypto.js';

const ENCRYPTED_FIELDS = ['description', 'location'] as const;

/** `[FARAL_SHARED:<resourceId>:<version>]` — self-describing so a reader knows which key. */
const MARKER_PREFIX = '[FARAL_SHARED:';
const MARKER_SUFFIX = ']';

interface EncryptedEventData {
	description?: string;
	location?: string;
}

export function buildMarker(resourceId: string, version: number): string {
	return `${MARKER_PREFIX}${resourceId}:${version}${MARKER_SUFFIX}`;
}

/** Parse a shared-event marker. Returns null for anything that isn't one. */
export function parseMarker(
	value: string
): { resourceId: string; version: number; body: string } | null {
	if (!value.startsWith(MARKER_PREFIX)) return null;
	const end = value.indexOf(MARKER_SUFFIX);
	if (end === -1) return null;
	const [resourceId, rawVersion] = value.slice(MARKER_PREFIX.length, end).split(':');
	const version = Number(rawVersion);
	if (!resourceId || !Number.isInteger(version) || version < 1) return null;
	return { resourceId, version, body: value.slice(end + MARKER_SUFFIX.length) };
}

/** True when the event carries shared-resource ciphertext. */
export function isSharedEncryptedEvent(event: Pick<CalendarEvent, 'description'>): boolean {
	return !!event.description && parseMarker(event.description) !== null;
}

/**
 * Encrypt an event's sensitive fields to a shared calendar's current resource key.
 *
 * Fails loudly when the caller holds no key for the resource: writing the event in the clear
 * because the key is missing would silently leak it to the server.
 */
export async function encryptSharedEventFields<
	T extends CreateCalendarEventRequest | UpdateCalendarEventRequest
>(req: T, resourceId: string): Promise<T> {
	const key = await fetchCurrentResourceKey(resourceId, 'calendar');
	if (!key) {
		throw new Error('You do not have a key for this shared calendar');
	}

	const sensitive: EncryptedEventData = {};
	const cleaned = { ...req } as T & EncryptedEventData;
	let hasSensitive = false;

	for (const field of ENCRYPTED_FIELDS) {
		const value = (cleaned as Record<string, unknown>)[field];
		if (value) {
			sensitive[field] = value as string;
			(cleaned as Record<string, unknown>)[field] = undefined;
			hasSensitive = true;
		}
	}
	if (!hasSensitive) return cleaned;

	cleaned.description = await sealSharedEventData(sensitive, resourceId, key);
	return cleaned;
}

async function sealSharedEventData(
	sensitive: EncryptedEventData,
	resourceId: string,
	key: { privateKeyArmor: string; version: number }
): Promise<string> {
	const { readPrivateKey, createMessage, encrypt } = await import('openpgp');
	const resourceKey = await readPrivateKey({ armoredKey: key.privateKeyArmor });
	const armored = (await encrypt({
		message: await createMessage({ text: JSON.stringify(sensitive) }),
		encryptionKeys: resourceKey.toPublic(),
		format: 'armored'
	})) as string;
	return `${buildMarker(resourceId, key.version)}${armored}`;
}

/**
 * Encrypt the description and the location of a change to one occurrence of a recurring
 * event in a shared calendar, to the calendar's current key. It fails when the caller holds
 * no key for the calendar.
 */
export async function encryptSharedOverrideFields(
	override: Record<string, unknown>,
	resourceId: string
): Promise<Record<string, unknown>> {
	const split = splitOverride(override);
	if (!split) return override;
	const key = await fetchCurrentResourceKey(resourceId, 'calendar');
	if (!key) {
		throw new Error('You do not have a key for this shared calendar');
	}
	return {
		...split.rest,
		description: await sealSharedEventData(split.sensitive, resourceId, key)
	};
}

/**
 * Decrypt a shared-calendar event. Events without a shared marker pass through untouched, so
 * this is safe to run over a mixed list.
 *
 * A member who has no key for the event's version — they joined after a rotation and the
 * event predates it, or they are reading an event they were never entitled to — gets a
 * placeholder rather than an error, so one unreadable event doesn't blank the calendar.
 */
export async function decryptSharedEventFields(event: CalendarEvent): Promise<CalendarEvent> {
	let opened = event;
	const marker = event.description ? parseMarker(event.description) : null;
	if (marker) {
		try {
			const sensitive = await openSharedEventData(event.description!);
			opened =
				sensitive === NO_KEY
					? { ...event, description: faralTranslate('helper.daa2485bf5ade4d8') }
					: {
							...event,
							description: sensitive?.description ?? '',
							location: sensitive?.location ?? event.location
						};
		} catch (err) {
			console.error('Failed to decrypt shared calendar event:', err);
			opened = { ...event, description: faralTranslate('helper.e40e90fe3f985ef8') };
		}
	}

	// The changes to single occurrences. One that this member has no key for is shown as
	// unreadable, as the event itself is.
	return decryptOverrides(
		opened,
		async (description) => {
			const data = await openSharedEventData(description);
			if (data === NO_KEY) throw new Error('no key for this version');
			return data;
		},
		() => faralTranslate('helper.e40e90fe3f985ef8')
	);
}

/** This member holds no key of the version that the text was encrypted with. */
const NO_KEY = Symbol('no key');

/** The encrypted fields in a description, null when it is not encrypted, or NO_KEY. */
async function openSharedEventData(
	description: string
): Promise<EncryptedEventData | null | typeof NO_KEY> {
	const marker = parseMarker(description);
	if (!marker) return null;
	const versions = await fetchResourceKeys(marker.resourceId, 'calendar');
	const match = versions.find((v) => v.version === marker.version);
	if (!match) return NO_KEY;

	const { readPrivateKey, readMessage, decrypt } = await import('openpgp');
	const resourceKey = await readPrivateKey({ armoredKey: match.privateKeyArmor });
	const result = await decrypt({
		message: await readMessage({ armoredMessage: marker.body }),
		decryptionKeys: resourceKey
	});
	return JSON.parse(result.data as string);
}

/** Decrypt a list of events, leaving non-shared ones untouched. */
export async function decryptSharedEventList(events: CalendarEvent[]): Promise<CalendarEvent[]> {
	return Promise.all(events.map(decryptSharedEventFields));
}

/**
 * Writing an invitation from mail into the user's own calendar. Shared by the invite card (the
 * user clicks) and the background processor in `itip-inbox.ts` (no click), so both write the same
 * event the same way.
 */

import {
	createCalendarEvent,
	findCalendarEventByUID,
	getCalendars,
	updateCalendarEvent
} from '$lib/api/calendar.js';
import { APIError } from '$lib/api/client.js';
import type { CalendarEvent, RecurrenceRule } from '$lib/api/types.js';
import { encryptEventFields } from '$lib/vault/calendar-crypto.js';
import {
	attendeeKey,
	durationSeconds,
	inviteToEventRequest,
	rruleToRecurrence,
	type InvitePerson,
	type ParsedInvite
} from './invite.js';

export async function personalCalendarId(): Promise<string> {
	const calendars = await getCalendars();
	if (!calendars.length) throw new Error('You have no calendar to add this to');
	return calendars[0].id;
}

/**
 * Add an invite to the user's calendar and return the event id. If a copy with the same UID was
 * added meanwhile (another tab, another device), answer on that copy instead.
 */
export async function addInviteToCalendar(invite: ParsedInvite, me: InvitePerson): Promise<string> {
	// Only the user reads this copy, so notes and location are encrypted to the user's key even
	// when the organizer has none (see encryptEventFields).
	const request = await encryptEventFields(
		inviteToEventRequest(invite, await personalCalendarId(), me),
		{ selfOnly: true }
	);
	try {
		return (await createCalendarEvent(request)).id;
	} catch (err) {
		if (err instanceof APIError && err.status === 409) {
			const copy = await findCalendarEventByUID(invite.uid);
			if (copy) return copy.id;
		}
		throw err;
	}
}

function ruleKey(rule: RecurrenceRule | null | undefined): string {
	if (!rule) return '';
	const days = (rule.byDay ?? [])
		.map((d) => d.day.toLowerCase())
		.sort()
		.join(',');
	return [
		rule.frequency,
		rule.interval ?? 1,
		rule.count ?? '',
		(rule.until ?? '').slice(0, 19),
		days
	].join('|');
}

/**
 * Whether the invite moves the event in time: another start, length, zone or repeat pattern.
 * Then the user's earlier answer no longer holds and they are asked again.
 */
export function timingChanged(invite: ParsedInvite, copy: CalendarEvent): boolean {
	if ((copy.start ?? '').slice(0, 19) !== invite.start.slice(0, 19)) return true;
	if (durationSeconds(copy.duration ?? '') !== durationSeconds(invite.duration)) return true;
	if ((copy.timeZone || undefined) !== (invite.timeZone || undefined)) return true;
	const copyRule = copy.recurrenceRules?.[0] ?? copy.recurrenceRule ?? null;
	return ruleKey(copyRule) !== ruleKey(rruleToRecurrence(invite.rrule));
}

/**
 * Apply a newer version of an invite to the user's copy. When the time changed, the user's answer
 * goes back to needs-action: they may not be free at the new time. Returns whether it did.
 */
export async function applyInviteUpdate(
	invite: ParsedInvite,
	copy: CalendarEvent,
	myEmails: string[]
): Promise<{ answerReset: boolean }> {
	const reset = timingChanged(invite, copy);
	const participants = { ...(copy.participants ?? {}) };
	const mine = attendeeKey(copy, myEmails);
	const answerReset = reset && !!mine && participants[mine].participationStatus !== 'needs-action';
	if (reset && mine) {
		participants[mine] = { ...participants[mine], participationStatus: 'needs-action' };
	}
	const rule = rruleToRecurrence(invite.rrule);
	const request = await encryptEventFields(
		{
			title: invite.title || 'Invitation',
			start: invite.start,
			duration: invite.duration,
			timeZone: invite.timeZone,
			location: invite.location ?? '',
			description: invite.description ?? '',
			// An empty list removes a repeat the organizer dropped.
			recurrenceRules: rule ? [rule] : [],
			participants,
			sequence: invite.sequence
		},
		{ selfOnly: true }
	);
	await updateCalendarEvent(copy.id, request);
	return { answerReset };
}

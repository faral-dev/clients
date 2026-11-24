/**
 * Event participants for the calendar page: the attendee list the form edits, the JSCalendar
 * participant map it saves, and the current user's place in an invitation.
 *
 * The organizer has the owner or chair role. Stalwart adds stub participants that carry only a
 * name and a calendar address; they have no participation status, and the attendee list skips them.
 */
import type { CalendarEvent, Participant } from '$lib/api/types.js';

export type Invitee = { name: string; email: string };

export type GroupedInvitees = {
	organiser: Invitee[];
	accepted: Invitee[];
	tentative: Invitee[];
	needsAction: Invitee[];
	declined: Invitee[];
};

function bareAddress(address: string | undefined): string {
	return (address || '').replace('mailto:', '').toLowerCase();
}

function isOrganizerRole(p: Participant): boolean {
	return !!(p.roles?.owner || p.roles?.chair);
}

/** A participant's email address: its calendar address, else its iMIP address, else its email. */
export function getParticipantEmail(p: Participant): string {
	if (p.calendarAddress) return p.calendarAddress.replace('mailto:', '');
	if (p.sendTo?.imip) return p.sendTo.imip.replace('mailto:', '');
	return p.email || '';
}

/**
 * The attendees the form shows: neither the organizer (by role, or by `ownerAddress`) nor a stub.
 */
export function participantsToArray(
	p: Record<string, Participant> | undefined,
	ownerAddress: string | undefined
): Participant[] {
	if (!p) return [];
	const ownerEmail = bareAddress(ownerAddress);
	return Object.values(p).filter((v) => {
		if (isOrganizerRole(v)) return false;
		const email = getParticipantEmail(v).toLowerCase();
		if (email && email === ownerEmail) return false;
		return !!v.participationStatus;
	});
}

/**
 * The participant map to save: `owner` as the organizer, which JSCalendar and JMAP require, and
 * each attendee with an address. An attendee keeps its status; a new one needs action.
 */
export function arrayToParticipants(
	attendees: Participant[],
	owner: { email?: string; name?: string } | null | undefined
): { participants: Record<string, Participant>; organizerCalendarAddress?: string } {
	const map: Record<string, Participant> = {};
	let organizerCalendarAddress: string | undefined;
	const ownerEmail = owner?.email;
	if (ownerEmail) {
		organizerCalendarAddress = `mailto:${ownerEmail}`;
		map['organizer'] = {
			'@type': 'Participant',
			name: owner?.name || ownerEmail,
			calendarAddress: `mailto:${ownerEmail}`,
			roles: { owner: true, chair: true },
			participationStatus: 'accepted',
			expectReply: false
		};
	}
	attendees.forEach((a, i) => {
		const email = getParticipantEmail(a) || a.email || '';
		if (email) {
			map[`attendee-${i + 1}`] = {
				'@type': 'Participant',
				name: a.name || email,
				calendarAddress: `mailto:${email}`,
				sendTo: { imip: `mailto:${email}` },
				roles: { attendee: true },
				participationStatus: a.participationStatus || 'needs-action',
				expectReply: true
			};
		}
	});
	return { participants: map, organizerCalendarAddress };
}

/** Whether `userEmail` organizes the event, by its organizer address or by an organizer role. */
export function isOrganizer(event: CalendarEvent, userEmail: string | undefined): boolean {
	const user = userEmail?.toLowerCase();
	if (!user) return false;
	if (bareAddress(event.organizerCalendarAddress) === user) return true;
	if (!event.participants) return false;
	return Object.values(event.participants).some(
		(p) => getParticipantEmail(p).toLowerCase() === user && isOrganizerRole(p)
	);
}

/** `userEmail`'s entry among the event's attendees, or null when the user is not invited. */
export function attendeeEntry(
	event: CalendarEvent,
	userEmail: string | undefined
): { key: string; participant: Participant } | null {
	const user = userEmail?.toLowerCase();
	if (!user || !event.participants) return null;
	for (const [key, p] of Object.entries(event.participants)) {
		if (getParticipantEmail(p).toLowerCase() === user && !isOrganizerRole(p))
			return { key, participant: p };
	}
	return null;
}

/**
 * The event's participants by answer. The organizer is listed once: by role, and an attendee
 * entry with the organizer's address (`event.organizerCalendarAddress`, else `fallbackOwner`)
 * is dropped.
 */
export function groupInviteesByStatus(
	event: CalendarEvent,
	fallbackOwner: string | undefined
): GroupedInvitees {
	const groups: GroupedInvitees = {
		organiser: [],
		accepted: [],
		tentative: [],
		needsAction: [],
		declined: []
	};
	if (!event.participants) return groups;
	const ownerEmail = bareAddress(event.organizerCalendarAddress || fallbackOwner);
	for (const p of Object.values(event.participants)) {
		const email = getParticipantEmail(p);
		if (!email) continue;
		if (isOrganizerRole(p)) {
			groups.organiser.push({ name: p.name || email, email });
			continue;
		}
		if (!p.participationStatus) continue;
		if (email.toLowerCase() === ownerEmail) continue;
		const entry = { name: p.name || email, email };
		const status = p.participationStatus;
		if (status === 'accepted') groups.accepted.push(entry);
		else if (status === 'tentative') groups.tentative.push(entry);
		else if (status === 'declined') groups.declined.push(entry);
		else groups.needsAction.push(entry);
	}
	return groups;
}

/** Whether the event is a meeting: a participant has a role or a participation status. */
export function eventHasParticipants(event: CalendarEvent | null): boolean {
	if (!event?.participants) return false;
	return Object.values(event.participants).some(
		(p) => (p.roles && Object.keys(p.roles).length > 0) || !!p.participationStatus
	);
}

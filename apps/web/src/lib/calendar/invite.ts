/**
 * Invitations that arrive by mail (iTIP over iMIP, RFC 5546 / RFC 6047).
 *
 * The mail viewer finds the `text/calendar` part of a decrypted message, parses it here, and shows
 * an invite card. Parsing happens in the browser on purpose: the message is end-to-end encrypted,
 * so the invite text must not be uploaded to the server to be read (see
 * docs/designs/mail-invites.md).
 *
 * The parser reads only what the card needs. It accepts what Google, Outlook, Apple and Axigen
 * write: folded lines, quoted parameters (`TZID="Europe/Amsterdam"`), Windows zone names, UTC
 * times, all-day dates and attendees with no parameters.
 */

import type {
	CalendarEvent,
	CreateCalendarEventRequest,
	Participant,
	RecurrenceRule
} from '$lib/api/types.js';

export type InviteMethod = 'REQUEST' | 'CANCEL' | 'REPLY' | 'PUBLISH' | string;

export interface InvitePerson {
	email: string;
	name?: string;
	/** Lower case, as JSCalendar writes it: needs-action, accepted, tentative, declined. */
	status?: string;
}

export interface ParsedInvite {
	method: InviteMethod;
	uid: string;
	sequence: number;
	title: string;
	location?: string;
	description?: string;
	/** Wall-clock start in `timeZone`, as JSCalendar writes it: 2026-11-18T14:00:00. */
	start: string;
	/** IANA zone; undefined for a floating time or a zone this parser cannot name. */
	timeZone?: string;
	/** True when the invite named a zone this parser could not map; the time is then approximate. */
	unknownZone: boolean;
	allDay: boolean;
	/** ISO 8601 duration, e.g. PT1H or P1D. */
	duration: string;
	/** The RRULE as written, when the event repeats. */
	rrule?: string;
	cancelled: boolean;
	organizer?: InvitePerson;
	attendees: InvitePerson[];
	/** DTSTAMP as an ISO UTC time (2026-11-16T10:00:00Z): when the sender wrote this message. */
	stamp?: string;
	/** Set when the invite is for one occurrence of a series only (it has no series master). */
	recurrenceId?: string;
}

interface Property {
	name: string;
	params: Record<string, string>;
	value: string;
}

interface Component {
	type: string;
	props: Property[];
	children: Component[];
}

// Windows zone names Outlook and Exchange write, mapped as CLDR does (windowsZones.xml).
const WINDOWS_ZONES: Record<string, string> = {
	'W. Europe Standard Time': 'Europe/Berlin',
	'Romance Standard Time': 'Europe/Paris',
	'Central Europe Standard Time': 'Europe/Budapest',
	'Central European Standard Time': 'Europe/Warsaw',
	'GMT Standard Time': 'Europe/London',
	'Greenwich Standard Time': 'Atlantic/Reykjavik',
	'E. Europe Standard Time': 'Europe/Chisinau',
	'FLE Standard Time': 'Europe/Kiev',
	'GTB Standard Time': 'Europe/Bucharest',
	'Russian Standard Time': 'Europe/Moscow',
	'Eastern Standard Time': 'America/New_York',
	'Central Standard Time': 'America/Chicago',
	'Mountain Standard Time': 'America/Denver',
	'Pacific Standard Time': 'America/Los_Angeles',
	'India Standard Time': 'Asia/Calcutta',
	'China Standard Time': 'Asia/Shanghai',
	'Tokyo Standard Time': 'Asia/Tokyo',
	'AUS Eastern Standard Time': 'Australia/Sydney',
	'Singapore Standard Time': 'Asia/Singapore',
	UTC: 'Etc/UTC'
};

export function unfoldLines(text: string): string[] {
	return text
		.replace(/\r?\n[ \t]/g, '')
		.split(/\r?\n/)
		.filter((line) => line.length > 0);
}

/** Split at the first separator that is not inside a double-quoted parameter value. */
function splitOutsideQuotes(text: string, separator: string, limit = Infinity): string[] {
	const parts: string[] = [];
	let quoted = false;
	let current = '';
	for (const ch of text) {
		if (ch === '"') quoted = !quoted;
		if (ch === separator && !quoted && parts.length < limit - 1) {
			parts.push(current);
			current = '';
			continue;
		}
		current += ch;
	}
	parts.push(current);
	return parts;
}

function parseProperty(line: string): Property | null {
	const [head, ...rest] = splitOutsideQuotes(line, ':', 2);
	if (rest.length === 0) return null;
	const [name, ...paramParts] = splitOutsideQuotes(head, ';');
	const params: Record<string, string> = {};
	for (const part of paramParts) {
		const eq = part.indexOf('=');
		if (eq < 1) continue;
		params[part.slice(0, eq).toUpperCase()] = part.slice(eq + 1).replace(/^"|"$/g, '');
	}
	return { name: name.toUpperCase(), params, value: rest[0] };
}

function parseComponents(text: string): Component {
	const root: Component = { type: 'ROOT', props: [], children: [] };
	const stack: Component[] = [root];
	for (const line of unfoldLines(text)) {
		const prop = parseProperty(line);
		if (!prop) continue;
		const top = stack[stack.length - 1];
		if (prop.name === 'BEGIN') {
			const child: Component = { type: prop.value.toUpperCase().trim(), props: [], children: [] };
			top.children.push(child);
			stack.push(child);
		} else if (prop.name === 'END') {
			if (stack.length > 1) stack.pop();
		} else {
			top.props.push(prop);
		}
	}
	return root;
}

export function unescapeText(value: string): string {
	return value.replace(/\\([nN,;\\])/g, (_, ch: string) => (ch === 'n' || ch === 'N' ? '\n' : ch));
}

function prop(component: Component, name: string): Property | undefined {
	return component.props.find((p) => p.name === name);
}

function text(component: Component, name: string): string | undefined {
	const p = prop(component, name);
	const value = p ? unescapeText(p.value).trim() : '';
	return value || undefined;
}

function mailto(value: string): string {
	return value
		.trim()
		.replace(/^mailto:/i, '')
		.toLowerCase();
}

function person(p: Property): InvitePerson | null {
	const email = mailto(p.value);
	if (!email.includes('@')) return null;
	const name = p.params.CN?.trim();
	const status = p.params.PARTSTAT?.trim().toLowerCase();
	return {
		email,
		...(name && name.toLowerCase() !== email ? { name } : {}),
		...(status ? { status } : {})
	};
}

function isIanaZone(zone: string): boolean {
	try {
		new Intl.DateTimeFormat('en-US', { timeZone: zone });
		return true;
	} catch {
		return false;
	}
}

/** The IANA name for a TZID, or undefined when the zone has no name this parser knows. */
export function normalizeZone(tzid: string | undefined): string | undefined {
	if (!tzid) return undefined;
	const cleaned = tzid.trim().replace(/^\/+/, '');
	if (WINDOWS_ZONES[cleaned]) return WINDOWS_ZONES[cleaned];
	if (isIanaZone(cleaned)) return cleaned;
	// Some servers prefix the IANA name, e.g. "/freeassociation.sourceforge.net/Europe/Amsterdam":
	// try the last two path segments, then the last three (America/Argentina/Buenos_Aires).
	const segments = cleaned.split('/');
	for (const n of [2, 3]) {
		if (segments.length <= n) continue;
		const candidate = segments.slice(-n).join('/');
		if (isIanaZone(candidate)) return candidate;
	}
	return undefined;
}

interface ParsedDate {
	local: string;
	zone?: string;
	unknownZone: boolean;
	allDay: boolean;
}

function parseDate(p: Property | undefined): ParsedDate | null {
	if (!p) return null;
	const value = p.value.trim();
	const date = value.match(/^(\d{4})(\d{2})(\d{2})$/);
	if (date) {
		return { local: `${date[1]}-${date[2]}-${date[3]}T00:00:00`, allDay: true, unknownZone: false };
	}
	const dt = value.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z?)$/);
	if (!dt) return null;
	const local = `${dt[1]}-${dt[2]}-${dt[3]}T${dt[4]}:${dt[5]}:${dt[6]}`;
	if (dt[7] === 'Z') return { local, zone: 'Etc/UTC', allDay: false, unknownZone: false };
	const tzid = p.params.TZID;
	const zone = normalizeZone(tzid);
	return { local, zone, allDay: false, unknownZone: !!tzid && !zone };
}

/** A UTC DATE-TIME (20261116T100000Z) as ISO 8601, or undefined when it is not one. */
function utcStamp(value: string | undefined): string | undefined {
	const m = value?.trim().match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
	return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : undefined;
}

/** Seconds between two wall-clock times, ignoring zones. */
function localSeconds(local: string): number {
	return (
		Date.UTC(
			Number(local.slice(0, 4)),
			Number(local.slice(5, 7)) - 1,
			Number(local.slice(8, 10)),
			Number(local.slice(11, 13)),
			Number(local.slice(14, 16)),
			Number(local.slice(17, 19))
		) / 1000
	);
}

export function secondsToDuration(total: number): string {
	if (!Number.isFinite(total) || total <= 0) return 'PT1H';
	const days = Math.floor(total / 86400);
	let rest = total % 86400;
	const hours = Math.floor(rest / 3600);
	rest %= 3600;
	const minutes = Math.floor(rest / 60);
	const seconds = rest % 60;
	let time = '';
	if (hours) time += `${hours}H`;
	if (minutes) time += `${minutes}M`;
	if (seconds) time += `${seconds}S`;
	return `P${days ? `${days}D` : ''}${time ? `T${time}` : ''}`;
}

/** An ISO 8601 duration (DURATION:PT1H30M, P1D, P1W) in seconds; null when unreadable. */
export function durationSeconds(duration: string): number | null {
	const m = duration
		.trim()
		.match(/^\+?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
	if (!m || duration.trim() === 'P' || duration.trim().endsWith('T')) return null;
	const [, w, d, h, min, s] = m.map((v) => Number(v ?? 0));
	return w * 604800 + d * 86400 + h * 3600 + min * 60 + s;
}

/**
 * Parse an invitation. Returns null when the text holds no event this parser can show: no
 * VEVENT, no UID or no readable start.
 */
export function parseInvite(icsText: string): ParsedInvite | null {
	const root = parseComponents(icsText);
	const calendar = root.children.find((c) => c.type === 'VCALENDAR');
	if (!calendar) return null;
	const events = calendar.children.filter((c) => c.type === 'VEVENT');
	// The series master carries no RECURRENCE-ID; an invite for one occurrence has only that one.
	const event = events.find((e) => !prop(e, 'RECURRENCE-ID')) ?? events[0];
	if (!event) return null;
	const parsed = readEvent(calendar, event);
	return parsed && parsed.uid ? parsed : null;
}

/**
 * Every event in a calendar file (.ics), for an import. The file is read here, in the browser:
 * it holds descriptions, locations and attendees, and it is never sent to the server.
 *
 * An event with no readable start is left out. A change to one occurrence of a series
 * (RECURRENCE-ID) is left out too: it is not an event of its own. A UID is not required.
 */
export function parseCalendarFile(icsText: string): ParsedInvite[] {
	const out: ParsedInvite[] = [];
	for (const calendar of parseComponents(icsText).children.filter((c) => c.type === 'VCALENDAR')) {
		for (const event of calendar.children.filter((c) => c.type === 'VEVENT')) {
			if (prop(event, 'RECURRENCE-ID')) continue;
			const parsed = readEvent(calendar, event);
			if (parsed) out.push(parsed);
		}
	}
	return out;
}

/** One VEVENT of a calendar. Null when it has no readable start. The UID may be empty. */
function readEvent(calendar: Component, event: Component): ParsedInvite | null {
	const uid = text(event, 'UID') ?? '';
	const start = parseDate(prop(event, 'DTSTART'));
	if (!start) return null;

	let duration: string;
	const end = parseDate(prop(event, 'DTEND'));
	const durationProp = text(event, 'DURATION');
	const fromDuration = durationProp ? durationSeconds(durationProp) : null;
	if (fromDuration !== null) {
		duration = secondsToDuration(fromDuration);
	} else if (end) {
		duration = secondsToDuration(localSeconds(end.local) - localSeconds(start.local));
	} else {
		duration = start.allDay ? 'P1D' : 'PT1H';
	}

	const organizerProp = prop(event, 'ORGANIZER');
	const organizer = organizerProp ? (person(organizerProp) ?? undefined) : undefined;
	const attendees = event.props
		.filter((p) => p.name === 'ATTENDEE')
		.map(person)
		.filter((p): p is InvitePerson => p !== null);

	const method = (prop(calendar, 'METHOD')?.value.trim().toUpperCase() ||
		'PUBLISH') as InviteMethod;
	const status = text(event, 'STATUS')?.toUpperCase();
	const sequence = Number.parseInt(text(event, 'SEQUENCE') ?? '0', 10);

	return {
		method,
		uid,
		sequence: Number.isFinite(sequence) && sequence > 0 ? sequence : 0,
		title: text(event, 'SUMMARY') ?? '',
		location: text(event, 'LOCATION'),
		description: text(event, 'DESCRIPTION'),
		start: start.local,
		timeZone: start.allDay ? undefined : start.zone,
		unknownZone: start.unknownZone,
		allDay: start.allDay,
		duration,
		rrule: prop(event, 'RRULE')?.value.trim() || undefined,
		cancelled: method === 'CANCEL' || status === 'CANCELLED',
		organizer,
		attendees,
		stamp: utcStamp(text(event, 'DTSTAMP')),
		recurrenceId: prop(event, 'RECURRENCE-ID')?.value.trim() || undefined
	};
}

/** The attendee entry that belongs to the user, by any of the user's addresses. */
export function findMe(invite: ParsedInvite, myEmails: string[]): InvitePerson | null {
	const mine = new Set(myEmails.map((e) => e.trim().toLowerCase()).filter(Boolean));
	return invite.attendees.find((a) => mine.has(a.email)) ?? null;
}

/** Whether a mail attachment holds an invitation. */
export function isInvitePart(part: { type?: string | null; name?: string | null }): boolean {
	const type = (part.type || '').toLowerCase();
	const name = (part.name || '').toLowerCase();
	return type.startsWith('text/calendar') || type === 'application/ics' || name.endsWith('.ics');
}

/**
 * The instant a wall-clock time in `zone` stands for. Without a zone the time is read in the
 * viewer's own zone (a floating time, or a zone the parser could not name).
 */
export function zonedTimeToDate(local: string, zone?: string): Date {
	const asUTC = localSeconds(local) * 1000;
	if (!zone)
		return new Date(
			Number(local.slice(0, 4)),
			Number(local.slice(5, 7)) - 1,
			Number(local.slice(8, 10)),
			Number(local.slice(11, 13)),
			Number(local.slice(14, 16)),
			Number(local.slice(17, 19))
		);
	// Find the zone's offset at that moment; two passes settle the guess across a DST change.
	let guess = asUTC;
	for (let i = 0; i < 2; i++) {
		guess = asUTC - zoneOffsetMs(new Date(guess), zone);
	}
	return new Date(guess);
}

function zoneOffsetMs(at: Date, zone: string): number {
	const parts = new Intl.DateTimeFormat('en-US', {
		timeZone: zone,
		hourCycle: 'h23',
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit'
	}).formatToParts(at);
	const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
	const wall = Date.UTC(
		get('year'),
		get('month') - 1,
		get('day'),
		get('hour'),
		get('minute'),
		get('second')
	);
	return wall - Math.floor(at.getTime() / 1000) * 1000;
}

/** The end instant of an invite. */
export function inviteEnd(invite: ParsedInvite): Date {
	const start = zonedTimeToDate(invite.start, invite.timeZone);
	return new Date(start.getTime() + (durationSeconds(invite.duration) ?? 3600) * 1000);
}

// ---------------------------------------------------------------------------------------------
// From an invite to the calendar
// ---------------------------------------------------------------------------------------------

const FREQUENCIES: Record<string, RecurrenceRule['frequency']> = {
	DAILY: 'daily',
	WEEKLY: 'weekly',
	MONTHLY: 'monthly',
	YEARLY: 'yearly'
};

/**
 * The JSCalendar rule for an RRULE, as far as faral's calendar can show it: frequency, interval,
 * plain weekdays, count and until. Null for a rule it cannot represent; the event is then added
 * as a single occurrence and the card says so.
 */
export function rruleToRecurrence(rrule: string | undefined): RecurrenceRule | null {
	if (!rrule) return null;
	const parts = Object.fromEntries(
		rrule.split(';').map((part) => {
			const eq = part.indexOf('=');
			return [part.slice(0, eq).toUpperCase(), part.slice(eq + 1)];
		})
	);
	const frequency = FREQUENCIES[(parts.FREQ || '').toUpperCase()];
	if (!frequency) return null;
	const supported = new Set(['FREQ', 'INTERVAL', 'BYDAY', 'COUNT', 'UNTIL', 'WKST']);
	if (Object.keys(parts).some((key) => !supported.has(key))) return null;
	const rule: RecurrenceRule = { frequency };
	if (parts.INTERVAL) {
		const interval = Number.parseInt(parts.INTERVAL, 10);
		if (!(interval > 0)) return null;
		if (interval > 1) rule.interval = interval;
	}
	if (parts.BYDAY) {
		const days = parts.BYDAY.split(',').map((d: string) => d.trim().toUpperCase());
		// "1MO" (the first Monday) has no plain-weekday form.
		if (days.some((d: string) => !/^(MO|TU|WE|TH|FR|SA|SU)$/.test(d))) return null;
		rule.byDay = days.map((d: string) => ({ day: d.toLowerCase() }));
	}
	if (parts.COUNT) {
		const count = Number.parseInt(parts.COUNT, 10);
		if (!(count > 0)) return null;
		rule.count = count;
	} else if (parts.UNTIL) {
		const m = parts.UNTIL.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/);
		if (!m) return null;
		rule.until = `${m[1]}-${m[2]}-${m[3]}T${m[4] ?? '23'}:${m[5] ?? '59'}:${m[6] ?? '59'}`;
	}
	return rule;
}

/**
 * The event to create for an invite: the organizer as owner, every attendee with the status the
 * invite gives (the user starts as needs-action; the answer is set by the respond call), and the
 * invite's UID and SEQUENCE so faral's reply matches the organizer's event.
 */
export function inviteToEventRequest(
	invite: ParsedInvite,
	calendarId: string,
	me: InvitePerson
): CreateCalendarEventRequest {
	const participants: Record<string, Participant> = {};
	if (invite.organizer) {
		participants.organizer = {
			'@type': 'Participant',
			name: invite.organizer.name || invite.organizer.email,
			calendarAddress: `mailto:${invite.organizer.email}`,
			sendTo: { imip: `mailto:${invite.organizer.email}` },
			roles: { owner: true, chair: true },
			participationStatus: 'accepted',
			expectReply: false
		};
	}
	invite.attendees.forEach((attendee, i) => {
		if (attendee.email === invite.organizer?.email) return;
		const isMe = attendee.email === me.email;
		participants[isMe ? 'me' : `attendee-${i + 1}`] = {
			'@type': 'Participant',
			name: attendee.name || attendee.email,
			calendarAddress: `mailto:${attendee.email}`,
			sendTo: { imip: `mailto:${attendee.email}` },
			roles: { attendee: true },
			participationStatus: isMe ? 'needs-action' : attendee.status || 'needs-action',
			expectReply: true
		};
	});

	const rule = rruleToRecurrence(invite.rrule);
	return {
		calendarId,
		title: invite.title || 'Invitation',
		start: invite.start,
		duration: invite.duration,
		...(invite.timeZone ? { timeZone: invite.timeZone } : {}),
		...(invite.location ? { location: invite.location } : {}),
		...(invite.description ? { description: invite.description } : {}),
		...(rule ? { recurrenceRules: [rule] } : {}),
		participants,
		...(invite.organizer ? { organizerCalendarAddress: `mailto:${invite.organizer.email}` } : {}),
		uid: invite.uid,
		sequence: invite.sequence
	};
}

export type InviteState =
	/** Not in the calendar: the card offers the three answers, which add it. */
	| { kind: 'new' }
	/** In the calendar; `status` is the user's answer there. */
	| { kind: 'added'; status: string }
	/** In the calendar, but this mail carries a newer version of the event. */
	| { kind: 'updated'; status: string }
	/** The organizer cancelled it; `inCalendar` tells whether there is a copy to remove. */
	| { kind: 'cancelled'; inCalendar: boolean };

export function inviteState(
	invite: ParsedInvite,
	existing: CalendarEvent | null,
	myEmail: string
): InviteState {
	if (invite.cancelled) return { kind: 'cancelled', inCalendar: !!existing };
	if (!existing) return { kind: 'new' };
	const status = myStatusIn(existing, myEmail) || 'needs-action';
	if (invite.sequence > (existing.sequence ?? 0)) return { kind: 'updated', status };
	return { kind: 'added', status };
}

/** The address in a participant entry, lower case and without "mailto:". */
export function participantAddress(p: Participant): string {
	return (p.calendarAddress || p.sendTo?.imip || p.email || '')
		.replace(/^mailto:/i, '')
		.trim()
		.toLowerCase();
}

/** The key of the participant entry with one of `emails` that is not the organizer. */
export function attendeeKey(event: CalendarEvent, emails: string[]): string | undefined {
	const wanted = new Set(emails.map((e) => e.trim().toLowerCase()));
	for (const [key, p] of Object.entries(event.participants ?? {})) {
		if (p.roles?.owner || p.roles?.chair) continue;
		if (wanted.has(participantAddress(p))) return key;
	}
	return undefined;
}

/** The user's answer in a calendar copy: the attendee entry with the user's address. */
export function myStatusIn(event: CalendarEvent, myEmail: string): string | undefined {
	const me = myEmail.trim().toLowerCase();
	for (const p of Object.values(event.participants ?? {})) {
		if (p.roles?.owner || p.roles?.chair) continue;
		const address = (p.calendarAddress || p.sendTo?.imip || p.email || '')
			.replace(/^mailto:/i, '')
			.toLowerCase();
		if (address === me) return p.participationStatus;
	}
	return undefined;
}

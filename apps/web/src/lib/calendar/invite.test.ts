import { describe, expect, it } from 'vitest';
import type { CalendarEvent } from '$lib/api/types.js';
import {
	attendeeKey,
	durationSeconds,
	findMe,
	inviteEnd,
	inviteState,
	inviteToEventRequest,
	isInvitePart,
	myStatusIn,
	normalizeZone,
	parseInvite,
	participantAddress,
	rruleToRecurrence,
	secondsToDuration,
	unescapeText,
	zonedTimeToDate,
	parseCalendarFile
} from './invite.js';

const crlf = (lines: string[]) => lines.join('\r\n') + '\r\n';

// The shape of an Axigen invite received 2026-11-16, with the people and domain replaced: LF line
// endings, a quoted TZID, a long VTIMEZONE with folded RRULE lines, attendees without parameters.
const AXIGEN = [
	'BEGIN:VCALENDAR',
	'CALSCALE:GREGORIAN',
	'METHOD:REQUEST',
	'PRODID:AXIGEN',
	'VERSION:2.0',
	'BEGIN:VTIMEZONE',
	'TZID:Europe/Amsterdam',
	'X-TZINFO:Europe/Amsterdam[2026b]',
	'BEGIN:STANDARD',
	'DTSTART:19170917T030000',
	'TZNAME:Europe/Amsterdam(STD)',
	'TZOFFSETFROM:+0200',
	'TZOFFSETTO:+0100',
	'RRULE:FREQ=YEARLY;UNTIL=19180916T030000;INTERVAL=1;BYDAY=3MO;BYMONTH=9;WK',
	' ST=SU',
	'END:STANDARD',
	'BEGIN:DAYLIGHT',
	'DTSTART:19970330T020000',
	'TZNAME:(DST)',
	'TZOFFSETFROM:+0100',
	'TZOFFSETTO:+0200',
	'RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3;WKST=SU',
	'END:DAYLIGHT',
	'END:VTIMEZONE',
	'BEGIN:VEVENT',
	'LOCATION:Main Street 1\\, 1000 AA Example',
	'SUMMARY:Meeting: Encrypted collaboration platform',
	'DTEND;TZID="Europe/Amsterdam":20261118T150000',
	'DTSTART;TZID="Europe/Amsterdam":20261118T140000',
	'TRANSP:OPAQUE',
	'ATTENDEE:mailto:ana@example.org',
	'ATTENDEE;CN="Second Guest":mailto:guest@organizer.example',
	'ORGANIZER:mailto:host@organizer.example',
	'UID:1ae33e94-d19b-4a60-92fd-c1ce6656c0e9',
	'SEQUENCE:2',
	'X-MICROSOFT-CDO-BUSYSTATUS:busy',
	'END:VEVENT',
	'END:VCALENDAR',
	''
].join('\n');

const GOOGLE = crlf([
	'BEGIN:VCALENDAR',
	'PRODID:-//Google Inc//Google Calendar 70.9054//EN',
	'VERSION:2.0',
	'CALSCALE:GREGORIAN',
	'METHOD:REQUEST',
	'BEGIN:VTIMEZONE',
	'TZID:Europe/Amsterdam',
	'END:VTIMEZONE',
	'BEGIN:VEVENT',
	'DTSTART;TZID=Europe/Amsterdam:20261116T133000',
	'DTEND;TZID=Europe/Amsterdam:20261116T143000',
	'DTSTAMP:20261116T101412Z',
	'ORGANIZER;CN=Sam Organizer:mailto:organizer@gmail.example',
	'UID:abc123@google.com',
	'ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=ACCEPTED;RSVP=TRUE',
	' ;CN=Sam Organizer;X-NUM-GUESTS=0:mailto:organizer@gmail.example',
	'ATTENDEE;CUTYPE=INDIVIDUAL;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=',
	' TRUE;CN=ana@example.net;X-NUM-GUESTS=0:mailto:ana@example.net',
	'DESCRIPTION:Join with Google Meet: https://meet.google.com/abc-defg-hij\\nOr',
	'  dial: +31 20 000 0000\\, PIN 1234#',
	'LOCATION:https://meet.google.com/abc-defg-hij',
	'SEQUENCE:0',
	'STATUS:CONFIRMED',
	'SUMMARY:Weekly sync',
	'BEGIN:VALARM',
	'ACTION:EMAIL',
	'DESCRIPTION:This is an event reminder',
	'SUMMARY:Alarm notification',
	'TRIGGER:-P0DT0H30M0S',
	'END:VALARM',
	'RRULE:FREQ=WEEKLY;BYDAY=MO',
	'END:VEVENT',
	'END:VCALENDAR'
]);

const OUTLOOK = crlf([
	'BEGIN:VCALENDAR',
	'METHOD:REQUEST',
	'PRODID:Microsoft Exchange Server 2010',
	'VERSION:2.0',
	'BEGIN:VTIMEZONE',
	'TZID:W. Europe Standard Time',
	'END:VTIMEZONE',
	'BEGIN:VEVENT',
	'ORGANIZER;CN=Example Host:mailto:host@outlook.example',
	'ATTENDEE;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE;CN=ANA:mailto:ANA@Example.org',
	'SUMMARY;LANGUAGE=nl-NL:Kwartaaloverleg',
	'DTSTART;TZID=W. Europe Standard Time:20261201T093000',
	'DTEND;TZID=W. Europe Standard Time:20261201T110000',
	'UID:040000008200E00074C5B7101A82E00800000000',
	'SEQUENCE:1',
	'END:VEVENT',
	'END:VCALENDAR'
]);

describe('parseInvite', () => {
	it('reads the Axigen invite', () => {
		const invite = parseInvite(AXIGEN)!;
		expect(invite).toMatchObject({
			method: 'REQUEST',
			uid: '1ae33e94-d19b-4a60-92fd-c1ce6656c0e9',
			sequence: 2,
			title: 'Meeting: Encrypted collaboration platform',
			location: 'Main Street 1, 1000 AA Example',
			start: '2026-11-18T14:00:00',
			timeZone: 'Europe/Amsterdam',
			unknownZone: false,
			allDay: false,
			duration: 'PT1H',
			cancelled: false,
			organizer: { email: 'host@organizer.example' }
		});
		expect(invite.attendees).toEqual([
			{ email: 'ana@example.org' },
			{ email: 'guest@organizer.example', name: 'Second Guest' }
		]);
	});

	it('reads the Google invite and ignores the alarm', () => {
		const invite = parseInvite(GOOGLE)!;
		expect(invite.uid).toBe('abc123@google.com');
		expect(invite.title).toBe('Weekly sync');
		expect(invite.description).toBe(
			'Join with Google Meet: https://meet.google.com/abc-defg-hij\nOr dial: +31 20 000 0000, PIN 1234#'
		);
		expect(invite.rrule).toBe('FREQ=WEEKLY;BYDAY=MO');
		expect(invite.organizer).toEqual({ email: 'organizer@gmail.example', name: 'Sam Organizer' });
		expect(invite.attendees[1]).toEqual({ email: 'ana@example.net', status: 'needs-action' });
	});

	it('maps Outlook zone names and lowers attendee addresses', () => {
		const invite = parseInvite(OUTLOOK)!;
		expect(invite.timeZone).toBe('Europe/Berlin');
		expect(invite.duration).toBe('PT1H30M');
		expect(invite.title).toBe('Kwartaaloverleg');
		expect(invite.attendees[0].email).toBe('ana@example.org');
	});

	it('reads UTC times', () => {
		const invite = parseInvite(
			crlf([
				'BEGIN:VCALENDAR',
				'METHOD:REQUEST',
				'BEGIN:VEVENT',
				'UID:u',
				'DTSTART:20261118T130000Z',
				'DURATION:PT45M',
				'END:VEVENT',
				'END:VCALENDAR'
			])
		)!;
		expect(invite).toMatchObject({
			start: '2026-11-18T13:00:00',
			timeZone: 'Etc/UTC',
			duration: 'PT45M'
		});
	});

	it('reads all-day events', () => {
		const invite = parseInvite(
			crlf([
				'BEGIN:VCALENDAR',
				'METHOD:REQUEST',
				'BEGIN:VEVENT',
				'UID:u',
				'DTSTART;VALUE=DATE:20261224',
				'DTEND;VALUE=DATE:20261226',
				'END:VEVENT',
				'END:VCALENDAR'
			])
		)!;
		expect(invite).toMatchObject({
			allDay: true,
			start: '2026-12-24T00:00:00',
			duration: 'P2D',
			timeZone: undefined
		});
	});

	it('flags a zone it cannot name and keeps the wall-clock time', () => {
		const invite = parseInvite(
			crlf([
				'BEGIN:VCALENDAR',
				'METHOD:REQUEST',
				'BEGIN:VEVENT',
				'UID:u',
				'DTSTART;TZID=Custom Zone 7:20261118T090000',
				'END:VEVENT',
				'END:VCALENDAR'
			])
		)!;
		expect(invite).toMatchObject({
			start: '2026-11-18T09:00:00',
			timeZone: undefined,
			unknownZone: true,
			duration: 'PT1H'
		});
	});

	it('reads a cancellation', () => {
		const text = AXIGEN.replace('METHOD:REQUEST', 'METHOD:CANCEL');
		expect(parseInvite(text)).toMatchObject({ method: 'CANCEL', cancelled: true });
		expect(parseInvite(AXIGEN.replace('TRANSP:OPAQUE', 'STATUS:CANCELLED'))!.cancelled).toBe(true);
	});

	it('prefers the series master over an occurrence', () => {
		const text = crlf([
			'BEGIN:VCALENDAR',
			'METHOD:REQUEST',
			'BEGIN:VEVENT',
			'UID:u',
			'RECURRENCE-ID:20261125T090000Z',
			'DTSTART:20261125T100000Z',
			'SUMMARY:Moved',
			'END:VEVENT',
			'BEGIN:VEVENT',
			'UID:u',
			'DTSTART:20261118T090000Z',
			'SUMMARY:Series',
			'RRULE:FREQ=WEEKLY',
			'END:VEVENT',
			'END:VCALENDAR'
		]);
		expect(parseInvite(text)!.title).toBe('Series');
	});

	it('returns null without an event, a UID or a start', () => {
		expect(parseInvite('')).toBeNull();
		expect(parseInvite('hello')).toBeNull();
		expect(parseInvite(crlf(['BEGIN:VCALENDAR', 'END:VCALENDAR']))).toBeNull();
		expect(
			parseInvite(
				crlf([
					'BEGIN:VCALENDAR',
					'BEGIN:VEVENT',
					'DTSTART:20261118T090000Z',
					'END:VEVENT',
					'END:VCALENDAR'
				])
			)
		).toBeNull();
		expect(
			parseInvite(
				crlf([
					'BEGIN:VCALENDAR',
					'BEGIN:VEVENT',
					'UID:u',
					'DTSTART:tomorrow',
					'END:VEVENT',
					'END:VCALENDAR'
				])
			)
		).toBeNull();
	});

	it('keeps a colon inside a quoted parameter out of the value', () => {
		const text = crlf([
			'BEGIN:VCALENDAR',
			'METHOD:REQUEST',
			'BEGIN:VEVENT',
			'UID:u',
			'DTSTART:20261118T090000Z',
			'ORGANIZER;CN="Host: Team A":mailto:host@example.com',
			'END:VEVENT',
			'END:VCALENDAR'
		]);
		expect(parseInvite(text)!.organizer).toEqual({
			email: 'host@example.com',
			name: 'Host: Team A'
		});
	});
});

describe('helpers', () => {
	it('unescapes text', () => {
		expect(unescapeText('a\\, b\\; c\\\\d\\ne\\Nf')).toBe('a, b; c\\d\ne\nf');
	});

	it('converts durations', () => {
		expect(durationSeconds('PT1H30M')).toBe(5400);
		expect(durationSeconds('P1W')).toBe(604800);
		expect(durationSeconds('P1DT2H')).toBe(93600);
		expect(durationSeconds('P')).toBeNull();
		expect(durationSeconds('nonsense')).toBeNull();
		expect(secondsToDuration(93600)).toBe('P1DT2H');
		expect(secondsToDuration(86400)).toBe('P1D');
		expect(secondsToDuration(0)).toBe('PT1H');
	});

	it('normalizes zones', () => {
		expect(normalizeZone('Europe/Amsterdam')).toBe('Europe/Amsterdam');
		expect(normalizeZone('/freeassociation.sourceforge.net/Europe/Amsterdam')).toBe(
			'Europe/Amsterdam'
		);
		expect(normalizeZone('Pacific Standard Time')).toBe('America/Los_Angeles');
		expect(normalizeZone('Nowhere')).toBeUndefined();
		expect(normalizeZone(undefined)).toBeUndefined();
	});

	it('finds the user among the attendees by any address', () => {
		const invite = parseInvite(AXIGEN)!;
		expect(findMe(invite, ['ana@example.net', 'ANA@example.org'])).toEqual({
			email: 'ana@example.org'
		});
		expect(findMe(invite, ['someone@else.example'])).toBeNull();
	});

	it('recognizes invite parts', () => {
		expect(isInvitePart({ type: 'text/calendar; method=REQUEST' })).toBe(true);
		expect(isInvitePart({ type: 'application/ics' })).toBe(true);
		expect(isInvitePart({ type: 'application/octet-stream', name: 'attachment.ics' })).toBe(true);
		expect(isInvitePart({ type: 'application/pdf', name: 'agenda.pdf' })).toBe(false);
	});

	it('turns a zoned wall-clock time into the right instant, on both sides of DST', () => {
		expect(zonedTimeToDate('2026-11-18T14:00:00', 'Europe/Amsterdam').toISOString()).toBe(
			'2026-11-18T13:00:00.000Z'
		);
		expect(zonedTimeToDate('2026-07-01T14:00:00', 'Europe/Amsterdam').toISOString()).toBe(
			'2026-07-01T12:00:00.000Z'
		);
		expect(zonedTimeToDate('2026-11-18T14:00:00', 'Etc/UTC').toISOString()).toBe(
			'2026-11-18T14:00:00.000Z'
		);
		expect(zonedTimeToDate('2026-11-18T09:00:00', 'America/New_York').toISOString()).toBe(
			'2026-11-18T14:00:00.000Z'
		);
	});

	it('computes the end', () => {
		expect(inviteEnd(parseInvite(AXIGEN)!).toISOString()).toBe('2026-11-18T14:00:00.000Z');
	});
});

describe('from an invite to the calendar', () => {
	it('builds the event with the organizer, the guests, the UID and the sequence', () => {
		const invite = parseInvite(AXIGEN)!;
		const req = inviteToEventRequest(invite, 'cal-1', { email: 'ana@example.org' });
		expect(req).toMatchObject({
			calendarId: 'cal-1',
			title: 'Meeting: Encrypted collaboration platform',
			start: '2026-11-18T14:00:00',
			duration: 'PT1H',
			timeZone: 'Europe/Amsterdam',
			location: 'Main Street 1, 1000 AA Example',
			uid: '1ae33e94-d19b-4a60-92fd-c1ce6656c0e9',
			sequence: 2,
			organizerCalendarAddress: 'mailto:host@organizer.example'
		});
		expect(req.participants?.organizer).toMatchObject({
			roles: { owner: true, chair: true },
			calendarAddress: 'mailto:host@organizer.example'
		});
		expect(req.participants?.me).toMatchObject({
			calendarAddress: 'mailto:ana@example.org',
			participationStatus: 'needs-action',
			roles: { attendee: true }
		});
		expect(req.participants?.['attendee-2']).toMatchObject({ name: 'Second Guest' });
		expect(req.recurrenceRules).toBeUndefined();
	});

	it('does not list the organizer twice when it is also an attendee', () => {
		const req = inviteToEventRequest(parseInvite(GOOGLE)!, 'c', { email: 'ana@example.net' });
		const addresses = Object.values(req.participants!).map((p) => p.calendarAddress);
		expect(addresses.filter((a) => a === 'mailto:organizer@gmail.example')).toHaveLength(1);
		expect(req.recurrenceRules).toEqual([{ frequency: 'weekly', byDay: [{ day: 'mo' }] }]);
	});

	it('converts the rules faral can show and refuses the rest', () => {
		expect(rruleToRecurrence('FREQ=DAILY;INTERVAL=2;COUNT=5')).toEqual({
			frequency: 'daily',
			interval: 2,
			count: 5
		});
		expect(rruleToRecurrence('FREQ=WEEKLY;UNTIL=20261231T225959Z;BYDAY=MO,WE')).toEqual({
			frequency: 'weekly',
			byDay: [{ day: 'mo' }, { day: 'we' }],
			until: '2026-12-31T22:59:59'
		});
		expect(rruleToRecurrence('FREQ=MONTHLY;BYDAY=1MO')).toBeNull();
		expect(rruleToRecurrence('FREQ=MONTHLY;BYMONTHDAY=15')).toBeNull();
		expect(rruleToRecurrence('FREQ=HOURLY')).toBeNull();
		expect(rruleToRecurrence(undefined)).toBeNull();
	});

	const copy = (sequence: number, status: string): CalendarEvent => ({
		id: 'e1',
		calendarIds: {},
		sequence,
		participants: {
			organizer: { calendarAddress: 'mailto:host@organizer.example', roles: { owner: true } },
			me: {
				calendarAddress: 'mailto:ana@example.org',
				roles: { attendee: true },
				participationStatus: status
			}
		}
	});

	it('works out what the card shows', () => {
		const invite = parseInvite(AXIGEN)!; // sequence 2
		expect(inviteState(invite, null, 'ana@example.org')).toEqual({ kind: 'new' });
		expect(inviteState(invite, copy(2, 'accepted'), 'ana@example.org')).toEqual({
			kind: 'added',
			status: 'accepted'
		});
		expect(inviteState(invite, copy(1, 'tentative'), 'ana@example.org')).toEqual({
			kind: 'updated',
			status: 'tentative'
		});
		const cancel = parseInvite(AXIGEN.replace('METHOD:REQUEST', 'METHOD:CANCEL'))!;
		expect(inviteState(cancel, copy(2, 'accepted'), 'ana@example.org')).toEqual({
			kind: 'cancelled',
			inCalendar: true
		});
		expect(inviteState(cancel, null, 'ana@example.org')).toEqual({
			kind: 'cancelled',
			inCalendar: false
		});
	});

	it('reads the user answer, never the organizer entry', () => {
		expect(myStatusIn(copy(0, 'declined'), 'ANA@example.org')).toBe('declined');
		expect(myStatusIn(copy(0, 'declined'), 'host@organizer.example')).toBeUndefined();
	});
});

describe('what the background processor reads', () => {
	it('reads DTSTAMP as a UTC time, and leaves it out when it is not one', () => {
		expect(parseInvite(GOOGLE)!.stamp).toBe('2026-11-16T10:14:12Z');
		expect(parseInvite(AXIGEN)!.stamp).toBeUndefined();
		expect(
			parseInvite(GOOGLE.replace('DTSTAMP:20261116T101412Z', 'DTSTAMP:20261116T101412'))!.stamp
		).toBeUndefined();
	});

	it('marks an invite for one occurrence only, but not a series that carries one', () => {
		const occurrenceOnly = crlf([
			'BEGIN:VCALENDAR',
			'METHOD:REQUEST',
			'BEGIN:VEVENT',
			'UID:u',
			'RECURRENCE-ID:20261125T090000Z',
			'DTSTART:20261125T100000Z',
			'END:VEVENT',
			'END:VCALENDAR'
		]);
		expect(parseInvite(occurrenceOnly)!.recurrenceId).toBe('20261125T090000Z');
		expect(parseInvite(GOOGLE)!.recurrenceId).toBeUndefined();
	});

	it('reads a guest reply with the answer and the guest', () => {
		const reply = crlf([
			'BEGIN:VCALENDAR',
			'METHOD:REPLY',
			'BEGIN:VEVENT',
			'UID:u',
			'DTSTART:20261125T100000Z',
			'DTSTAMP:20261120T080000Z',
			'ORGANIZER:mailto:me@faral.io',
			'ATTENDEE;PARTSTAT=TENTATIVE;CN=Guest:mailto:Guest@Example.invalid',
			'END:VEVENT',
			'END:VCALENDAR'
		]);
		expect(parseInvite(reply)).toMatchObject({
			method: 'REPLY',
			stamp: '2026-11-20T08:00:00Z',
			attendees: [{ email: 'guest@example.invalid', status: 'tentative' }]
		});
	});

	const event = (
		participants: CalendarEvent['participants'],
		organizerCalendarAddress?: string
	): CalendarEvent => ({
		id: 'ev',
		calendarIds: {},
		participants,
		organizerCalendarAddress
	});

	it('reads participant addresses from any field', () => {
		expect(participantAddress({ calendarAddress: 'mailto:A@X.example' })).toBe('a@x.example');
		expect(participantAddress({ sendTo: { imip: 'MAILTO:b@x.example' } })).toBe('b@x.example');
		expect(participantAddress({ email: ' c@x.example ' })).toBe('c@x.example');
		expect(participantAddress({})).toBe('');
	});

	it('finds an attendee entry, never the organizer', () => {
		const ev = event({
			org: { calendarAddress: 'mailto:host@x.example', roles: { owner: true } },
			chair: { calendarAddress: 'mailto:chair@x.example', roles: { chair: true } },
			g: { calendarAddress: 'mailto:guest@x.example' }
		});
		expect(attendeeKey(ev, ['GUEST@x.example'])).toBe('g');
		expect(attendeeKey(ev, ['host@x.example', 'chair@x.example'])).toBeUndefined();
		expect(attendeeKey(event(undefined), ['guest@x.example'])).toBeUndefined();
	});
});

describe('parseCalendarFile', () => {
	const file = [
		'BEGIN:VCALENDAR',
		'BEGIN:VEVENT',
		'UID:a',
		'SUMMARY:First',
		'DTSTART;TZID=Europe/Amsterdam:20261118T140000',
		'DURATION:PT30M',
		'DESCRIPTION:Line one\\nLine two',
		'END:VEVENT',
		'BEGIN:VEVENT',
		'UID:b',
		'SUMMARY:All day',
		'DTSTART;VALUE=DATE:20261119',
		'END:VEVENT',
		'BEGIN:VEVENT',
		'SUMMARY:No uid',
		'DTSTART:20261120T090000Z',
		'END:VEVENT',
		'BEGIN:VEVENT',
		'UID:a',
		'RECURRENCE-ID:20261125T140000',
		'SUMMARY:One occurrence',
		'DTSTART:20261125T150000',
		'END:VEVENT',
		'BEGIN:VEVENT',
		'UID:c',
		'SUMMARY:No start',
		'END:VEVENT',
		'END:VCALENDAR'
	].join('\r\n');

	it('returns every event with a start, in file order', () => {
		const events = parseCalendarFile(file);
		expect(events.map((e) => e.title)).toEqual(['First', 'All day', 'No uid']);
		expect(events[0]).toMatchObject({
			start: '2026-11-18T14:00:00',
			timeZone: 'Europe/Amsterdam',
			duration: 'PT30M',
			description: 'Line one\nLine two'
		});
		expect(events[1]).toMatchObject({
			start: '2026-11-19T00:00:00',
			allDay: true,
			duration: 'P1D'
		});
		expect(events[2]).toMatchObject({ uid: '', timeZone: 'Etc/UTC' });
	});

	it('returns nothing for text that is not a calendar', () => {
		expect(parseCalendarFile('hello')).toEqual([]);
		expect(parseCalendarFile('')).toEqual([]);
	});
});

describe('parseInvite and the UID', () => {
	it('still refuses an invitation without a UID', () => {
		expect(
			parseInvite(
				[
					'BEGIN:VCALENDAR',
					'BEGIN:VEVENT',
					'SUMMARY:x',
					'DTSTART:20261120T090000Z',
					'END:VEVENT',
					'END:VCALENDAR'
				].join('\r\n')
			)
		).toBeNull();
	});
});

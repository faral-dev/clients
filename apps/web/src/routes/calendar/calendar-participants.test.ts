import { describe, expect, it } from 'vitest';
import type { CalendarEvent, Participant } from '$lib/api/types.js';
import {
	arrayToParticipants,
	attendeeEntry,
	eventHasParticipants,
	getParticipantEmail,
	groupInviteesByStatus,
	isOrganizer,
	participantsToArray
} from './calendar-participants';

const organizer: Participant = {
	'@type': 'Participant',
	name: 'Olivia Owner',
	calendarAddress: 'mailto:olivia@tenant-a.test',
	roles: { owner: true, chair: true },
	participationStatus: 'accepted'
};

function attendee(email: string, status?: string, name?: string): Participant {
	return {
		'@type': 'Participant',
		name,
		calendarAddress: `mailto:${email}`,
		roles: { attendee: true },
		...(status ? { participationStatus: status } : {})
	};
}

function meeting(
	participants: Record<string, Participant>,
	organizerCalendarAddress?: string
): CalendarEvent {
	return { id: 'evt-1', calendarIds: {}, participants, organizerCalendarAddress };
}

describe('participant addresses', () => {
	it('prefers the calendar address, then the iMIP address, then the email', () => {
		expect(
			getParticipantEmail({
				calendarAddress: 'mailto:a@tenant-a.test',
				sendTo: { imip: 'mailto:b@tenant-a.test' }
			})
		).toBe('a@tenant-a.test');
		expect(
			getParticipantEmail({ sendTo: { imip: 'mailto:b@tenant-a.test' }, email: 'c@tenant-a.test' })
		).toBe('b@tenant-a.test');
		expect(getParticipantEmail({ email: 'c@tenant-a.test' })).toBe('c@tenant-a.test');
		expect(getParticipantEmail({})).toBe('');
	});
});

describe('the attendee list the form edits', () => {
	it('leaves out the organizer, by role and by address', () => {
		const list = participantsToArray(
			{
				organizer,
				self: attendee('olivia@tenant-a.test', 'accepted'),
				bob: attendee('bob@tenant-a.test', 'needs-action')
			},
			'mailto:Olivia@Tenant-A.test'
		);
		expect(list.map(getParticipantEmail)).toEqual(['bob@tenant-a.test']);
	});

	it('leaves out stubs that have no participation status', () => {
		const list = participantsToArray(
			{ stub: attendee('stub@tenant-a.test'), bob: attendee('bob@tenant-a.test', 'tentative') },
			undefined
		);
		expect(list.map(getParticipantEmail)).toEqual(['bob@tenant-a.test']);
	});

	it('is empty for an event without participants', () => {
		expect(participantsToArray(undefined, 'olivia@tenant-a.test')).toEqual([]);
	});
});

describe('the participant map to save', () => {
	it('adds the owner as accepted organizer and each attendee as needing to reply', () => {
		const { participants, organizerCalendarAddress } = arrayToParticipants(
			[
				{ email: 'bob@tenant-a.test', name: 'Bob' },
				{ calendarAddress: 'mailto:carol@tenant-a.test', participationStatus: 'accepted' }
			],
			{ email: 'olivia@tenant-a.test', name: 'Olivia' }
		);
		expect(organizerCalendarAddress).toBe('mailto:olivia@tenant-a.test');
		expect(participants.organizer).toMatchObject({
			name: 'Olivia',
			roles: { owner: true, chair: true },
			participationStatus: 'accepted',
			expectReply: false
		});
		expect(participants['attendee-1']).toMatchObject({
			name: 'Bob',
			calendarAddress: 'mailto:bob@tenant-a.test',
			sendTo: { imip: 'mailto:bob@tenant-a.test' },
			participationStatus: 'needs-action',
			expectReply: true
		});
		expect(participants['attendee-2']).toMatchObject({
			name: 'carol@tenant-a.test',
			participationStatus: 'accepted'
		});
	});

	it('names the organizer by address when the owner has no name', () => {
		const { participants } = arrayToParticipants([], { email: 'olivia@tenant-a.test' });
		expect(participants.organizer.name).toBe('olivia@tenant-a.test');
	});

	it('has no organizer without an owner, and skips attendees without an address', () => {
		const { participants, organizerCalendarAddress } = arrayToParticipants(
			[{ name: 'Nobody' }, { email: 'bob@tenant-a.test' }],
			null
		);
		expect(organizerCalendarAddress).toBeUndefined();
		expect(Object.keys(participants)).toEqual(['attendee-2']);
	});
});

describe('the current user in an invitation', () => {
	const event = meeting(
		{ organizer, bob: attendee('bob@tenant-a.test', 'needs-action') },
		'mailto:olivia@tenant-a.test'
	);

	it('recognises the organizer by address or by role, ignoring case', () => {
		expect(isOrganizer(event, 'OLIVIA@tenant-a.test')).toBe(true);
		expect(isOrganizer(meeting({ organizer }), 'olivia@tenant-a.test')).toBe(true);
		expect(isOrganizer(event, 'bob@tenant-a.test')).toBe(false);
		expect(isOrganizer(event, undefined)).toBe(false);
	});

	it('finds the user among the attendees, but never as the organizer', () => {
		expect(attendeeEntry(event, 'Bob@tenant-a.test')).toEqual({
			key: 'bob',
			participant: event.participants!.bob
		});
		expect(attendeeEntry(event, 'olivia@tenant-a.test')).toBeNull();
		expect(attendeeEntry(event, 'eve@tenant-b.test')).toBeNull();
		expect(attendeeEntry(event, undefined)).toBeNull();
	});
});

describe('invitees by answer', () => {
	it('sorts attendees by their answer and lists the organizer once', () => {
		const groups = groupInviteesByStatus(
			meeting(
				{
					organizer,
					dup: attendee('olivia@tenant-a.test', 'accepted'),
					a: attendee('a@tenant-a.test', 'accepted', 'Ann'),
					t: attendee('t@tenant-a.test', 'tentative'),
					d: attendee('d@tenant-a.test', 'declined'),
					n: attendee('n@tenant-a.test', 'needs-action'),
					x: attendee('x@tenant-a.test', 'delegated'),
					stub: attendee('stub@tenant-a.test')
				},
				'mailto:olivia@tenant-a.test'
			),
			undefined
		);
		expect(groups.organiser).toEqual([{ name: 'Olivia Owner', email: 'olivia@tenant-a.test' }]);
		expect(groups.accepted).toEqual([{ name: 'Ann', email: 'a@tenant-a.test' }]);
		expect(groups.tentative.map((i) => i.email)).toEqual(['t@tenant-a.test']);
		expect(groups.declined.map((i) => i.email)).toEqual(['d@tenant-a.test']);
		expect(groups.needsAction.map((i) => i.email)).toEqual(['n@tenant-a.test', 'x@tenant-a.test']);
	});

	it('uses the fallback owner when the event names no organizer address', () => {
		const groups = groupInviteesByStatus(
			meeting({ me: attendee('me@tenant-a.test', 'accepted') }),
			'me@tenant-a.test'
		);
		expect(groups.accepted).toEqual([]);
	});

	it('is empty for an event without participants', () => {
		const groups = groupInviteesByStatus(
			meeting(undefined as unknown as Record<string, Participant>),
			'me@tenant-a.test'
		);
		expect(Object.values(groups).every((g) => g.length === 0)).toBe(true);
	});
});

describe('meetings', () => {
	it('is a meeting when a participant has a role or an answer', () => {
		expect(eventHasParticipants(meeting({ o: organizer }))).toBe(true);
		expect(
			eventHasParticipants(meeting({ p: { name: 'x', participationStatus: 'accepted' } }))
		).toBe(true);
	});

	it('is not a meeting with only bare participants, none at all, or no event', () => {
		expect(eventHasParticipants(meeting({ p: { name: 'x', roles: {} } }))).toBe(false);
		expect(eventHasParticipants(meeting({}))).toBe(false);
		expect(eventHasParticipants(null)).toBe(false);
	});
});

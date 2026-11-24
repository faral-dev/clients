import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEvent } from '$lib/api/types.js';
import { APIError } from '$lib/api/client.js';

const h = vi.hoisted(() => ({
	createCalendarEvent: vi.fn(),
	findCalendarEventByUID: vi.fn(),
	getCalendars: vi.fn(),
	updateCalendarEvent: vi.fn(),
	encrypt: vi.fn()
}));

vi.mock('$lib/api/calendar.js', () => ({
	createCalendarEvent: h.createCalendarEvent,
	findCalendarEventByUID: h.findCalendarEventByUID,
	getCalendars: h.getCalendars,
	updateCalendarEvent: h.updateCalendarEvent
}));
vi.mock('$lib/vault/calendar-crypto.js', () => ({ encryptEventFields: h.encrypt }));

import {
	addInviteToCalendar,
	applyInviteUpdate,
	personalCalendarId,
	timingChanged
} from './invite-actions.js';
import type { ParsedInvite } from './invite.js';

const ME = 'me@faral.io';

function invite(over: Partial<ParsedInvite> = {}): ParsedInvite {
	return {
		method: 'REQUEST',
		uid: 'u1',
		sequence: 2,
		title: 'Planning',
		location: 'Room 1',
		description: 'Agenda',
		start: '2026-11-18T14:00:00',
		timeZone: 'Europe/Amsterdam',
		unknownZone: false,
		allDay: false,
		duration: 'PT1H',
		rrule: 'FREQ=WEEKLY;BYDAY=WE',
		cancelled: false,
		organizer: { email: 'host@x.example' },
		attendees: [{ email: ME }],
		...over
	};
}

function copy(over: Partial<CalendarEvent> = {}): CalendarEvent {
	return {
		id: 'ev1',
		calendarIds: { c: true },
		uid: 'u1',
		sequence: 1,
		start: '2026-11-18T14:00:00',
		duration: 'PT1H',
		timeZone: 'Europe/Amsterdam',
		recurrenceRule: { frequency: 'weekly', byDay: [{ day: 'we' }] },
		participants: {
			organizer: { calendarAddress: 'mailto:host@x.example', roles: { owner: true } },
			me: { calendarAddress: `mailto:${ME}`, participationStatus: 'accepted' }
		},
		...over
	};
}

beforeEach(() => {
	vi.clearAllMocks();
	h.encrypt.mockImplementation(async (req: unknown) => ({ ...(req as object), encrypted: true }));
	h.getCalendars.mockResolvedValue([{ id: 'personal' }, { id: 'other' }]);
	h.updateCalendarEvent.mockResolvedValue({ status: 'updated' });
});

describe('timingChanged', () => {
	it('is false when only the details changed', () => {
		expect(
			timingChanged(
				invite({ title: 'New', location: 'Elsewhere', description: 'New agenda' }),
				copy()
			)
		).toBe(false);
		// Equivalent forms of the same length and rule.
		expect(timingChanged(invite({ duration: 'PT60M' }), copy())).toBe(false);
		expect(
			timingChanged(
				invite({ rrule: 'FREQ=WEEKLY;INTERVAL=1;BYDAY=WE' }),
				copy({
					recurrenceRules: [{ frequency: 'weekly', interval: 1, byDay: [{ day: 'we' }] }],
					recurrenceRule: undefined
				})
			)
		).toBe(false);
	});

	it('is true for another start, length, zone or repeat', () => {
		expect(timingChanged(invite({ start: '2026-11-18T15:00:00' }), copy())).toBe(true);
		expect(timingChanged(invite({ start: '2026-11-19T14:00:00' }), copy())).toBe(true);
		expect(timingChanged(invite({ duration: 'PT90M' }), copy())).toBe(true);
		expect(timingChanged(invite({ timeZone: 'Europe/London' }), copy())).toBe(true);
		expect(timingChanged(invite({ rrule: 'FREQ=WEEKLY;BYDAY=TH' }), copy())).toBe(true);
		expect(timingChanged(invite({ rrule: undefined }), copy())).toBe(true);
		expect(timingChanged(invite(), copy({ recurrenceRule: undefined }))).toBe(true);
	});
});

describe('applyInviteUpdate', () => {
	it('keeps the answer when only the details changed', async () => {
		const result = await applyInviteUpdate(invite({ location: 'Room 2' }), copy(), [ME]);
		expect(result).toEqual({ answerReset: false });
		const [id, request] = h.updateCalendarEvent.mock.calls[0];
		expect(id).toBe('ev1');
		expect(request).toMatchObject({
			sequence: 2,
			location: 'Room 2',
			recurrenceRules: [{ frequency: 'weekly', byDay: [{ day: 'we' }] }],
			encrypted: true
		});
		expect(request.participants.me.participationStatus).toBe('accepted');
		// Notes and location are encrypted to the user alone.
		expect(h.encrypt).toHaveBeenCalledWith(expect.anything(), { selfOnly: true });
	});

	it('asks again when the time moved', async () => {
		const result = await applyInviteUpdate(invite({ start: '2026-11-18T16:00:00' }), copy(), [ME]);
		expect(result).toEqual({ answerReset: true });
		const request = h.updateCalendarEvent.mock.calls[0][1];
		expect(request.start).toBe('2026-11-18T16:00:00');
		expect(request.participants.me.participationStatus).toBe('needs-action');
		// The organizer entry is left alone.
		expect(request.participants.organizer).toEqual(copy().participants!.organizer);
	});

	it('does not report a reset when the user had not answered', async () => {
		const unanswered = copy();
		unanswered.participants!.me.participationStatus = 'needs-action';
		expect(
			await applyInviteUpdate(invite({ start: '2026-11-18T16:00:00' }), unanswered, [ME])
		).toEqual({ answerReset: false });
	});

	it('removes a repeat the organizer dropped', async () => {
		await applyInviteUpdate(invite({ rrule: undefined }), copy(), [ME]);
		expect(h.updateCalendarEvent.mock.calls[0][1].recurrenceRules).toEqual([]);
	});

	it('fails when the server refuses, so the caller can retry', async () => {
		h.updateCalendarEvent.mockRejectedValueOnce(new Error('offline'));
		await expect(applyInviteUpdate(invite(), copy(), [ME])).rejects.toThrow('offline');
	});
});

describe('addInviteToCalendar', () => {
	it('adds to the first calendar with the UID and sequence, encrypted to the user', async () => {
		h.createCalendarEvent.mockResolvedValue({ id: 'new-id' });
		expect(await addInviteToCalendar(invite(), { email: ME })).toBe('new-id');
		const request = h.createCalendarEvent.mock.calls[0][0];
		expect(request).toMatchObject({
			calendarId: 'personal',
			uid: 'u1',
			sequence: 2,
			encrypted: true
		});
		expect(h.encrypt).toHaveBeenCalledWith(expect.anything(), { selfOnly: true });
	});

	it('uses the copy another client added meanwhile', async () => {
		h.createCalendarEvent.mockRejectedValue(new APIError(409, 'event already exists'));
		h.findCalendarEventByUID.mockResolvedValue({ id: 'theirs' });
		expect(await addInviteToCalendar(invite(), { email: ME })).toBe('theirs');
	});

	it('passes other errors on', async () => {
		h.createCalendarEvent.mockRejectedValue(new APIError(500, 'boom'));
		await expect(addInviteToCalendar(invite(), { email: ME })).rejects.toThrow('boom');
		h.createCalendarEvent.mockRejectedValue(new APIError(409, 'event already exists'));
		h.findCalendarEventByUID.mockResolvedValue(null);
		await expect(addInviteToCalendar(invite(), { email: ME })).rejects.toThrow(
			'event already exists'
		);
	});

	it('needs a calendar to add to', async () => {
		h.getCalendars.mockResolvedValue([]);
		await expect(personalCalendarId()).rejects.toThrow('You have no calendar to add this to');
	});
});

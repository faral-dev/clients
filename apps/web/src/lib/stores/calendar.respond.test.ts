import { beforeEach, describe, expect, it, vi } from 'vitest';

// Answering an invitation from the calendar. In the user's own calendar the answer goes through
// the respond endpoint, which also tells an organizer outside faral; a shared calendar has no
// such endpoint yet and keeps the old behaviour: save the status, remove on decline.

const h = vi.hoisted(() => ({
	getCalendars: vi.fn(),
	queryCalendarEvents: vi.fn(),
	createCalendarEvent: vi.fn(),
	updateCalendarEvent: vi.fn(),
	deleteCalendarEvent: vi.fn(),
	respondToCalendarEvent: vi.fn(),
	parseCalendarICS: vi.fn(),
	cancelCalendarEvent: vi.fn(),
	excludeCalendarOccurrence: vi.fn(),
	overrideCalendarOccurrence: vi.fn(),
	removeCalendarOccurrenceOverride: vi.fn(),
	listMySharedResources: vi.fn(),
	encryptEventFields: vi.fn(),
	decryptEventList: vi.fn(),
	encryptSharedEventFields: vi.fn(),
	decryptSharedEventList: vi.fn()
}));

vi.mock('$app/env', () => ({ browser: false }));
vi.mock('$lib/api/calendar.js', () => h);
vi.mock('$lib/api/shared-resources.js', () => ({ listMySharedResources: h.listMySharedResources }));
vi.mock('$lib/vault/calendar-crypto.js', () => ({
	encryptEventFields: h.encryptEventFields,
	decryptEventList: h.decryptEventList
}));
vi.mock('$lib/vault/shared-calendar-crypto.js', () => ({
	encryptSharedEventFields: h.encryptSharedEventFields,
	decryptSharedEventList: h.decryptSharedEventList
}));

import { calendar } from './calendar.svelte.js';
import type { CalendarEvent } from '$lib/api/types.js';

const OWN = { id: 'cal-own', name: 'Personal', color: null };
const SHARED = { id: 'cal-team', name: 'Calendar', color: null };
const TEAM = {
	id: 'res-1',
	type: 'calendar',
	name: 'Team',
	provisioning_status: 'ready',
	permissions: ['view', 'edit']
};

const invitation: CalendarEvent = {
	id: 'e1',
	calendarIds: { 'cal-own': true },
	start: '2026-11-18T14:00:00',
	organizerCalendarAddress: 'mailto:host@example.com',
	participants: {
		organizer: { calendarAddress: 'mailto:host@example.com', roles: { owner: true } },
		me: {
			calendarAddress: 'mailto:me@faralmail.com',
			roles: { attendee: true },
			participationStatus: 'needs-action'
		}
	}
};

beforeEach(async () => {
	vi.clearAllMocks();
	h.getCalendars.mockImplementation((account?: string) =>
		Promise.resolve(account ? [SHARED] : [OWN])
	);
	h.listMySharedResources.mockResolvedValue([TEAM]);
	h.queryCalendarEvents.mockResolvedValue({ events: [invitation], total: 1, position: 0 });
	h.decryptEventList.mockImplementation((l: unknown) => Promise.resolve(l));
	h.decryptSharedEventList.mockImplementation((l: unknown) => Promise.resolve(l));
	h.encryptEventFields.mockImplementation((r: unknown) => Promise.resolve(r));
	h.encryptSharedEventFields.mockImplementation((r: unknown) => Promise.resolve(r));
	h.updateCalendarEvent.mockResolvedValue({ status: 'ok' });
	h.deleteCalendarEvent.mockResolvedValue({ status: 'deleted' });
	await calendar.loadCalendars();
});

describe('calendar store — answering an invitation', () => {
	it('answers in the user’s own calendar through the respond endpoint', async () => {
		await calendar.selectCalendar('cal-own');
		h.respondToCalendarEvent.mockResolvedValue({ status: 'accepted', replySent: true });

		await expect(calendar.respondToInvitation(invitation, 'me', 'accepted')).resolves.toEqual({
			replySent: true
		});

		expect(h.respondToCalendarEvent).toHaveBeenCalledWith('e1', 'accepted');
		expect(h.updateCalendarEvent).not.toHaveBeenCalled();
		expect(h.deleteCalendarEvent).not.toHaveBeenCalled();
	});

	it('drops a declined event the server removed', async () => {
		await calendar.selectCalendar('cal-own');
		await calendar.loadEventsInRange('2026-11-01T00:00:00', '2026-12-01T00:00:00');
		expect(calendar.events.map((e) => e.id)).toContain('e1');
		h.respondToCalendarEvent.mockResolvedValue({
			status: 'declined',
			replySent: true,
			removed: true
		});

		await calendar.respondToInvitation(invitation, 'me', 'declined');

		expect(calendar.events.map((e) => e.id)).not.toContain('e1');
		expect(h.deleteCalendarEvent).not.toHaveBeenCalled();
	});

	it('keeps a declined event the server could not remove', async () => {
		await calendar.selectCalendar('cal-own');
		await calendar.loadEventsInRange('2026-11-01T00:00:00', '2026-12-01T00:00:00');
		h.respondToCalendarEvent.mockResolvedValue({
			status: 'declined',
			replySent: true,
			removed: false
		});

		await calendar.respondToInvitation(invitation, 'me', 'declined');

		expect(calendar.events.map((e) => e.id)).toContain('e1');
	});

	it('saves the answer in a shared calendar and removes it on decline, without a reply', async () => {
		await calendar.selectCalendar('cal-team');

		await expect(calendar.respondToInvitation(invitation, 'me', 'declined')).resolves.toEqual({
			replySent: false
		});

		expect(h.respondToCalendarEvent).not.toHaveBeenCalled();
		const [id, req, account] = h.updateCalendarEvent.mock.calls[0];
		expect(id).toBe('e1');
		expect(account).toBe('res-1');
		expect(req.participants.me.participationStatus).toBe('declined');
		expect(req.organizerCalendarAddress).toBe('mailto:host@example.com');
		expect(h.deleteCalendarEvent).toHaveBeenCalledWith('e1', 'res-1');
	});

	it('does not remove a shared event the user accepted', async () => {
		await calendar.selectCalendar('cal-team');
		await calendar.respondToInvitation(invitation, 'me', 'accepted');
		expect(h.deleteCalendarEvent).not.toHaveBeenCalled();
	});
});

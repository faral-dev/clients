import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	getCalendars: vi.fn(),
	queryCalendarEvents: vi.fn(),
	createCalendarEvent: vi.fn(),
	updateCalendarEvent: vi.fn(),
	deleteCalendarEvent: vi.fn(),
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

const OWN = { id: 'cal-own', name: 'Personal', color: null };
const SHARED = { id: 'cal-team', name: 'Calendar', color: null };

const TEAM_RESOURCE = {
	id: 'res-1',
	type: 'calendar',
	name: 'Team calendar',
	provisioning_status: 'ready',
	permissions: ['view', 'edit']
};

beforeEach(() => {
	vi.clearAllMocks();
	h.getCalendars.mockImplementation((account?: string) =>
		Promise.resolve(account ? [SHARED] : [OWN])
	);
	h.listMySharedResources.mockResolvedValue([]);
	h.queryCalendarEvents.mockResolvedValue({ events: [] });
	h.decryptEventList.mockImplementation((l: unknown) => Promise.resolve(l));
	h.decryptSharedEventList.mockImplementation((l: unknown) => Promise.resolve(l));
	h.encryptEventFields.mockImplementation((r: unknown) => Promise.resolve(r));
	h.encryptSharedEventFields.mockImplementation((r: unknown) => Promise.resolve(r));
});

describe('loading calendars', () => {
	it('lists the user’s own calendars when nothing is shared', async () => {
		await calendar.loadCalendars();

		expect(calendar.calendars.map((c) => c.id)).toEqual(['cal-own']);
		expect(calendar.calendars[0].resourceId).toBeUndefined();
	});

	it('adds shared calendars, tagged with the resource they came from', async () => {
		h.listMySharedResources.mockResolvedValue([TEAM_RESOURCE]);

		await calendar.loadCalendars();

		expect(h.getCalendars).toHaveBeenCalledWith('res-1');
		const shared = calendar.calendars.find((c) => c.id === 'cal-team');
		expect(shared).toMatchObject({
			resourceId: 'res-1',
			resourceName: 'Team calendar',
			readOnly: false
		});
	});

	// A `view` grant is not permission to change anything, and the UI has to know.
	it('marks a view-only grant read-only', async () => {
		h.listMySharedResources.mockResolvedValue([{ ...TEAM_RESOURCE, permissions: ['view'] }]);

		await calendar.loadCalendars();

		expect(calendar.calendars.find((c) => c.id === 'cal-team')?.readOnly).toBe(true);
	});

	// Stalwart provisioning finishes after the resource is created; an unready calendar
	// answers 409 to everything, so listing it would only offer a broken entry.
	it('skips a shared calendar the mail server has not finished setting up', async () => {
		h.listMySharedResources.mockResolvedValue([
			{ ...TEAM_RESOURCE, provisioning_status: 'pending' }
		]);

		await calendar.loadCalendars();

		expect(calendar.calendars.map((c) => c.id)).toEqual(['cal-own']);
	});

	it('ignores mailbox resources — those are not calendars', async () => {
		h.listMySharedResources.mockResolvedValue([{ ...TEAM_RESOURCE, type: 'mailbox' }]);

		await calendar.loadCalendars();

		expect(calendar.calendars.map((c) => c.id)).toEqual(['cal-own']);
	});

	// One unreachable shared calendar must not cost the user their own.
	it('keeps personal calendars when a shared one cannot be read', async () => {
		h.listMySharedResources.mockResolvedValue([TEAM_RESOURCE]);
		h.getCalendars.mockImplementation((account?: string) =>
			account ? Promise.reject(new Error('gone')) : Promise.resolve([OWN])
		);

		await calendar.loadCalendars();

		expect(calendar.calendars.map((c) => c.id)).toEqual(['cal-own']);
	});

	it('keeps personal calendars when the resource listing fails entirely', async () => {
		h.listMySharedResources.mockRejectedValue(new Error('down'));

		await calendar.loadCalendars();

		expect(calendar.calendars.map((c) => c.id)).toEqual(['cal-own']);
	});
});

// The routing is the whole feature: a call about a shared calendar must reach the RESOURCE's
// account and use the RESOURCE's key. Sending either to the user's own account would write
// an event nobody else can read, or read nothing at all.
describe('routing by calendar', () => {
	beforeEach(async () => {
		h.listMySharedResources.mockResolvedValue([TEAM_RESOURCE]);
		await calendar.loadCalendars();
	});

	it('reads a personal calendar on the user’s own account, with their own key', async () => {
		await calendar.selectCalendar('cal-own');

		const lastQuery = h.queryCalendarEvents.mock.calls.at(-1)!;
		expect(lastQuery[5]).toBeUndefined();
		expect(h.decryptEventList).toHaveBeenCalled();
		expect(h.decryptSharedEventList).not.toHaveBeenCalled();
	});

	it('reads a shared calendar on the resource account, with the resource key', async () => {
		await calendar.selectCalendar('cal-team');

		const lastQuery = h.queryCalendarEvents.mock.calls.at(-1)!;
		expect(lastQuery[5]).toBe('res-1');
		expect(h.decryptSharedEventList).toHaveBeenCalled();
	});

	it('creates an event on the shared calendar with the resource key and account', async () => {
		await calendar.selectCalendar('cal-team');
		h.createCalendarEvent.mockResolvedValue({ id: 'ev-1' });

		await calendar.createEvent({ title: 'Standup', start: '2026-10-01T09:00:00Z' });

		expect(h.encryptSharedEventFields).toHaveBeenCalledWith(expect.anything(), 'res-1');
		expect(h.encryptEventFields).not.toHaveBeenCalled();
		expect(h.createCalendarEvent.mock.calls.at(-1)![1]).toBe('res-1');
	});

	it('creates an event on a personal calendar with the personal key and no account', async () => {
		await calendar.selectCalendar('cal-own');
		h.createCalendarEvent.mockResolvedValue({ id: 'ev-2' });

		await calendar.createEvent({ title: 'Dentist', start: '2026-10-01T09:00:00Z' });

		expect(h.encryptEventFields).toHaveBeenCalled();
		expect(h.encryptSharedEventFields).not.toHaveBeenCalled();
		expect(h.createCalendarEvent.mock.calls.at(-1)![1]).toBeUndefined();
	});

	it('deletes from the account the calendar belongs to', async () => {
		await calendar.selectCalendar('cal-team');
		h.deleteCalendarEvent.mockResolvedValue({ status: 'ok' });

		await calendar.deleteEvent('ev-1');

		expect(h.deleteCalendarEvent.mock.calls.at(-1)![1]).toBe('res-1');
	});
});

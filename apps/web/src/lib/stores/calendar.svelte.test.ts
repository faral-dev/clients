import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CalendarEvent, RecurrenceRule } from '$lib/api/types.js';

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
	encryptOverrideFields: vi.fn(),
	decryptEventList: vi.fn(),
	encryptSharedEventFields: vi.fn(),
	encryptSharedOverrideFields: vi.fn(),
	decryptSharedEventList: vi.fn()
}));

vi.mock('$app/env', () => ({ browser: true }));
vi.mock('$lib/api/calendar.js', () => h);
vi.mock('$lib/api/shared-resources.js', () => ({ listMySharedResources: h.listMySharedResources }));
vi.mock('$lib/vault/calendar-crypto.js', () => ({
	encryptEventFields: h.encryptEventFields,
	encryptOverrideFields: h.encryptOverrideFields,
	decryptEventList: h.decryptEventList
}));
vi.mock('$lib/vault/shared-calendar-crypto.js', () => ({
	encryptSharedEventFields: h.encryptSharedEventFields,
	encryptSharedOverrideFields: h.encryptSharedOverrideFields,
	decryptSharedEventList: h.decryptSharedEventList
}));

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
	configurable: true,
	value: {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, String(v)),
		removeItem: (k: string) => void storage.delete(k),
		clear: () => storage.clear()
	}
});

const OWN = { id: 'cal-own', name: 'Personal', color: null };
const WORK = { id: 'cal-work', name: 'Work', color: null };
const TEAM = { id: 'cal-team', name: 'Calendar', color: null };

const TEAM_RESOURCE = {
	id: 'res-1',
	type: 'calendar',
	name: 'Team',
	provisioning_status: 'ready',
	permissions: ['view', 'edit']
};

/** A fresh store, so module state (selection, last range) does not leak between tests. */
async function fresh(calendars = [OWN, WORK]) {
	vi.resetModules();
	h.getCalendars.mockImplementation((account?: string) =>
		Promise.resolve(account ? [TEAM] : calendars)
	);
	const { calendar } = await import('./calendar.svelte.js');
	return calendar;
}

async function withEvents(list: CalendarEvent[]) {
	const store = await fresh();
	await store.loadCalendars();
	h.queryCalendarEvents.mockResolvedValue({ events: list, total: list.length, position: 0 });
	return store;
}

function ev(id: string, start: string, extra: Partial<CalendarEvent> = {}): CalendarEvent {
	return { id, calendarIds: { 'cal-own': true }, title: id, start, duration: 'PT1H', ...extra };
}

function weekly(extra: Partial<RecurrenceRule> = {}): RecurrenceRule {
	return { frequency: 'weekly', ...extra };
}

const MARCH = ['2026-03-01T00:00:00.000Z', '2026-04-01T00:00:00.000Z'] as const;

beforeEach(() => {
	vi.clearAllMocks();
	storage.clear();
	h.listMySharedResources.mockResolvedValue([]);
	h.queryCalendarEvents.mockResolvedValue({ events: [], total: 0, position: 0 });
	h.decryptEventList.mockImplementation((l: unknown) => Promise.resolve(l));
	h.decryptSharedEventList.mockImplementation((l: unknown) => Promise.resolve(l));
	h.encryptEventFields.mockImplementation((r: object) => Promise.resolve({ ...r, sealed: 'own' }));
	h.encryptSharedEventFields.mockImplementation((r: object) =>
		Promise.resolve({ ...r, sealed: 'shared' })
	);
	h.encryptOverrideFields.mockImplementation((o: object) =>
		Promise.resolve({ ...o, sealed: 'own' })
	);
	h.encryptSharedOverrideFields.mockImplementation((o: object) =>
		Promise.resolve({ ...o, sealed: 'shared' })
	);
	h.createCalendarEvent.mockResolvedValue({ id: 'new' });
	h.updateCalendarEvent.mockResolvedValue({ status: 'updated' });
	h.deleteCalendarEvent.mockResolvedValue({ status: 'deleted' });
});

describe('choosing a calendar', () => {
	it('opens the first calendar on a first visit', async () => {
		const store = await fresh();
		await store.loadCalendars();
		expect(store.selectedCalendarId).toBe('cal-own');
		expect(store.loadingCalendars).toBe(false);
	});

	it('reopens the calendar the user had open before a refresh', async () => {
		storage.set('faral:calendar:calendarId', 'cal-work');
		const store = await fresh();
		await store.loadCalendars();
		expect(store.selectedCalendarId).toBe('cal-work');
	});

	it('falls back to the first calendar when the remembered one is gone', async () => {
		storage.set('faral:calendar:calendarId', 'cal-deleted');
		const store = await fresh();
		await store.loadCalendars();
		expect(store.selectedCalendarId).toBe('cal-own');
	});

	it('moves off a calendar that disappears on a reload', async () => {
		const store = await fresh();
		await store.loadCalendars();
		await store.selectCalendar('cal-work');

		h.getCalendars.mockResolvedValue([OWN]);
		await store.loadCalendars();

		expect(store.selectedCalendarId).toBe('cal-own');
	});

	it('remembers a picked calendar and loads its events', async () => {
		const store = await fresh();
		await store.loadCalendars();
		h.queryCalendarEvents.mockClear();

		await store.selectCalendar('cal-work');

		expect(storage.get('faral:calendar:calendarId')).toBe('cal-work');
		expect(h.queryCalendarEvents).toHaveBeenCalledTimes(1);
		expect(h.queryCalendarEvents.mock.calls[0][0]).toBe('cal-work');
	});

	it('remembers the date and view across a refresh', async () => {
		const store = await fresh();
		store.setSelectedDate('2026-05-14');
		store.saveViewMode('week');

		const reloaded = await fresh();
		expect(reloaded.selectedDate).toBe('2026-05-14');
		expect(reloaded.getSavedViewMode()).toBe('week');
	});

	it('counts requests for a new event, so every press of c opens the editor', async () => {
		const store = await fresh();
		store.requestNewEvent();
		store.requestNewEvent();
		expect(store.newEventRequested).toBe(2);
	});
});

describe('loading a window of events', () => {
	// Recurring events that started before the window still recur into it, so the query is
	// bounded only at the end and expansion trims to the window.
	function queried() {
		const [calendarId, from, to, , , account] = h.queryCalendarEvents.mock.calls.at(-1)!;
		return { calendarId, from, to, account };
	}

	it('loads a month from its first day to the first of the next', async () => {
		const store = await withEvents([]);
		store.setSelectedDate('2026-03-18');
		await store.loadEventsForMonth();
		expect(queried()).toEqual({
			calendarId: 'cal-own',
			from: undefined,
			to: '2026-04-01T00:00:00.000Z',
			account: undefined
		});
	});

	it('loads a week from Sunday to Sunday', async () => {
		const store = await withEvents([ev('a', '2026-03-17T09:00:00')]);
		await store.loadEventsForWeek('2026-03-18');
		expect(queried().to).toBe('2026-03-22T00:00:00.000Z');
		expect(store.events.map((e) => e.id)).toEqual(['a']);
	});

	it('loads a single day', async () => {
		const store = await withEvents([]);
		await store.loadEventsForDay('2026-12-31');
		expect(queried().to).toBe('2027-01-01T00:00:00.000Z');
	});

	it('reloads the window it last showed', async () => {
		const store = await withEvents([]);
		await store.loadEventsForDay('2026-03-18');
		h.queryCalendarEvents.mockClear();

		await store.reloadEvents();

		expect(queried().to).toBe('2026-03-19T00:00:00.000Z');
	});

	it('reloads the selected month when nothing has been shown yet', async () => {
		const store = await withEvents([]);
		store.setSelectedDate('2026-02-10');
		await store.reloadEvents();
		expect(queried().to).toBe('2026-03-01T00:00:00.000Z');
	});

	it('shows nothing without a calendar, and asks the server nothing', async () => {
		const store = await fresh([]);
		await store.loadCalendars();
		await store.loadEventsInRange(...MARCH);
		expect(store.events).toEqual([]);
		expect(h.queryCalendarEvents).not.toHaveBeenCalled();
	});

	it('stops showing the spinner when a load fails', async () => {
		const store = await withEvents([]);
		h.queryCalendarEvents.mockRejectedValue(new Error('offline'));
		await expect(store.loadEventsInRange(...MARCH)).rejects.toThrow('offline');
		expect(store.loadingEvents).toBe(false);
	});

	it('loads today’s events for the agenda, bounded on both sides', async () => {
		const store = await withEvents([ev('today', '2026-03-18T09:00:00')]);
		await store.loadTodayEvents();

		const [calendarId, from, to] = h.queryCalendarEvents.mock.calls.at(-1)!;
		expect(calendarId).toBe('cal-own');
		const today = new Date().toISOString().slice(0, 10);
		expect(from).toBe(`${today}T00:00:00.000Z`);
		expect(new Date(to).getTime() - new Date(from).getTime()).toBe(24 * 3600 * 1000);
		expect(store.todayEvents.map((e) => e.id)).toEqual(['today']);
		expect(store.loadingTodayEvents).toBe(false);
	});

	it('loads the calendars first when the agenda is opened before the calendar', async () => {
		const store = await fresh();
		await store.loadTodayEvents();
		expect(h.getCalendars).toHaveBeenCalled();
		expect(h.queryCalendarEvents.mock.calls.at(-1)![0]).toBe('cal-own');
	});

	it('says so when the account has no calendar yet', async () => {
		const store = await fresh([]);
		await expect(store.loadTodayEvents()).rejects.toThrow(
			'No calendar available for this account yet'
		);
	});
});

describe('repeating events', () => {
	async function expand(list: CalendarEvent[], range: readonly [string, string] = MARCH) {
		const store = await withEvents(list);
		await store.loadEventsInRange(...range);
		return store.events;
	}

	it('shows each occurrence in the window, each pointing back at the series', async () => {
		const events = await expand([
			ev('standup', '2026-02-02T09:00:00', { recurrenceRules: [weekly()] })
		]);

		expect(events.map((e) => e.start)).toEqual([
			'2026-03-02T09:00:00',
			'2026-03-09T09:00:00',
			'2026-03-16T09:00:00',
			'2026-03-23T09:00:00',
			'2026-03-30T09:00:00'
		]);
		for (const e of events) {
			expect(e.id).toBe('standup');
			expect(e._masterEventId).toBe('standup');
			expect(e._occurrenceDate).toBe(e.start);
		}
	});

	it('reads the singular recurrenceRule the mail server sends', async () => {
		const events = await expand([ev('s', '2026-03-02T09:00:00', { recurrenceRule: weekly() })]);
		expect(events).toHaveLength(5);
	});

	it.each([
		['every other week', weekly({ interval: 2 }), ['2026-03-02', '2026-03-16', '2026-03-30']],
		['a fixed number of times', weekly({ count: 2 }), ['2026-03-02', '2026-03-09']],
		['until a date', weekly({ until: '2026-03-10T00:00:00' }), ['2026-03-02', '2026-03-09']],
		[
			'on several weekdays',
			weekly({ byDay: [{ day: 'mo' }, { day: 'TH' }], count: 4 }),
			['2026-03-02', '2026-03-05', '2026-03-09', '2026-03-12']
		],
		[
			'daily',
			{ frequency: 'daily', count: 3 } as RecurrenceRule,
			['2026-03-02', '2026-03-03', '2026-03-04']
		],
		['monthly', { frequency: 'monthly' } as RecurrenceRule, ['2026-03-02']]
	])('repeats %s', async (_, rule, days) => {
		const events = await expand([ev('s', '2026-03-02T09:00:00', { recurrenceRules: [rule] })]);
		expect(events.map((e) => e.start!.slice(0, 10))).toEqual(days);
	});

	it('leaves out a deleted occurrence', async () => {
		const events = await expand([
			ev('s', '2026-03-02T09:00:00', {
				recurrenceRules: [weekly({ count: 3 })],
				recurrenceOverrides: { '2026-03-09T09:00:00': { excluded: true } }
			})
		]);
		expect(events.map((e) => e.start)).toEqual(['2026-03-02T09:00:00', '2026-03-16T09:00:00']);
	});

	it('applies an edit to that one occurrence only', async () => {
		const events = await expand([
			ev('s', '2026-03-02T09:00:00', {
				location: 'Room 1',
				recurrenceRules: [weekly({ count: 2 })],
				recurrenceOverrides: {
					'2026-03-09T09:00:00': {
						title: 'Moved',
						start: '2026-03-09T11:00:00',
						duration: 'PT30M',
						location: 'Room 2',
						description: 'One-off'
					}
				}
			})
		]);

		expect(events[0]).toMatchObject({
			title: 's',
			start: '2026-03-02T09:00:00',
			location: 'Room 1'
		});
		expect(events[1]).toMatchObject({
			title: 'Moved',
			start: '2026-03-09T11:00:00',
			duration: 'PT30M',
			location: 'Room 2',
			description: 'One-off',
			// Still addressed by its original slot, which is the key the server knows it by.
			_occurrenceDate: '2026-03-09T09:00:00'
		});
	});

	it('shows a series whose rule cannot be read as a single event', async () => {
		const events = await expand([
			ev('s', '2026-03-02T09:00:00', {
				recurrenceRules: [{ frequency: 'fortnightly' } as unknown as RecurrenceRule]
			})
		]);
		expect(events.map((e) => e.id)).toEqual(['s']);
		expect(events[0]._masterEventId).toBeUndefined();
	});

	it('shows a series whose rule yields nothing in the window once, at its own start', async () => {
		const events = await expand([
			ev('s', '2026-03-10T09:00:00', {
				recurrenceRules: [weekly({ until: '2026-03-01T00:00:00' })]
			})
		]);
		expect(events).toEqual([
			expect.objectContaining({ id: 's', _occurrenceDate: '2026-03-10T09:00:00' })
		]);
	});

	it('drops a series that has ended before the window', async () => {
		const events = await expand([
			ev('s', '2026-01-05T09:00:00', { recurrenceRules: [weekly({ count: 2 })] })
		]);
		expect(events).toEqual([]);
	});

	it('passes single events through untouched', async () => {
		const single = ev('one', '2026-03-04T15:00:00');
		const events = await expand([single]);
		expect(events).toEqual([single]);
	});

	// Regression: occurrences were computed as instants, so a weekly 09:00 meeting moved to
	// 10:00 once daylight saving time began, and a deleted occurrence after the change came
	// back because its key no longer matched.
	describe('across a daylight saving change', () => {
		const originalTZ = process.env.TZ;
		beforeEach(() => {
			process.env.TZ = 'Europe/Amsterdam';
		});
		afterEach(() => {
			process.env.TZ = originalTZ;
		});

		it('keeps the wall-clock time of every occurrence', async () => {
			const events = await expand(
				[
					ev('s', '2026-03-02T09:00:00', {
						recurrenceRules: [weekly()],
						recurrenceOverrides: { '2026-04-06T09:00:00': { excluded: true } }
					})
				],
				['2026-03-20T00:00:00.000Z', '2026-04-14T00:00:00.000Z']
			);

			// Summer time starts in Amsterdam on 29 March 2026.
			expect(events.map((e) => e.start)).toEqual([
				'2026-03-23T09:00:00',
				'2026-03-30T09:00:00',
				'2026-04-13T09:00:00'
			]);
		});
	});
});

describe('changing events', () => {
	it('encrypts an update with the calendar’s key, then refreshes the views', async () => {
		const store = await withEvents([]);
		h.queryCalendarEvents.mockClear();

		await store.updateEvent('e-1', { title: 'Secret' });

		expect(h.updateCalendarEvent).toHaveBeenCalledWith(
			'e-1',
			{ title: 'Secret', sealed: 'own' },
			undefined
		);
		expect(h.queryCalendarEvents).toHaveBeenCalledTimes(2); // the month and today
	});

	it('updates a shared calendar’s event on its account, with the resource key', async () => {
		h.listMySharedResources.mockResolvedValue([TEAM_RESOURCE]);
		const store = await withEvents([]);
		await store.selectCalendar('cal-team');

		await store.updateEvent('e-1', { title: 'Secret' });

		expect(h.encryptSharedEventFields).toHaveBeenCalledWith({ title: 'Secret' }, 'res-1');
		expect(h.updateCalendarEvent).toHaveBeenCalledWith(
			'e-1',
			{ title: 'Secret', sealed: 'shared' },
			'res-1'
		);
	});

	it('removes every occurrence of a deleted series from view', async () => {
		const store = await withEvents([
			ev('s', '2026-03-02T09:00:00', { recurrenceRules: [weekly({ count: 3 })] }),
			ev('other', '2026-03-03T09:00:00')
		]);
		await store.loadEventsInRange(...MARCH);
		h.queryCalendarEvents.mockResolvedValue({ events: [], total: 0, position: 0 });

		await store.deleteEvent('s');

		expect(h.deleteCalendarEvent).toHaveBeenCalledWith('s', undefined);
		expect(store.events.map((e) => e.id)).toEqual(['other']);
	});

	it('deletes one occurrence and takes only that one off screen', async () => {
		const store = await withEvents([
			ev('s', '2026-03-02T09:00:00', { recurrenceRules: [weekly({ count: 3 })] })
		]);
		await store.loadEventsInRange(...MARCH);

		await store.excludeOccurrence('s', '2026-03-09T09:00:00');

		expect(h.excludeCalendarOccurrence).toHaveBeenCalledWith('s', '2026-03-09T09:00:00', undefined);
		expect(store.events.map((e) => e._occurrenceDate)).toEqual([
			'2026-03-02T09:00:00',
			'2026-03-16T09:00:00'
		]);
	});

	it('edits one occurrence and reloads the window to show it', async () => {
		const store = await withEvents([]);
		await store.loadEventsInRange(...MARCH);
		h.queryCalendarEvents.mockClear();

		await store.overrideOccurrence('s', '2026-03-09T09:00:00', { title: 'Moved' });

		expect(h.overrideCalendarOccurrence).toHaveBeenCalledWith(
			's',
			'2026-03-09T09:00:00',
			{ title: 'Moved', sealed: 'own' },
			undefined
		);
		expect(h.queryCalendarEvents).toHaveBeenCalledTimes(1);
	});

	// The description and the location of a change to one occurrence went to the server as
	// they were typed. They are encrypted as those of the event are, for the same people.
	it('encrypts a change to one occurrence for the attendees of the event', async () => {
		const participants = { a: { email: 'zq5-anv@faralmail.com' } };
		const store = await withEvents([
			ev('s', '2026-03-02T09:00:00', { recurrenceRules: [weekly()], participants })
		]);
		await store.loadEventsInRange(...MARCH);

		const change = { description: 'Bring the contract', location: 'Room 4' };
		await store.overrideOccurrence('s', '2026-03-09T09:00:00', change);

		expect(h.encryptOverrideFields).toHaveBeenCalledWith(change, participants);
		expect(h.overrideCalendarOccurrence).toHaveBeenCalledWith(
			's',
			'2026-03-09T09:00:00',
			{ ...change, sealed: 'own' },
			undefined
		);
	});

	it('tells the encryption that the event is not loaded, and sends nothing when it stops', async () => {
		const store = await withEvents([]);
		h.encryptOverrideFields.mockRejectedValue(new Error('This event is not loaded.'));

		await expect(
			store.overrideOccurrence('gone', '2026-03-09T09:00:00', { description: 'Private' })
		).rejects.toThrow('not loaded');

		expect(h.encryptOverrideFields).toHaveBeenCalledWith({ description: 'Private' }, null);
		expect(h.overrideCalendarOccurrence).not.toHaveBeenCalled();
	});

	it('encrypts a change to one occurrence in a shared calendar with the resource key', async () => {
		h.listMySharedResources.mockResolvedValue([TEAM_RESOURCE]);
		const store = await withEvents([]);
		await store.selectCalendar('cal-team');

		await store.overrideOccurrence('s', '2026-03-09T09:00:00', { location: 'Room 4' });

		expect(h.encryptSharedOverrideFields).toHaveBeenCalledWith({ location: 'Room 4' }, 'res-1');
		expect(h.encryptOverrideFields).not.toHaveBeenCalled();
		expect(h.overrideCalendarOccurrence).toHaveBeenCalledWith(
			's',
			'2026-03-09T09:00:00',
			{ location: 'Room 4', sealed: 'shared' },
			'res-1'
		);
	});

	it('resets one occurrence and reloads the window to show it', async () => {
		const store = await withEvents([]);
		await store.loadEventsInRange(...MARCH);
		h.queryCalendarEvents.mockClear();

		await store.removeOccurrenceOverride('s', '2026-03-09T09:00:00');

		expect(h.removeCalendarOccurrenceOverride).toHaveBeenCalledWith(
			's',
			'2026-03-09T09:00:00',
			undefined
		);
		expect(h.queryCalendarEvents).toHaveBeenCalledTimes(1);
	});

	it('does not reload an occurrence edit when no window is showing', async () => {
		const store = await withEvents([]);
		h.queryCalendarEvents.mockClear();
		await store.overrideOccurrence('s', '2026-03-09T09:00:00', { title: 'Moved' });
		await store.removeOccurrenceOverride('s', '2026-03-09T09:00:00');
		expect(h.queryCalendarEvents).not.toHaveBeenCalled();
	});

	it('cancels an event — telling attendees first — then deletes it', async () => {
		vi.useFakeTimers();
		try {
			const store = await withEvents([
				ev('meet', '2026-03-04T10:00:00'),
				ev('other', '2026-03-05T10:00:00')
			]);
			await store.loadEventsInRange(...MARCH);

			const done = store.cancelEvent('meet');
			await vi.runAllTimersAsync();
			await done;

			expect(h.cancelCalendarEvent).toHaveBeenCalledWith('meet', undefined);
			expect(h.deleteCalendarEvent).toHaveBeenCalledWith('meet', undefined);
			expect(h.cancelCalendarEvent.mock.invocationCallOrder[0]).toBeLessThan(
				h.deleteCalendarEvent.mock.invocationCallOrder[0]
			);
			expect(store.events.map((e) => e.id)).toEqual(['other']);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('importing an ICS file', () => {
	const ICS = [
		'BEGIN:VCALENDAR',
		'VERSION:2.0',
		'BEGIN:VEVENT',
		'UID:one@example.test',
		'SUMMARY: Kickoff ',
		'DTSTART:20260302T090000',
		'DTEND:20260302T110000',
		'LOCATION:HQ',
		'DESCRIPTION:Secret agenda 7f3a',
		'ATTENDEE:mailto:guest@example.test',
		'END:VEVENT',
		'BEGIN:VEVENT',
		'UID:undated@example.test',
		'SUMMARY:Undated',
		'END:VEVENT',
		'BEGIN:VEVENT',
		'DTSTART:20260303T090000',
		'END:VEVENT',
		'END:VCALENDAR'
	].join('\r\n');
	const file = new File([ICS], 'Team offsite.ics', { type: 'text/calendar' });

	it('reads the file in the browser, and creates each dated event encrypted', async () => {
		const store = await withEvents([]);
		const fetched = vi.spyOn(globalThis, 'fetch');

		await expect(store.importICS(file)).resolves.toBe(2);

		// The file itself goes nowhere: no upload, and no request this store did not make
		// through the calendar API.
		expect(h.parseCalendarICS).not.toHaveBeenCalled();
		expect(fetched).not.toHaveBeenCalled();
		fetched.mockRestore();
		expect(h.createCalendarEvent).toHaveBeenCalledTimes(2);
		expect(h.createCalendarEvent.mock.calls[0]).toEqual([
			expect.objectContaining({
				calendarId: 'cal-own',
				title: 'Kickoff',
				start: '2026-03-02T09:00:00',
				duration: 'PT2H',
				location: 'HQ',
				sealed: 'own'
			}),
			undefined
		]);
		// No title: named after the file. No duration: an hour.
		expect(h.createCalendarEvent.mock.calls[1][0]).toMatchObject({
			title: 'Team offsite',
			duration: 'PT1H'
		});
	});

	it('imports into a shared calendar on its account, with the resource key', async () => {
		h.listMySharedResources.mockResolvedValue([TEAM_RESOURCE]);
		const store = await withEvents([]);
		await store.selectCalendar('cal-team');

		await store.importICS(file);

		expect(h.createCalendarEvent).toHaveBeenCalledWith(
			expect.objectContaining({ calendarId: 'cal-team', sealed: 'shared' }),
			'res-1'
		);
	});

	it('creates nothing from a file with no events', async () => {
		const store = await withEvents([]);
		await expect(store.importICS(new File(['not a calendar'], 'x.ics'))).resolves.toBe(0);
		expect(h.createCalendarEvent).not.toHaveBeenCalled();
	});
});

// Regression: the event query has no start bound and is sorted oldest first, so with more than
// one page of events the first page was all history and this week's events never arrived.
describe('calendars with more events than fit in one page', () => {
	function pagedServer(all: CalendarEvent[], pageSize = 500) {
		h.queryCalendarEvents.mockImplementation(
			(_cal: string, _from: string, _to: string, position: number) => {
				const events = all.slice(position, position + pageSize);
				const nextPosition = position + events.length;
				return Promise.resolve({
					events,
					total: all.length,
					position,
					nextPosition,
					hasMore: nextPosition < all.length
				});
			}
		);
	}

	it('shows this week’s event when it is on the last of several pages', async () => {
		const history = Array.from({ length: 1199 }, (_, i) =>
			ev(`old-${i}`, `2020-01-01T${String(i % 24).padStart(2, '0')}:00:00`)
		);
		const store = await fresh();
		await store.loadCalendars();
		pagedServer([...history, ev('this-week', '2026-03-18T09:00:00')]);

		await store.loadEventsInRange('2026-03-15T00:00:00.000Z', '2026-03-22T00:00:00.000Z');

		expect(h.queryCalendarEvents.mock.calls.map((c) => c[3])).toEqual([0, 500, 1000]);
		expect(store.events.map((e) => e.id)).toContain('this-week');
		expect(store.events).toHaveLength(1200);
	});

	it('pages today’s agenda the same way', async () => {
		const store = await fresh();
		await store.loadCalendars();
		pagedServer(Array.from({ length: 600 }, (_, i) => ev(`e-${i}`, '2026-03-18T09:00:00')));

		await store.loadTodayEvents();

		expect(store.todayEvents).toHaveLength(600);
	});

	it('serves an older server, which sends no paging fields, in one page', async () => {
		const store = await fresh();
		await store.loadCalendars();
		h.queryCalendarEvents.mockResolvedValue({
			events: [ev('a', '2026-03-18T09:00:00')],
			total: 900,
			position: 0
		});

		await store.loadEventsInRange(...MARCH);

		expect(h.queryCalendarEvents).toHaveBeenCalledTimes(1);
		expect(store.events.map((e) => e.id)).toEqual(['a']);
	});

	it('stops when the server does not move on to a new page', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const store = await fresh();
		await store.loadCalendars();
		// Always points at 500, so the second page claims more but goes nowhere.
		h.queryCalendarEvents.mockImplementation(
			(_c: string, _f: string, _t: string, position: number) =>
				Promise.resolve({
					events: [ev(`p${position}`, '2026-03-18T09:00:00')],
					total: 10_000,
					position,
					nextPosition: 500,
					hasMore: true
				})
		);

		await store.loadEventsInRange(...MARCH);

		expect(h.queryCalendarEvents.mock.calls.map((c) => c[3])).toEqual([0, 500]);
		expect(store.events.map((e) => e.id)).toEqual(['p0', 'p500']);
		expect(warn).toHaveBeenCalled();
		warn.mockRestore();
	});

	it('gives up after a bounded number of pages rather than looping forever', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const store = await fresh();
		await store.loadCalendars();
		h.queryCalendarEvents.mockImplementation(
			(_c: string, _f: string, _t: string, position: number) =>
				Promise.resolve({
					events: [],
					total: 0,
					position,
					nextPosition: position + 500,
					hasMore: true
				})
		);

		await store.loadEventsInRange(...MARCH);

		expect(h.queryCalendarEvents).toHaveBeenCalledTimes(50);
		expect(warn).toHaveBeenCalled();
		expect(store.loadingEvents).toBe(false);
		warn.mockRestore();
	});
});

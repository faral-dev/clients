import { afterAll, describe, expect, it } from 'vitest';
import type { CalendarEvent } from '$lib/api/types.js';
import {
	compareEventStart,
	dateKeyToUTCISO,
	eventDateKey,
	formatDateKey,
	groupEventsByDate,
	monthGrid,
	parseDateOnly,
	periodTitle,
	shiftPeriod,
	startOfGrid,
	startOfWeek,
	viewColumns
} from './calendar-dates';

// Amsterdam has daylight saving, so a day step that used milliseconds would land on the wrong
// day around the last Sunday of March and of October. The zone is set before any date below is made.
const originalTZ = process.env.TZ;
process.env.TZ = 'Europe/Amsterdam';
afterAll(() => {
	if (originalTZ === undefined) delete process.env.TZ;
	else process.env.TZ = originalTZ;
});

function event(id: string, start?: string): CalendarEvent {
	return { id, calendarIds: {}, start };
}

const keys = (days: { key: string }[]) => days.map((d) => d.key);

describe('date keys', () => {
	it('round-trips a calendar day through a key', () => {
		expect(formatDateKey(parseDateOnly('2026-03-29'))).toBe('2026-03-29');
		expect(formatDateKey(parseDateOnly('2024-02-29'))).toBe('2024-02-29');
	});

	it('pads month and day to two digits', () => {
		expect(formatDateKey(new Date(2026, 0, 5))).toBe('2026-01-05');
	});

	it('reads a key as local noon, so the day survives any offset', () => {
		const d = parseDateOnly('2026-10-25');
		expect(d.getHours()).toBe(12);
		expect(d.getDate()).toBe(25);
	});

	it('falls back to now for a key that is not a date', () => {
		const before = Date.now();
		const d = parseDateOnly('not-a-date');
		expect(d.getTime()).toBeGreaterThanOrEqual(before);
		expect(parseDateOnly('').getTime()).toBeGreaterThanOrEqual(before);
	});

	it('gives the query bound as midnight UTC of the key, whatever the local zone', () => {
		expect(dateKeyToUTCISO('2026-07-01')).toBe('2026-07-01T00:00:00.000Z');
		expect(dateKeyToUTCISO('2026-12-31')).toBe('2026-12-31T00:00:00.000Z');
	});

	it('files an event under the local day it starts on', () => {
		// 23:30 UTC on 30 June is 01:30 on 1 July in Amsterdam (UTC+2 in summer).
		expect(eventDateKey('2026-06-30T23:30:00Z')).toBe('2026-07-01');
		expect(eventDateKey('2026-06-30T10:00:00')).toBe('2026-06-30');
	});

	it('files no day for a missing or invalid start', () => {
		expect(eventDateKey(undefined)).toBe('');
		expect(eventDateKey('')).toBe('');
		expect(eventDateKey('garbage')).toBe('');
	});
});

describe('weeks and the month grid', () => {
	it('starts a week on the Sunday on or before the date, at midnight', () => {
		const wednesday = new Date(2026, 10, 11, 15, 30);
		const start = startOfWeek(wednesday);
		expect(formatDateKey(start)).toBe('2026-11-08');
		expect(start.getHours()).toBe(0);
		expect(formatDateKey(startOfWeek(new Date(2026, 10, 8)))).toBe('2026-11-08');
	});

	it('starts the month grid on the Sunday before the 1st', () => {
		// 1 November 2026 is a Sunday; 1 October 2026 is a Thursday.
		expect(formatDateKey(startOfGrid(new Date(2026, 10, 20)))).toBe('2026-11-01');
		expect(formatDateKey(startOfGrid(new Date(2026, 9, 20)))).toBe('2026-09-27');
	});

	it('shows six whole weeks, marking the days of the month and today', () => {
		const cells = monthGrid(new Date(2026, 9, 15), new Map(), new Date(2026, 9, 7, 9));
		expect(cells).toHaveLength(42);
		expect(cells[0].key).toBe('2026-09-27');
		expect(cells[41].key).toBe('2026-11-07');
		expect(cells.filter((c) => c.inMonth)).toHaveLength(31);
		expect(cells.filter((c) => c.today).map((c) => c.key)).toEqual(['2026-10-07']);
		expect(cells.find((c) => c.key === '2026-10-25')?.label).toBe(25);
	});

	it('steps one day per cell across the end of daylight saving', () => {
		const cells = monthGrid(new Date(2026, 9, 15), new Map(), new Date(2000, 0, 1));
		const dates = new Set(keys(cells));
		expect(dates.size).toBe(42);
		expect(dates.has('2026-10-25')).toBe(true);
		expect(dates.has('2026-10-26')).toBe(true);
	});

	it('puts each day its events', () => {
		const byDate = groupEventsByDate([event('a', '2026-10-25T09:00:00')]);
		const cells = monthGrid(new Date(2026, 9, 1), byDate, new Date(2000, 0, 1));
		expect(cells.find((c) => c.key === '2026-10-25')?.events.map((e) => e.id)).toEqual(['a']);
		expect(cells.find((c) => c.key === '2026-10-24')?.events).toEqual([]);
	});
});

describe('grouping events by day', () => {
	it('groups by start day and orders each day by start time', () => {
		const byDate = groupEventsByDate([
			event('late', '2026-11-14T16:00:00'),
			event('other-day', '2026-11-15T08:00:00'),
			event('early', '2026-11-14T08:00:00')
		]);
		expect(byDate.get('2026-11-14')?.map((e) => e.id)).toEqual(['early', 'late']);
		expect(byDate.get('2026-11-15')?.map((e) => e.id)).toEqual(['other-day']);
	});

	it('leaves out events without a valid start', () => {
		const byDate = groupEventsByDate([event('none'), event('bad', 'soon')]);
		expect(byDate.size).toBe(0);
	});

	it('orders a missing start before any real one', () => {
		expect(compareEventStart(undefined, '2026-01-01T00:00:00Z')).toBeLessThan(0);
		expect(compareEventStart('2026-01-02T00:00:00Z', '2026-01-01T00:00:00Z')).toBeGreaterThan(0);
		expect(compareEventStart(undefined, undefined)).toBe(0);
	});
});

describe('timeline columns', () => {
	const thursday = parseDateOnly('2026-11-12');
	const today = new Date(2026, 10, 12, 8);

	it('shows the day itself in the day view', () => {
		const cols = viewColumns('day', thursday, new Map(), today);
		expect(keys(cols)).toEqual(['2026-11-12']);
		expect(cols[0].today).toBe(true);
		expect(cols[0].date).toBe(thursday);
	});

	it('shows three days from the date in the 3-day view', () => {
		expect(keys(viewColumns('3day', thursday, new Map(), today))).toEqual([
			'2026-11-12',
			'2026-11-13',
			'2026-11-14'
		]);
	});

	it('shows Monday to Friday of the week in the work-week view', () => {
		expect(keys(viewColumns('workweek', thursday, new Map(), today))).toEqual([
			'2026-11-09',
			'2026-11-10',
			'2026-11-11',
			'2026-11-12',
			'2026-11-13'
		]);
	});

	it('shows Sunday to Saturday in the week view, marking only today', () => {
		const cols = viewColumns('week', thursday, new Map(), today);
		expect(keys(cols)).toEqual([
			'2026-11-08',
			'2026-11-09',
			'2026-11-10',
			'2026-11-11',
			'2026-11-12',
			'2026-11-13',
			'2026-11-14'
		]);
		expect(cols.filter((c) => c.today).map((c) => c.key)).toEqual(['2026-11-12']);
	});

	it('has no columns in the month view', () => {
		expect(viewColumns('month', thursday, new Map(), today)).toEqual([]);
	});

	it('keeps seven distinct days in the week the clocks go back', () => {
		const cols = viewColumns('week', parseDateOnly('2026-10-27'), new Map(), today);
		expect(keys(cols)).toEqual([
			'2026-10-25',
			'2026-10-26',
			'2026-10-27',
			'2026-10-28',
			'2026-10-29',
			'2026-10-30',
			'2026-10-31'
		]);
	});
});

describe('moving by a period', () => {
	const date = parseDateOnly('2026-03-27');

	it('moves the day view by days and the 3-day view by three days', () => {
		expect(formatDateKey(shiftPeriod('day', date, 1))).toBe('2026-03-28');
		expect(formatDateKey(shiftPeriod('day', date, -1))).toBe('2026-03-26');
		expect(formatDateKey(shiftPeriod('3day', date, 1))).toBe('2026-03-30');
	});

	it('moves the week views by a week, across the start of daylight saving', () => {
		expect(formatDateKey(shiftPeriod('week', date, 1))).toBe('2026-04-03');
		expect(formatDateKey(shiftPeriod('workweek', date, -1))).toBe('2026-03-20');
	});

	it('moves the month view by calendar months', () => {
		expect(formatDateKey(shiftPeriod('month', parseDateOnly('2026-11-14'), 1))).toBe('2026-12-14');
		expect(formatDateKey(shiftPeriod('month', parseDateOnly('2026-01-15'), -1))).toBe('2025-12-15');
	});
});

describe('period title', () => {
	const date = parseDateOnly('2026-11-12');

	it('names the month and year in the month view', () => {
		const title = periodTitle('month', date, false);
		expect(title).toContain('2026');
		expect(title).toBe(date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }));
	});

	it('gives a range with the year at its end in the multi-day views', () => {
		for (const mode of ['3day', 'workweek', 'week'] as const) {
			const title = periodTitle(mode, date, false);
			expect(title).toContain(' – ');
			expect(title.split(' – ')[1]).toContain('2026');
		}
	});

	it('shortens the day view on a phone', () => {
		expect(periodTitle('day', date, false)).toContain('2026');
		expect(periodTitle('day', date, true)).not.toContain('2026');
		expect(periodTitle('day', date, true).length).toBeLessThan(
			periodTitle('day', date, false).length
		);
	});
});

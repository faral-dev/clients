import { afterAll, describe, expect, it } from 'vitest';
import {
	combineDateTimeToISO,
	newEventStart,
	eventEnd,
	shiftedEndTime,
	durationHeightPx,
	durationLabel,
	durationToMinutes,
	formatEventTime,
	formatHourLabel,
	formatTimeOfDay,
	minutesToTimeStr,
	normalizeEndTime,
	snapTo15,
	startOffsetPx,
	timeStrToMinutes
} from './calendar-time';

// A fixed zone with daylight saving, set before any date below is made.
const originalTZ = process.env.TZ;
process.env.TZ = 'Europe/Amsterdam';
afterAll(() => {
	if (originalTZ === undefined) delete process.env.TZ;
	else process.env.TZ = originalTZ;
});

describe('durations', () => {
	it('reads hours and minutes from an ISO 8601 duration', () => {
		expect(durationToMinutes('PT1H30M')).toBe(90);
		expect(durationToMinutes('PT45M')).toBe(45);
		expect(durationToMinutes('PT2H')).toBe(120);
		expect(durationToMinutes('pt15m')).toBe(15);
	});

	it('counts a missing, zero or unreadable duration as one hour', () => {
		expect(durationToMinutes(undefined)).toBe(60);
		expect(durationToMinutes('')).toBe(60);
		expect(durationToMinutes('PT0M')).toBe(60);
		expect(durationToMinutes('P1D')).toBe(60);
		expect(durationToMinutes('90 minutes')).toBe(60);
	});

	it('labels the length between two times in hours and minutes', () => {
		expect(durationLabel('09:00', '10:30')).toBe('1h 30m');
		expect(durationLabel('09:00', '11:00')).toBe('2h');
		expect(durationLabel('09:00', '09:45')).toBe('45m');
	});

	it('labels overnight ranges and defaults equal times to an hour', () => {
		expect(durationLabel('10:00', '10:00')).toBe('1h');
		expect(durationLabel('10:00', '09:00')).toBe('23h');
	});
});

describe('times of day', () => {
	it('writes a time of day with two-digit hours and minutes', () => {
		expect(formatTimeOfDay(new Date(2026, 0, 1, 7, 5))).toBe('07:05');
		expect(formatTimeOfDay(new Date(2026, 0, 1, 23, 59))).toBe('23:59');
	});

	it('round-trips minutes since midnight through "HH:MM"', () => {
		for (const minutes of [0, 15, 61, 754, 1439]) {
			expect(timeStrToMinutes(minutesToTimeStr(minutes))).toBe(minutes);
		}
	});

	it('clamps minutes outside the day to its first and last minute', () => {
		expect(minutesToTimeStr(-30)).toBe('00:00');
		expect(minutesToTimeStr(24 * 60)).toBe('23:59');
		expect(minutesToTimeStr(5000)).toBe('23:59');
	});

	it('counts a missing part of a time as zero', () => {
		expect(timeStrToMinutes('')).toBe(0);
		expect(timeStrToMinutes('09')).toBe(540);
	});

	it('snaps to the nearest quarter hour', () => {
		expect(snapTo15(7)).toBe(0);
		expect(snapTo15(8)).toBe(15);
		expect(snapTo15(52)).toBe(45);
		expect(snapTo15(53)).toBe(60);
	});

	it('uses the explicitly selected locale for hour labels', () => {
		expect(formatHourLabel(13, 'nl-NL')).toBe(
			new Intl.DateTimeFormat('nl-NL', { hour: 'numeric' }).format(new Date(2000, 0, 1, 13))
		);
	});
	it('names hours on a 12-hour clock', () => {
		expect([0, 1, 11, 12, 13, 23].map((hour) => formatHourLabel(hour, 'en'))).toEqual([
			'12 AM',
			'1 AM',
			'11 AM',
			'12 PM',
			'1 PM',
			'11 PM'
		]);
	});

	it('gives no event time for a missing or invalid start', () => {
		expect(formatEventTime(undefined)).toBe('');
		expect(formatEventTime('not a date')).toBe('');
		expect(formatEventTime('2026-11-14T09:30:00')).not.toBe('');
	});
});

describe('saved date-times', () => {
	it('writes a local date-time with no offset, as JSCalendar wants', () => {
		expect(combineDateTimeToISO('2026-11-14', '09:30')).toBe('2026-11-14T09:30:00');
	});

	it('keeps an end time after the start', () => {
		expect(normalizeEndTime('2026-11-14', '09:00', '09:15')).toBe('09:15');
	});

	it('moves an end at or before the start to one hour after it', () => {
		expect(normalizeEndTime('2026-11-14', '09:00', '09:00')).toBe('10:00');
		expect(normalizeEndTime('2026-11-14', '14:30', '08:00')).toBe('15:30');
	});

	it('adds a real hour on the night the clocks go forward', () => {
		// 29 March 2026: 02:00 becomes 03:00 in Amsterdam, so an hour after 01:30 is 03:30.
		expect(normalizeEndTime('2026-03-29', '01:30', '01:00')).toBe('03:30');
	});
});

describe('timeline position', () => {
	it('places an event by its start time at the given hour height', () => {
		expect(startOffsetPx('2026-11-14T09:30:00', 60)).toBe(570);
		expect(startOffsetPx('2026-11-14T09:30:00', 48)).toBe(456);
	});

	it('places an event without a valid start at the top', () => {
		expect(startOffsetPx(undefined, 60)).toBe(0);
		expect(startOffsetPx('later', 60)).toBe(0);
	});

	it('sizes an event by its duration, never below the minimum', () => {
		expect(durationHeightPx('PT2H', 60, 20)).toBe(120);
		expect(durationHeightPx('PT10M', 60, 20)).toBe(20);
		expect(durationHeightPx(undefined, 48, 15)).toBe(48);
	});
});

describe('new event defaults and start changes', () => {
	it('rounds today strictly forward, ignoring the selected day time', () => {
		expect(newEventStart('2026-11-15', new Date(2026, 10, 15, 14, 12))).toEqual(
			new Date(2026, 10, 15, 14, 30)
		);
		expect(newEventStart('2026-11-15', new Date(2026, 10, 15, 14, 30))).toEqual(
			new Date(2026, 10, 15, 15)
		);
		expect(newEventStart('2026-11-15', new Date(2026, 10, 15, 14, 59, 59))).toEqual(
			new Date(2026, 10, 15, 15)
		);
	});
	it('rolls late today into tomorrow including the year boundary', () => {
		expect(newEventStart('2026-12-31', new Date(2026, 11, 31, 23, 45))).toEqual(
			new Date(2027, 0, 1)
		);
	});
	it('keeps another selected date at 09:00 and explicit slots unchanged', () => {
		for (const date of ['2026-11-14', '2026-11-16'])
			expect(formatTimeOfDay(newEventStart(date, new Date(2026, 10, 15, 14)))).toBe('09:00');
		expect(newEventStart('2026-11-15', new Date(2026, 10, 15, 14), '08:15')).toEqual(
			new Date(2026, 10, 15, 8, 15)
		);
	});
	it('preserves custom durations when shifting the start across midnight', () => {
		expect(shiftedEndTime('2026-11-15', '14:00', '15:30', '23:30')).toBe('01:00');
		expect(eventEnd('2026-11-15', '23:30', '01:00')).toEqual(new Date(2026, 10, 16, 1));
		expect(shiftedEndTime('2026-11-15', '23:30', '01:00', '10:00')).toBe('11:30');
		expect(eventEnd('2026-11-15', '10:00', '10:00')).toEqual(new Date(2026, 10, 15, 11));
	});
});

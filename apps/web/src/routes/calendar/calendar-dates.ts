import { getLocale, type Locale } from '@faral/i18n';
/**
 * Calendar days for the calendar page: date keys, the month grid, the day columns of the
 * timeline views and the title of the visible period.
 *
 * A date key is a local calendar day as "YYYY-MM-DD". Every computation here uses local time,
 * and steps between days with the Date constructor (day + n), so a daylight-saving change
 * never moves a day.
 */
import type { CalendarEvent } from '$lib/api/types.js';

export type CalendarView = 'day' | '3day' | 'workweek' | 'week' | 'month';

export type DayCell = {
	key: string;
	date: Date;
	label: number;
	inMonth: boolean;
	today: boolean;
	events: CalendarEvent[];
};

export type DayColumn = {
	key: string;
	date: Date;
	today: boolean;
	events: CalendarEvent[];
};

/** A date key as a Date at local noon, or now when the key is not a date. */
export function parseDateOnly(dateISO: string): Date {
	const d = new Date(`${dateISO}T12:00:00`);
	if (Number.isNaN(d.getTime())) return new Date();
	return d;
}

/** The local calendar day of a Date as "YYYY-MM-DD". */
export function formatDateKey(d: Date): string {
	const year = d.getFullYear();
	const month = String(d.getMonth() + 1).padStart(2, '0');
	const day = String(d.getDate()).padStart(2, '0');
	return `${year}-${month}-${day}`;
}

/** Midnight UTC of a date key, as an ISO string: the bound the server queries by. */
export function dateKeyToUTCISO(dateKey: string): string {
	const [y, m, d] = dateKey.split('-').map(Number);
	return new Date(Date.UTC(y, m - 1, d)).toISOString();
}

export function startOfMonth(date: Date): Date {
	return new Date(date.getFullYear(), date.getMonth(), 1);
}

/** The Sunday on or before the date, at local midnight. */
export function startOfWeek(date: Date): Date {
	const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
	d.setDate(d.getDate() - d.getDay());
	return d;
}

/** The first day the month grid shows: the Sunday on or before the 1st of the month. */
export function startOfGrid(date: Date): Date {
	const first = startOfMonth(date);
	const offset = first.getDay();
	return new Date(first.getFullYear(), first.getMonth(), first.getDate() - offset);
}

function addDays(date: Date, days: number): Date {
	return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** The local day an event starts on, or '' when it has no valid start. */
export function eventDateKey(start?: string): string {
	if (!start) return '';
	const d = new Date(start);
	if (Number.isNaN(d.getTime())) return '';
	return formatDateKey(d);
}

/** Orders two start times; a missing start sorts as the epoch. */
export function compareEventStart(a?: string, b?: string): number {
	const da = a ? new Date(a).getTime() : 0;
	const db = b ? new Date(b).getTime() : 0;
	return da - db;
}

/** Events by the local day they start on, each day's list in start order. */
export function groupEventsByDate(events: CalendarEvent[]): Map<string, CalendarEvent[]> {
	const map = new Map<string, CalendarEvent[]>();
	for (const event of events) {
		const key = eventDateKey(event.start);
		if (!key) continue;
		const list = map.get(key) ?? [];
		list.push(event);
		map.set(key, list);
	}
	for (const list of map.values()) {
		list.sort((a, b) => compareEventStart(a.start, b.start));
	}
	return map;
}

/** The 42 cells (six weeks) of the month view that contains `viewDate`. */
export function monthGrid(
	viewDate: Date,
	byDate: Map<string, CalendarEvent[]>,
	now = new Date()
): DayCell[] {
	const first = startOfGrid(viewDate);
	const month = viewDate.getMonth();
	const todayKey = formatDateKey(now);
	const cells: DayCell[] = [];
	for (let i = 0; i < 42; i++) {
		const d = addDays(first, i);
		const key = formatDateKey(d);
		cells.push({
			key,
			date: d,
			label: d.getDate(),
			inMonth: d.getMonth() === month,
			today: key === todayKey,
			events: byDate.get(key) ?? []
		});
	}
	return cells;
}

function columnsFrom(
	start: Date,
	count: number,
	byDate: Map<string, CalendarEvent[]>,
	now: Date
): DayColumn[] {
	const todayKey = formatDateKey(now);
	const cols: DayColumn[] = [];
	for (let i = 0; i < count; i++) {
		const d = addDays(start, i);
		const key = formatDateKey(d);
		cols.push({ key, date: d, today: key === todayKey, events: byDate.get(key) ?? [] });
	}
	return cols;
}

/**
 * The day columns of a timeline view: the day itself, three days from it, Monday to Friday of
 * its week, or Sunday to Saturday of its week. The month view has no columns.
 */
export function viewColumns(
	mode: CalendarView,
	viewDate: Date,
	byDate: Map<string, CalendarEvent[]>,
	now = new Date()
): DayColumn[] {
	switch (mode) {
		case 'day': {
			const key = formatDateKey(viewDate);
			return [
				{ key, date: viewDate, today: key === formatDateKey(now), events: byDate.get(key) ?? [] }
			];
		}
		case '3day':
			return columnsFrom(viewDate, 3, byDate, now);
		case 'workweek':
			return columnsFrom(addDays(startOfWeek(viewDate), 1), 5, byDate, now);
		case 'week':
			return columnsFrom(startOfWeek(viewDate), 7, byDate, now);
		default:
			return [];
	}
}

/** The date one period before or after `date`: a day, three days, a week or a month. */
export function shiftPeriod(mode: CalendarView, date: Date, delta: number): Date {
	if (mode === 'day') return addDays(date, delta);
	if (mode === '3day') return addDays(date, delta * 3);
	if (mode === 'workweek' || mode === 'week') return addDays(date, delta * 7);
	return new Date(date.getFullYear(), date.getMonth() + delta, date.getDate());
}

/** The heading of the visible period. `compact` shortens the day view's heading for phones. */
export function periodTitle(
	mode: CalendarView,
	viewDate: Date,
	compact: boolean,
	language: Locale = getLocale()
): string {
	const short: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
	const shortWithYear: Intl.DateTimeFormatOptions = {
		month: 'short',
		day: 'numeric',
		year: 'numeric'
	};
	const range = (from: Date, to: Date) =>
		`${from.toLocaleDateString(language, short)} – ${to.toLocaleDateString(language, shortWithYear)}`;

	if (mode === 'day') {
		if (compact) {
			return viewDate.toLocaleDateString(language, {
				weekday: 'short',
				month: 'short',
				day: 'numeric'
			});
		}
		return viewDate.toLocaleDateString(language, {
			weekday: 'long',
			month: 'long',
			day: 'numeric',
			year: 'numeric'
		});
	}
	if (mode === '3day') {
		return range(viewDate, addDays(viewDate, 2));
	}
	if (mode === 'workweek') {
		const mon = addDays(startOfWeek(viewDate), 1);
		return range(mon, addDays(mon, 4));
	}
	if (mode === 'week') {
		const start = startOfWeek(viewDate);
		return range(start, addDays(start, 6));
	}
	return viewDate.toLocaleDateString(language, { month: 'long', year: 'numeric' });
}

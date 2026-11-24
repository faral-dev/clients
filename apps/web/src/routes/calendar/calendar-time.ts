import { getLocale, type Locale } from '@faral/i18n';
/**
 * Times of day and durations for the calendar page: "HH:MM" form values, ISO 8601 durations,
 * and where an event sits on a timeline whose hours are `hourHeight` pixels tall.
 */

/** A time of day of a Date as "HH:MM", local time. */
export function formatTimeOfDay(d: Date): string {
	return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Minutes in an ISO 8601 duration of hours and minutes (PT1H30M). Anything else, and a zero
 * duration, counts as one hour.
 */
export function durationToMinutes(duration?: string): number {
	if (!duration) return 60;
	const m = duration.match(/^PT(?:(\d+)H)?(?:(\d+)M)?$/i);
	if (!m) return 60;
	const hours = Number(m[1] || 0);
	const minutes = Number(m[2] || 0);
	const total = hours * 60 + minutes;
	return total > 0 ? total : 60;
}

/** Minutes since midnight as "HH:MM", clamped to the day. */
export function minutesToTimeStr(minutes: number): string {
	const h = Math.max(0, Math.min(23, Math.floor(minutes / 60)));
	const m = Math.max(0, Math.min(59, minutes - h * 60));
	return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

/** "HH:MM" as minutes since midnight; a missing part counts as zero. */
export function timeStrToMinutes(time: string): number {
	const [h, m] = time.split(':').map(Number);
	return (h || 0) * 60 + (m || 0);
}

export function snapTo15(minutes: number): number {
	return Math.round(minutes / 15) * 15;
}

/** A local date and time as JSCalendar wants it: no offset, the zone travels separately (RFC 8984 §5.1). */
export function combineDateTimeToISO(date: string, time: string): string {
	return `${date}T${time}:00`;
}

/** The end time, or one hour after the start when the end is not after it. */
export function normalizeEndTime(date: string, startTime: string, endTime: string): string {
	const start = new Date(`${date}T${startTime}:00`);
	const end = new Date(`${date}T${endTime}:00`);
	if (end.getTime() <= start.getTime()) {
		return formatTimeOfDay(new Date(start.getTime() + 3_600_000));
	}
	return endTime;
}

/** The length between two "HH:MM" times as "1h 30m", "2h" or "45m"; an earlier end is on the next day; equal times count as an hour. */
export function durationLabel(startTime: string, endTime: string): string {
	const [sh, sm] = startTime.split(':').map(Number);
	const [eh, em] = endTime.split(':').map(Number);
	let mins = eh * 60 + em - (sh * 60 + sm);
	if (mins < 0) mins += 24 * 60;
	if (mins === 0) mins = 60;
	if (mins >= 60) {
		const h = Math.floor(mins / 60);
		const m = mins % 60;
		return m > 0 ? `${h}h ${m}m` : `${h}h`;
	}
	return `${mins}m`;
}

/** The start time of an event as the user's locale writes it, or '' when it has none. */
export function formatEventTime(start?: string, language: Locale = getLocale()): string {
	if (!start) return '';
	const d = new Date(start);
	if (Number.isNaN(d.getTime())) return '';
	return d.toLocaleTimeString(language, { hour: '2-digit', minute: '2-digit' });
}

/** An hour of the day on a 12-hour clock: "12 AM", "9 AM", "12 PM", "3 PM". */
export function formatHourLabel(hour: number, language: Locale = getLocale()): string {
	return new Intl.DateTimeFormat(language, { hour: 'numeric' }).format(new Date(2000, 0, 1, hour));
}

/** How far down the timeline an event starts, in pixels; 0 without a valid start. */
export function startOffsetPx(start: string | undefined, hourHeight: number): number {
	if (!start) return 0;
	const d = new Date(start);
	if (Number.isNaN(d.getTime())) return 0;
	return (d.getHours() * 60 + d.getMinutes()) * (hourHeight / 60);
}

/** How tall an event is on the timeline, in pixels, never less than `minPx`. */
export function durationHeightPx(
	duration: string | undefined,
	hourHeight: number,
	minPx: number
): number {
	return Math.max(durationToMinutes(duration) * (hourHeight / 60), minPx);
}

/** Today's next half-hour, another selected day's 09:00, or the explicit grid slot. */
export function newEventStart(date: string, now = new Date(), slot?: string): Date {
	if (slot !== undefined) return new Date(`${date}T${slot}:00`);
	const selected = new Date(`${date}T09:00:00`);
	if (
		selected.getFullYear() === now.getFullYear() &&
		selected.getMonth() === now.getMonth() &&
		selected.getDate() === now.getDate()
	) {
		return new Date(
			now.getFullYear(),
			now.getMonth(),
			now.getDate(),
			now.getHours(),
			(Math.floor(now.getMinutes() / 30) + 1) * 30
		);
	}
	return selected;
}

/** A clock time earlier than the start is on the following day. Equal times default to one hour. */
export function eventEnd(date: string, startTime: string, endTime: string): Date {
	const start = new Date(`${date}T${startTime}:00`);
	const end = new Date(`${date}T${endTime}:00`);
	if (end.getTime() === start.getTime()) return new Date(start.getTime() + 3_600_000);
	if (end < start) end.setDate(end.getDate() + 1);
	return end;
}

/** Shift the start without silently changing a user-selected duration. */
export function shiftedEndTime(
	date: string,
	oldStart: string,
	oldEnd: string,
	newStart: string
): string {
	const duration =
		eventEnd(date, oldStart, oldEnd).getTime() - new Date(`${date}T${oldStart}:00`).getTime();
	return formatTimeOfDay(new Date(new Date(`${date}T${newStart}:00`).getTime() + duration));
}

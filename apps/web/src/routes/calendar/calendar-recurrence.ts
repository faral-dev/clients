import { translate as faralTranslate } from '@faral/i18n';
/**
 * Recurrence for the calendar event form: the presets the form offers, how a JSCalendar
 * recurrence rule maps to them and back, and the label the preset menu shows.
 */
import type { RecurrenceRule } from '$lib/api/types.js';
import { parseDateOnly } from './calendar-dates.js';

export type RecurrencePreset =
	'none' | 'daily' | 'weekdays' | 'weekly' | 'monthly' | 'yearly' | 'custom';
export type RecurrenceFrequency = RecurrenceRule['frequency'];
export type RecurrenceEnd = 'never' | 'count' | 'until';

/** JSCalendar day codes, indexed like Date.getDay(). */
export const DAY_CODES = ['su', 'mo', 'tu', 'we', 'th', 'fr', 'sa'];
const WEEKDAY_CODES = ['mo', 'tu', 'we', 'th', 'fr'];
export const DAY_NAMES_FULL = [
	'Sunday',
	'Monday',
	'Tuesday',
	'Wednesday',
	'Thursday',
	'Friday',
	'Saturday'
];
export const MONTH_NAMES = [
	'Jan',
	'Feb',
	'Mar',
	'Apr',
	'May',
	'Jun',
	'Jul',
	'Aug',
	'Sep',
	'Oct',
	'Nov',
	'Dec'
];

/** The recurrence fields of the event form. */
export interface RecurrenceForm {
	preset: RecurrencePreset;
	interval: number;
	frequency: RecurrenceFrequency;
	byDay: string[];
	endType: RecurrenceEnd;
	count: number;
	until: string;
}

/**
 * The form fields for an event's first recurrence rule. A rule that no preset describes
 * exactly is 'custom'; no rule is 'none'.
 */
export function recurrenceFormFromRule(rule: RecurrenceRule | undefined): RecurrenceForm {
	const form: RecurrenceForm = {
		preset: 'none',
		interval: 1,
		frequency: 'weekly',
		byDay: [],
		endType: 'never',
		count: 10,
		until: ''
	};
	if (!rule) return form;

	const freq = rule.frequency;
	const interval = rule.interval ?? 1;
	const days = (rule.byDay ?? []).map((d) => d.day.toLowerCase());

	if (freq === 'daily' && interval === 1 && !days.length) {
		form.preset = 'daily';
	} else if (
		freq === 'weekly' &&
		interval === 1 &&
		days.length === 5 &&
		WEEKDAY_CODES.every((d) => days.includes(d))
	) {
		form.preset = 'weekdays';
	} else if (freq === 'weekly' && interval === 1 && days.length <= 1) {
		form.preset = 'weekly';
	} else if (freq === 'monthly' && interval === 1) {
		form.preset = 'monthly';
	} else if (freq === 'yearly' && interval === 1) {
		form.preset = 'yearly';
	} else {
		form.preset = 'custom';
	}

	form.frequency = freq;
	form.interval = interval;
	form.byDay = days;
	if (rule.count) {
		form.endType = 'count';
		form.count = rule.count;
	} else if (rule.until) {
		form.endType = 'until';
		form.until = rule.until;
	}
	return form;
}

/**
 * The recurrence rules to save for the form, or undefined when the event does not repeat.
 * 'weekly' repeats on the weekday of `dateKey`, the event's date. Only 'custom' carries an
 * interval, chosen days and an end.
 */
export function recurrenceRulesFromForm(
	form: RecurrenceForm,
	dateKey: string
): RecurrenceRule[] | undefined {
	let rule: RecurrenceRule;
	switch (form.preset) {
		case 'daily':
			rule = { frequency: 'daily' };
			break;
		case 'weekdays':
			rule = { frequency: 'weekly', byDay: WEEKDAY_CODES.map((d) => ({ day: d })) };
			break;
		case 'weekly':
			rule = { frequency: 'weekly', byDay: [{ day: DAY_CODES[parseDateOnly(dateKey).getDay()] }] };
			break;
		case 'monthly':
			rule = { frequency: 'monthly' };
			break;
		case 'yearly':
			rule = { frequency: 'yearly' };
			break;
		case 'custom': {
			rule = { frequency: form.frequency };
			if (form.interval > 1) rule.interval = form.interval;
			if (form.frequency === 'weekly' && form.byDay.length > 0) {
				rule.byDay = form.byDay.map((d) => ({ day: d }));
			}
			if (form.endType === 'count') rule.count = form.count;
			else if (form.endType === 'until' && form.until) rule.until = form.until;
			break;
		}
		default:
			return undefined;
	}
	return [rule];
}

/** The preset as the menu names it for an event on `dateKey`, e.g. "Weekly on Tuesday". */
export function describeRecurrence(preset: RecurrencePreset, dateKey: string): string {
	const d = parseDateOnly(dateKey);
	const dayNum = d.getDate();
	switch (preset) {
		case 'none':
			return faralTranslate('helper.767d362c07feacd0');
		case 'daily':
			return faralTranslate('helper.03c28ca7485c6c14');
		case 'weekdays':
			return faralTranslate('helper.2364995829390a12');
		case 'weekly':
			return `Weekly on ${DAY_NAMES_FULL[d.getDay()]}`;
		case 'monthly':
			return `Monthly on day ${dayNum}`;
		case 'yearly':
			return `Yearly on ${MONTH_NAMES[d.getMonth()]} ${dayNum}`;
		case 'custom':
			return faralTranslate('helper.e8aa066977d6df6f');
		default:
			return faralTranslate('helper.9edd4caf6e4b54f0');
	}
}

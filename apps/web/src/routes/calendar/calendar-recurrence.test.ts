import { describe, expect, it } from 'vitest';
import type { RecurrenceRule } from '$lib/api/types.js';
import {
	describeRecurrence,
	recurrenceFormFromRule,
	recurrenceRulesFromForm,
	type RecurrenceForm,
	type RecurrencePreset
} from './calendar-recurrence';

// 12 November 2026 is a Thursday.
const THURSDAY = '2026-11-12';

function form(overrides: Partial<RecurrenceForm>): RecurrenceForm {
	return {
		preset: 'none',
		interval: 1,
		frequency: 'weekly',
		byDay: [],
		endType: 'never',
		count: 10,
		until: '',
		...overrides
	};
}

describe('reading a rule into the form', () => {
	it('gives the defaults when the event does not repeat', () => {
		expect(recurrenceFormFromRule(undefined)).toEqual(form({}));
	});

	it.each<[RecurrenceRule, RecurrencePreset]>([
		[{ frequency: 'daily' }, 'daily'],
		[
			{ frequency: 'weekly', byDay: ['mo', 'tu', 'we', 'th', 'fr'].map((day) => ({ day })) },
			'weekdays'
		],
		[{ frequency: 'weekly', byDay: [{ day: 'th' }] }, 'weekly'],
		[{ frequency: 'weekly' }, 'weekly'],
		[{ frequency: 'monthly' }, 'monthly'],
		[{ frequency: 'yearly', interval: 1 }, 'yearly']
	])('recognises %j as the %s preset', (rule, preset) => {
		expect(recurrenceFormFromRule(rule).preset).toBe(preset);
	});

	it('treats day codes case-insensitively', () => {
		const rule: RecurrenceRule = {
			frequency: 'weekly',
			byDay: ['MO', 'TU', 'WE', 'TH', 'FR'].map((day) => ({ day }))
		};
		expect(recurrenceFormFromRule(rule)).toMatchObject({
			preset: 'weekdays',
			byDay: ['mo', 'tu', 'we', 'th', 'fr']
		});
	});

	it('calls any rule no preset describes exactly custom', () => {
		expect(recurrenceFormFromRule({ frequency: 'daily', interval: 2 }).preset).toBe('custom');
		expect(recurrenceFormFromRule({ frequency: 'daily', byDay: [{ day: 'mo' }] }).preset).toBe(
			'custom'
		);
		expect(
			recurrenceFormFromRule({ frequency: 'weekly', byDay: [{ day: 'mo' }, { day: 'we' }] }).preset
		).toBe('custom');
	});

	it('reads the end as a count or an until date', () => {
		expect(recurrenceFormFromRule({ frequency: 'daily', count: 5 })).toMatchObject({
			endType: 'count',
			count: 5,
			until: ''
		});
		expect(recurrenceFormFromRule({ frequency: 'daily', until: '2027-01-01' })).toMatchObject({
			endType: 'until',
			count: 10,
			until: '2027-01-01'
		});
		expect(
			recurrenceFormFromRule({ frequency: 'daily', count: 3, until: '2027-01-01' })
		).toMatchObject({ endType: 'count', count: 3 });
	});
});

describe('writing the form as rules', () => {
	it('saves no rule when the event does not repeat', () => {
		expect(recurrenceRulesFromForm(form({ preset: 'none' }), THURSDAY)).toBeUndefined();
	});

	it('repeats weekly on the weekday of the event date', () => {
		expect(recurrenceRulesFromForm(form({ preset: 'weekly' }), THURSDAY)).toEqual([
			{ frequency: 'weekly', byDay: [{ day: 'th' }] }
		]);
		expect(recurrenceRulesFromForm(form({ preset: 'weekly' }), '2026-11-15')).toEqual([
			{ frequency: 'weekly', byDay: [{ day: 'su' }] }
		]);
	});

	it('repeats Monday to Friday for weekdays', () => {
		expect(recurrenceRulesFromForm(form({ preset: 'weekdays' }), THURSDAY)).toEqual([
			{
				frequency: 'weekly',
				byDay: [{ day: 'mo' }, { day: 'tu' }, { day: 'we' }, { day: 'th' }, { day: 'fr' }]
			}
		]);
	});

	it('ignores the custom fields for a simple preset', () => {
		const custom = { interval: 3, byDay: ['mo'], endType: 'count' as const, count: 4 };
		expect(recurrenceRulesFromForm(form({ preset: 'monthly', ...custom }), THURSDAY)).toEqual([
			{ frequency: 'monthly' }
		]);
		expect(recurrenceRulesFromForm(form({ preset: 'daily', ...custom }), THURSDAY)).toEqual([
			{ frequency: 'daily' }
		]);
		expect(recurrenceRulesFromForm(form({ preset: 'yearly', ...custom }), THURSDAY)).toEqual([
			{ frequency: 'yearly' }
		]);
	});

	it('writes a custom rule with its interval, days and end', () => {
		expect(
			recurrenceRulesFromForm(
				form({
					preset: 'custom',
					frequency: 'weekly',
					interval: 2,
					byDay: ['mo', 'we'],
					endType: 'count',
					count: 6
				}),
				THURSDAY
			)
		).toEqual([
			{ frequency: 'weekly', interval: 2, byDay: [{ day: 'mo' }, { day: 'we' }], count: 6 }
		]);
	});

	it('leaves out an interval of one, days on a non-weekly rule, and an empty until', () => {
		expect(
			recurrenceRulesFromForm(
				form({
					preset: 'custom',
					frequency: 'monthly',
					interval: 1,
					byDay: ['mo'],
					endType: 'until',
					until: ''
				}),
				THURSDAY
			)
		).toEqual([{ frequency: 'monthly' }]);
	});

	it('round-trips a custom rule through the form', () => {
		const rule: RecurrenceRule = {
			frequency: 'weekly',
			interval: 3,
			byDay: [{ day: 'tu' }, { day: 'fr' }],
			until: '2027-06-30'
		};
		expect(recurrenceRulesFromForm(recurrenceFormFromRule(rule), THURSDAY)).toEqual([rule]);
	});
});

describe('preset labels', () => {
	it('names the weekday, day of month and month of the event date', () => {
		expect(describeRecurrence('weekly', THURSDAY)).toBe('Weekly on Thursday');
		expect(describeRecurrence('monthly', THURSDAY)).toBe('Monthly on day 12');
		expect(describeRecurrence('yearly', THURSDAY)).toBe('Yearly on Nov 12');
	});

	it('names the presets that do not depend on the date', () => {
		expect(describeRecurrence('none', THURSDAY)).toBe('Does not repeat');
		expect(describeRecurrence('daily', THURSDAY)).toBe('Daily');
		expect(describeRecurrence('weekdays', THURSDAY)).toBe('Every weekday (Mon–Fri)');
		expect(describeRecurrence('custom', THURSDAY)).toBe('Custom…');
	});
});

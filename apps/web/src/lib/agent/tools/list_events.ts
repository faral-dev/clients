import type { AgentContext, EventSummary, Tool } from '../types.js';

/** Hard cap on events returned to the model. A wide range like a whole
 *  month easily blows past this; the tool returns whatever the cap
 *  allows plus a hint telling the model to narrow the window. */
export const LIST_EVENTS_MAX_RESULTS = 30;

export interface ListEventsArgs {
	from: string;
	to: string;
	calendar_id?: string;
}

export interface ListEventsResult {
	status: 'ok' | 'unavailable';
	events: EventSummary[];
	/** True when the underlying store returned more than the cap allows
	 *  — the model should ask the user to narrow the range. */
	truncated: boolean;
	hint?: string;
}

/**
 * Lists events from the user's calendar in a given date window.
 * Defaults to the currently selected calendar when calendar_id is
 * omitted. Returns up to 30 events; broader windows get truncated and
 * flagged so Amal asks the user to narrow.
 */
export const listEventsTool: Tool<ListEventsArgs, ListEventsResult> = {
	def: {
		name: 'list_events',
		description:
			"Lists events from the user's calendar in a date range. Returns up to 30 events with title, start, end, location, and attendees. " +
			'Use this when the user asks about their schedule ("what do I have tomorrow?", "am I free Tuesday morning?"), and inside other tools when you need to inspect a window before proposing or modifying an event. ' +
			"`from` and `to` are ISO 8601 timestamps. Defaults to the user's selected calendar when calendar_id is omitted. " +
			'If the result comes back truncated, ask the user to narrow the range instead of guessing.',
		parameters: {
			type: 'object',
			properties: {
				from: {
					type: 'string',
					description: 'Inclusive start of the range, ISO 8601 (e.g. 2026-05-22T00:00:00Z).'
				},
				to: { type: 'string', description: 'Exclusive end of the range, ISO 8601.' },
				calendar_id: {
					type: 'string',
					description: 'Calendar to query. Optional; defaults to selected.'
				}
			},
			required: ['from', 'to']
		}
	},
	async execute(args: ListEventsArgs, ctx: AgentContext): Promise<ListEventsResult> {
		const from = normalizeISO(args.from, 'from');
		const to = normalizeISO(args.to, 'to');
		if (Date.parse(to) <= Date.parse(from)) {
			throw new TypeError('list_events: `to` must be after `from`');
		}

		if (!ctx.listEvents) {
			return {
				status: 'unavailable',
				events: [],
				truncated: false,
				hint: 'Calendar tooling is not available in this session.'
			};
		}

		const all = await ctx.listEvents(from, to, args.calendar_id);
		const truncated = all.length > LIST_EVENTS_MAX_RESULTS;
		const events = truncated ? all.slice(0, LIST_EVENTS_MAX_RESULTS) : all;
		return {
			status: 'ok',
			events,
			truncated,
			hint: truncated
				? `Showing the first ${LIST_EVENTS_MAX_RESULTS} of ${all.length} events. Ask the user to narrow the date range.`
				: undefined
		};
	}
};

export function normalizeISO(raw: unknown, field: string): string {
	if (typeof raw !== 'string') {
		throw new TypeError(`list_events: ${field} must be a string`);
	}
	const trimmed = raw.trim();
	if (!trimmed) throw new TypeError(`list_events: ${field} must not be empty`);
	if (Number.isNaN(Date.parse(trimmed))) {
		throw new TypeError(`list_events: ${field} is not a valid ISO 8601 timestamp`);
	}
	return trimmed;
}

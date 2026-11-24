import type { AgentContext, EventUpdatePatch, Tool } from '../types.js';

export interface ProposeEventUpdateArgs {
	event_id: string;
	title?: string;
	start?: string;
	end?: string;
	location?: string;
	description?: string;
	attendees?: string[];
}

export type ProposeEventUpdateResult =
	| { status: 'updated'; hint?: string }
	| { status: 'declined'; hint: string }
	| { status: 'dismissed'; hint: string }
	| { status: 'unavailable'; hint: string }
	| { status: 'not_found'; hint: string };

/**
 * Proposes a change to an existing calendar event. The user sees a
 * card showing the diff and clicks [Apply] / [Discard]; the tool
 * blocks on awaitEventDecision until they pick.
 *
 * Only pass the fields that are actually changing — omitted fields
 * stay as-is on the event.
 */
export const proposeEventUpdateTool: Tool<ProposeEventUpdateArgs, ProposeEventUpdateResult> = {
	def: {
		name: 'propose_event_update',
		description:
			'Proposes a change to an existing calendar event. The user reviews a card showing the diff and clicks [Apply] / [Discard] before anything is saved. ' +
			'Pass only the fields that are changing — omitted fields stay as-is. ' +
			'Use list_events first to confirm the event_id and current state if the user references the event by description.',
		parameters: {
			type: 'object',
			properties: {
				event_id: {
					type: 'string',
					description: 'The id returned from list_events / propose_event.'
				},
				title: { type: 'string' },
				start: { type: 'string', description: 'ISO 8601 start.' },
				end: { type: 'string', description: 'ISO 8601 end.' },
				location: { type: 'string' },
				description: { type: 'string' },
				attendees: {
					type: 'array',
					items: { type: 'string', format: 'email' },
					description: 'Full new attendee list — overwrites existing attendees.'
				}
			},
			required: ['event_id']
		}
	},
	async execute(
		args: ProposeEventUpdateArgs,
		ctx: AgentContext
	): Promise<ProposeEventUpdateResult> {
		const eventId = normalizeId(args.event_id);
		const patch = normalizePatch(args);
		if (patchIsEmpty(patch)) {
			throw new TypeError('propose_event_update: at least one field to change is required');
		}
		if (patch.start && patch.end && Date.parse(patch.end) <= Date.parse(patch.start)) {
			throw new TypeError('propose_event_update: end must be after start');
		}

		if (!ctx.proposeEventUpdate || !ctx.awaitEventDecision || !ctx.listEvents) {
			return {
				status: 'unavailable',
				hint: 'Calendar tooling is not available in this session.'
			};
		}

		// Look up a display summary by listing a wide window. Cheap enough
		// for a single event; avoids us defining a separate get_event tool
		// just for the card label. If we can't resolve it, treat as not_found.
		const summary = await resolveEventSummary(ctx, eventId);
		if (!summary) {
			return {
				status: 'not_found',
				hint: 'Could not find that event. It may have been deleted or be outside the indexed window. Try list_events to confirm the id.'
			};
		}

		const { id } = ctx.proposeEventUpdate(eventId, summary, patch);
		const verdict = await ctx.awaitEventDecision(id);
		switch (verdict) {
			case 'committed':
				return { status: 'updated' };
			case 'discarded':
				return { status: 'declined', hint: 'The user discarded the update. Ask what to change.' };
			case 'dismissed':
			default:
				return { status: 'dismissed', hint: 'Proposal was dismissed without a decision.' };
		}
	}
};

function normalizeId(raw: unknown): string {
	if (typeof raw !== 'string') {
		throw new TypeError('propose_event_update: event_id must be a string');
	}
	const trimmed = raw.trim();
	if (!trimmed) throw new TypeError('propose_event_update: event_id must not be empty');
	return trimmed;
}

export function normalizePatch(raw: ProposeEventUpdateArgs): EventUpdatePatch {
	const patch: EventUpdatePatch = {};
	if (typeof raw.title === 'string') {
		const t = raw.title.trim();
		if (t) patch.title = t;
	}
	if (typeof raw.start === 'string' && raw.start.trim()) {
		const s = raw.start.trim();
		if (Number.isNaN(Date.parse(s))) {
			throw new TypeError('propose_event_update: start is not a valid ISO 8601 timestamp');
		}
		patch.start = s;
	}
	if (typeof raw.end === 'string' && raw.end.trim()) {
		const e = raw.end.trim();
		if (Number.isNaN(Date.parse(e))) {
			throw new TypeError('propose_event_update: end is not a valid ISO 8601 timestamp');
		}
		patch.end = e;
	}
	if (typeof raw.location === 'string') patch.location = raw.location.trim();
	if (typeof raw.description === 'string') patch.description = raw.description.trim();
	if (Array.isArray(raw.attendees)) {
		patch.attendees = raw.attendees
			.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
			.map((a) => a.trim());
	}
	return patch;
}

export function patchIsEmpty(p: EventUpdatePatch): boolean {
	return Object.keys(p).length === 0;
}

/** Cheap-ish lookup: query a wide window around "now" and pick the
 *  matching id. If the event is more than 1 year out, the model
 *  should have called list_events explicitly first. */
async function resolveEventSummary(
	ctx: AgentContext,
	eventId: string
): Promise<{ title: string; start: string } | null> {
	if (!ctx.listEvents) return null;
	const now = Date.now();
	const past = new Date(now - 90 * 24 * 60 * 60 * 1000).toISOString(); // 90 days back
	const future = new Date(now + 365 * 24 * 60 * 60 * 1000).toISOString(); // 1 year out
	try {
		const events = await ctx.listEvents(past, future);
		const match = events.find((e) => e.id === eventId);
		if (!match) return null;
		return { title: match.title, start: match.start };
	} catch {
		return null;
	}
}

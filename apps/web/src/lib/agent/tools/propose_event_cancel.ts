import type { AgentContext, Tool } from '../types.js';

export interface ProposeEventCancelArgs {
	event_id: string;
}

export type ProposeEventCancelResult =
	| { status: 'cancelled'; hint?: string }
	| { status: 'kept'; hint: string }
	| { status: 'dismissed'; hint: string }
	| { status: 'unavailable'; hint: string }
	| { status: 'not_found'; hint: string };

/**
 * Proposes cancellation of an existing calendar event. The user sees
 * a confirmation card with [Confirm cancel] / [Keep]; the tool waits
 * on awaitEventDecision until they pick.
 */
export const proposeEventCancelTool: Tool<ProposeEventCancelArgs, ProposeEventCancelResult> = {
	def: {
		name: 'propose_event_cancel',
		description:
			'Proposes cancellation of an existing calendar event. The user reviews a card with [Confirm cancel] / [Keep] before anything is deleted. ' +
			'Use list_events first to confirm the event_id and summary if the user references the event by description.',
		parameters: {
			type: 'object',
			properties: {
				event_id: { type: 'string', description: 'The id returned from list_events.' }
			},
			required: ['event_id']
		}
	},
	async execute(
		args: ProposeEventCancelArgs,
		ctx: AgentContext
	): Promise<ProposeEventCancelResult> {
		const eventId = normalizeId(args.event_id);

		if (!ctx.proposeEventCancel || !ctx.awaitEventDecision || !ctx.listEvents) {
			return {
				status: 'unavailable',
				hint: 'Calendar tooling is not available in this session.'
			};
		}

		const summary = await resolveEventSummary(ctx, eventId);
		if (!summary) {
			return {
				status: 'not_found',
				hint: 'Could not find that event. It may have been deleted already, or be outside the indexed window.'
			};
		}

		const { id } = ctx.proposeEventCancel(eventId, summary);
		const verdict = await ctx.awaitEventDecision(id);
		switch (verdict) {
			case 'committed':
				return { status: 'cancelled' };
			case 'discarded':
				return { status: 'kept', hint: 'The user chose to keep the event.' };
			case 'dismissed':
			default:
				return { status: 'dismissed', hint: 'Proposal was dismissed without a decision.' };
		}
	}
};

function normalizeId(raw: unknown): string {
	if (typeof raw !== 'string') {
		throw new TypeError('propose_event_cancel: event_id must be a string');
	}
	const trimmed = raw.trim();
	if (!trimmed) throw new TypeError('propose_event_cancel: event_id must not be empty');
	return trimmed;
}

async function resolveEventSummary(
	ctx: AgentContext,
	eventId: string
): Promise<{ title: string; start: string } | null> {
	if (!ctx.listEvents) return null;
	const now = Date.now();
	const past = new Date(now - 90 * 24 * 60 * 60 * 1000).toISOString();
	const future = new Date(now + 365 * 24 * 60 * 60 * 1000).toISOString();
	try {
		const events = await ctx.listEvents(past, future);
		const match = events.find((e) => e.id === eventId);
		if (!match) return null;
		return { title: match.title, start: match.start };
	} catch {
		return null;
	}
}

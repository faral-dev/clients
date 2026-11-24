import type { AgentContext, EventConflict, EventProposal, EventSummary, Tool } from '../types.js';

export interface ProposeEventArgs {
	title: string;
	start: string;
	end: string;
	location?: string;
	description?: string;
	attendees?: string[];
	calendar_id?: string;
}

export type ProposeEventResult =
	| {
			status: 'created';
			event_id?: string;
			conflicts: EventConflict[];
			hint?: string;
	  }
	| {
			status: 'declined';
			hint: string;
	  }
	| {
			status: 'dismissed';
			hint: string;
	  }
	| {
			status: 'unavailable';
			hint: string;
	  };

/**
 * Proposes a new calendar event for the user to confirm. The card
 * surfaces in chat with [Create] / [Discard] buttons; the tool blocks
 * on awaitEventDecision until the user picks. Before showing the
 * card, the tool quietly calls listEvents on the proposed window
 * (target calendar only) and surfaces overlapping events as a
 * conflict warning so the user can decide before committing.
 *
 * Use start_reply / find_emails to find related context first if the
 * user's request references an email. Don't infer attendees from
 * Amal's own knowledge — only use addresses the user provided.
 */
export const proposeEventTool: Tool<ProposeEventArgs, ProposeEventResult> = {
	def: {
		name: 'propose_event',
		description:
			'Proposes a new calendar event for the user to confirm. The user reviews a card with [Create] / [Discard] buttons before anything lands on the calendar. ' +
			'Before showing the card, the tool checks for conflicts on the target calendar and surfaces them in the response so you can warn the user. ' +
			'Use ISO 8601 timestamps. Only use attendee addresses the user provided — do not invent emails. ' +
			"For attendee availability check check_freebusy first; for the user's own schedule, list_events.",
		parameters: {
			type: 'object',
			properties: {
				title: { type: 'string' },
				start: { type: 'string', description: 'ISO 8601 start instant.' },
				end: { type: 'string', description: 'ISO 8601 end instant. Must be after start.' },
				location: { type: 'string' },
				description: { type: 'string' },
				attendees: {
					type: 'array',
					items: { type: 'string', format: 'email' },
					description: 'Email addresses to invite. Only addresses the user provided.'
				},
				calendar_id: { type: 'string', description: 'Calendar to create on; defaults to selected.' }
			},
			required: ['title', 'start', 'end']
		}
	},
	async execute(args: ProposeEventArgs, ctx: AgentContext): Promise<ProposeEventResult> {
		const proposal = normalizeProposal(args);

		if (!ctx.proposeEventCreate || !ctx.awaitEventDecision) {
			return {
				status: 'unavailable',
				hint: 'Calendar tooling is not available in this session.'
			};
		}

		// Conflict check on the target calendar only. Failures are
		// non-fatal — we still let the user see the proposal.
		let conflicts: EventConflict[] = [];
		if (ctx.listEvents) {
			try {
				const existing = await ctx.listEvents(proposal.start, proposal.end, proposal.calendarId);
				conflicts = findConflicts(existing, proposal.start, proposal.end);
			} catch {
				// Swallow — the card still renders, just without a conflict line.
			}
		}

		const { id } = ctx.proposeEventCreate(proposal, conflicts);
		const verdict = await ctx.awaitEventDecision(id);

		switch (verdict) {
			case 'committed':
				return {
					status: 'created',
					conflicts,
					hint: conflicts.length
						? 'The event was created. Note that it overlaps existing events — let the user know.'
						: undefined
				};
			case 'discarded':
				return {
					status: 'declined',
					hint: 'The user declined the proposal. Ask what to change before proposing again.'
				};
			case 'dismissed':
			default:
				return {
					status: 'dismissed',
					hint: 'The proposal was dismissed without a decision (panel closed or conversation switched).'
				};
		}
	}
};

export function normalizeProposal(raw: unknown): EventProposal {
	if (!raw || typeof raw !== 'object') {
		throw new TypeError('propose_event: arguments object expected');
	}
	const r = raw as Record<string, unknown>;

	const title = typeof r.title === 'string' ? r.title.trim() : '';
	if (!title) throw new TypeError('propose_event: title is required');

	const start = normalizeISO(r.start, 'start');
	const end = normalizeISO(r.end, 'end');
	if (Date.parse(end) <= Date.parse(start)) {
		throw new TypeError('propose_event: end must be after start');
	}

	const proposal: EventProposal = { title, start, end };
	if (typeof r.location === 'string' && r.location.trim()) proposal.location = r.location.trim();
	if (typeof r.description === 'string' && r.description.trim())
		proposal.description = r.description.trim();
	if (Array.isArray(r.attendees)) {
		const cleaned = r.attendees
			.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
			.map((a) => a.trim());
		if (cleaned.length > 0) proposal.attendees = cleaned;
	}
	if (typeof r.calendar_id === 'string' && r.calendar_id.trim()) {
		proposal.calendarId = r.calendar_id.trim();
	}
	return proposal;
}

function normalizeISO(raw: unknown, field: string): string {
	if (typeof raw !== 'string') {
		throw new TypeError(`propose_event: ${field} must be a string`);
	}
	const trimmed = raw.trim();
	if (!trimmed) throw new TypeError(`propose_event: ${field} must not be empty`);
	if (Number.isNaN(Date.parse(trimmed))) {
		throw new TypeError(`propose_event: ${field} is not a valid ISO 8601 timestamp`);
	}
	return trimmed;
}

/** Return events that overlap the [start, end) window. Standard
 *  half-open interval semantics — back-to-back meetings (one ends at
 *  09:30, next starts at 09:30) are NOT conflicts. */
export function findConflicts(events: EventSummary[], start: string, end: string): EventConflict[] {
	const s = Date.parse(start);
	const e = Date.parse(end);
	const out: EventConflict[] = [];
	for (const ev of events) {
		const evStart = Date.parse(ev.start);
		const evEnd = Date.parse(ev.end);
		if (Number.isNaN(evStart) || Number.isNaN(evEnd)) continue;
		// Overlap iff (evStart < e) && (evEnd > s)
		if (evStart < e && evEnd > s) {
			out.push({ id: ev.id, title: ev.title, start: ev.start, end: ev.end });
		}
	}
	return out;
}

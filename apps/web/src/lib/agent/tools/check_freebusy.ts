import type { AgentContext, FreeBusyResult, Tool } from '../types.js';

/** Hard cap on email addresses per call. Backend hits each address
 *  individually, and the model shouldn't be polling 50 colleagues in
 *  one go — a window of >10 invitees almost always means the user
 *  hasn't refined the guest list yet. */
export const CHECK_FREEBUSY_MAX_EMAILS = 10;

export interface CheckFreeBusyArgs {
	emails: string[];
	from: string;
	to: string;
}

export interface CheckFreeBusyResult {
	status: 'ok' | 'unavailable';
	results: FreeBusyResult[];
	hint?: string;
}

/**
 * Checks busy/free status for one or more email addresses across a
 * window. Only same-tenant org members can be resolved; external
 * addresses (Gmail, Outlook, etc) come back with status 'unknown' so
 * the model knows to ask the user instead of guessing.
 *
 * Use before proposing a meeting time when the user names attendees.
 * If anyone is unknown or busy, ask the user how to proceed rather
 * than silently picking a different slot.
 */
export const checkFreeBusyTool: Tool<CheckFreeBusyArgs, CheckFreeBusyResult> = {
	def: {
		name: 'check_freebusy',
		description:
			'Checks the busy/free status of one or more email addresses across a time window. ' +
			'Only same-tenant org members resolve — external addresses come back with status "unknown". ' +
			'Use before proposing a meeting time. If anyone is busy or unknown, ask the user instead of silently picking a different slot.',
		parameters: {
			type: 'object',
			properties: {
				emails: {
					type: 'array',
					items: { type: 'string', format: 'email' },
					description: 'Email addresses to check. Max 10.',
					maxItems: CHECK_FREEBUSY_MAX_EMAILS
				},
				from: { type: 'string', description: 'ISO 8601 start of the window.' },
				to: { type: 'string', description: 'ISO 8601 end of the window.' }
			},
			required: ['emails', 'from', 'to']
		}
	},
	async execute(args: CheckFreeBusyArgs, ctx: AgentContext): Promise<CheckFreeBusyResult> {
		const emails = normalizeEmails(args.emails);
		const from = normalizeISO(args.from, 'from');
		const to = normalizeISO(args.to, 'to');
		if (Date.parse(to) <= Date.parse(from)) {
			throw new TypeError('check_freebusy: `to` must be after `from`');
		}

		if (!ctx.checkFreeBusy) {
			return {
				status: 'unavailable',
				results: [],
				hint: 'Calendar tooling is not available in this session.'
			};
		}

		const results = await ctx.checkFreeBusy(emails, from, to);
		return { status: 'ok', results };
	}
};

export function normalizeEmails(raw: unknown): string[] {
	if (!Array.isArray(raw)) {
		throw new TypeError('check_freebusy: emails must be an array');
	}
	const cleaned: string[] = [];
	for (const v of raw) {
		if (typeof v !== 'string') continue;
		const trimmed = v.trim();
		if (trimmed) cleaned.push(trimmed);
	}
	if (cleaned.length === 0) {
		throw new TypeError('check_freebusy: at least one email is required');
	}
	if (cleaned.length > CHECK_FREEBUSY_MAX_EMAILS) {
		throw new TypeError(
			`check_freebusy: too many emails (${cleaned.length} > ${CHECK_FREEBUSY_MAX_EMAILS})`
		);
	}
	return cleaned;
}

function normalizeISO(raw: unknown, field: string): string {
	if (typeof raw !== 'string') {
		throw new TypeError(`check_freebusy: ${field} must be a string`);
	}
	const trimmed = raw.trim();
	if (!trimmed) throw new TypeError(`check_freebusy: ${field} must not be empty`);
	if (Number.isNaN(Date.parse(trimmed))) {
		throw new TypeError(`check_freebusy: ${field} is not a valid ISO 8601 timestamp`);
	}
	return trimmed;
}

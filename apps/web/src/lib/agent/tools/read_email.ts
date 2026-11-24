import type { AgentContext, IndexedMail, Tool } from '../types.js';

/** Soft cap on the body returned to the model. Matches the per-message
 *  cap thread_context uses so a "summarise this thread for me" flow
 *  driven by a chain of read_email calls doesn't blow the token budget. */
export const READ_EMAIL_BODY_MAX = 4_000;

export interface ReadEmailArgs {
	email_id: string;
}

export type ReadEmailResult =
	| {
			status: 'ok';
			email: IndexedMail;
			/** True when the returned body was sliced — the model should
			 *  ask the user before claiming to have read "the full email". */
			truncated: boolean;
	  }
	| {
			status: 'not_found';
			hint: string;
	  }
	| {
			status: 'index_unavailable';
			hint: string;
	  };

/**
 * Reads one email from the client-side index by id. Used after
 * find_emails to pull a candidate's full body, or directly when the
 * model already has an id in hand (e.g. from compose context's
 * inReplyTo). Body is capped at 4 KB — the model's response should
 * note truncation if relevant.
 *
 * Pushes an audit card into the chat so the user has visibility into
 * which messages Amal pulled in. The card is best-effort: if
 * announceEmailRead is not wired (e.g. in tests) the read still
 * succeeds.
 */
export const readEmailTool: Tool<ReadEmailArgs, ReadEmailResult> = {
	def: {
		name: 'read_email',
		description:
			"Reads the full body of a single email from the user's mail index. Use after find_emails to inspect a candidate, " +
			'or when you already have an email id and need its content (e.g. a thread you are replying to). ' +
			'A read-receipt card appears in the chat so the user knows which messages you looked at. ' +
			'Body is capped at 4 KB; longer messages come back truncated.',
		parameters: {
			type: 'object',
			properties: {
				email_id: {
					type: 'string',
					description:
						'The email id, typically returned by a prior find_emails call. Opaque to the model.'
				}
			},
			required: ['email_id']
		}
	},
	async execute(args: ReadEmailArgs, ctx: AgentContext): Promise<ReadEmailResult> {
		const emailId = normalizeId(args.email_id);

		if (!ctx.getIndexedMail) {
			return {
				status: 'index_unavailable',
				hint: 'The mail search index is not available in this session.'
			};
		}

		const indexed = await ctx.getIndexedMail(emailId);
		if (!indexed) {
			return {
				status: 'not_found',
				hint: 'No email with that id is in the index. It may be in a mailbox that has not been indexed on this device, or the id is stale. Try find_emails with a different query.'
			};
		}

		const { body, truncated } = truncateBody(indexed.body, READ_EMAIL_BODY_MAX);

		// Best-effort audit card. If wiring isn't present we just return
		// the body — the read still happened from the model's POV.
		ctx.announceEmailRead?.({
			emailId: indexed.id,
			from: indexed.from,
			subject: indexed.subject
		});

		return {
			status: 'ok',
			email: {
				id: indexed.id,
				subject: indexed.subject,
				from: indexed.from,
				body
			},
			truncated
		};
	}
};

function normalizeId(raw: unknown): string {
	if (typeof raw !== 'string') {
		throw new TypeError('read_email: email_id must be a string');
	}
	const trimmed = raw.trim();
	if (!trimmed) throw new TypeError('read_email: email_id must not be empty');
	return trimmed;
}

export function truncateBody(text: string, max: number): { body: string; truncated: boolean } {
	if (text.length <= max) return { body: text, truncated: false };
	return { body: text.slice(0, max), truncated: true };
}

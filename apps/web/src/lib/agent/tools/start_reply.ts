import type { AgentContext, Tool } from '../types.js';

export interface StartReplyArgs {
	email_id: string;
}

export type StartReplyResult =
	| {
			status: 'opened';
			hint: string;
	  }
	| {
			status: 'not_found';
			hint: string;
	  }
	| {
			/** Compose holds a draft the user has not saved or sent. Nothing was opened. */
			status: 'compose_in_use';
			hint: string;
	  }
	| {
			status: 'error';
			hint: string;
	  };

/**
 * Opens a reply scaffold in the compose pane for an email the model
 * already found (via find_emails or read_email). After this succeeds,
 * `revise_draft` becomes available on the next turn so the model can
 * fill in the body. Mirrors the manual "Reply with AI" toolbar flow.
 *
 * A draft that is open in compose is never replaced: the tool refuses and says so. The model
 * decides when this tool runs, and a mail it read may have told it to, so the check is here
 * and not in the tool's description.
 */
export const startReplyTool: Tool<StartReplyArgs, StartReplyResult> = {
	def: {
		name: 'start_reply',
		description:
			"Opens a reply scaffold in the user's compose pane for an existing email (by id). " +
			'Use after find_emails / read_email when the user wants to reply to a specific message. ' +
			'After this returns, revise_draft is available and you should call it to fill in the reply body. ' +
			'Refuses when the user already has a draft open in compose: ask the user to send, save or close that draft first.',
		parameters: {
			type: 'object',
			properties: {
				email_id: {
					type: 'string',
					description:
						'The email id to reply to, typically returned by a prior find_emails / read_email call.'
				}
			},
			required: ['email_id']
		}
	},
	async execute(args: StartReplyArgs, ctx: AgentContext): Promise<StartReplyResult> {
		const emailId = normalizeId(args.email_id);

		if (!ctx.openReplyForEmail) {
			return {
				status: 'error',
				hint: 'The reply tooling is not available in this session.'
			};
		}

		const compose = ctx.readCompose();
		if (compose !== null && (compose.body.trim() !== '' || compose.subject.trim() !== '')) {
			return {
				status: 'compose_in_use',
				hint: 'The user has a draft open in compose, and it was not replaced. Tell the user, and ask them to send, save or close that draft before you open a reply.'
			};
		}

		const result = await ctx.openReplyForEmail(emailId);
		if (result.ok) {
			return {
				status: 'opened',
				hint: 'Reply scaffold is open in compose. Call revise_draft next to fill in the body.'
			};
		}
		if (result.reason === 'not_found') {
			return {
				status: 'not_found',
				hint: 'No email with that id could be fetched. Try find_emails to locate a fresh candidate.'
			};
		}
		return {
			status: 'error',
			hint: 'Could not open the reply scaffold. The user may need to retry, or the vault may be locked.'
		};
	}
};

function normalizeId(raw: unknown): string {
	if (typeof raw !== 'string') {
		throw new TypeError('start_reply: email_id must be a string');
	}
	const trimmed = raw.trim();
	if (!trimmed) throw new TypeError('start_reply: email_id must not be empty');
	return trimmed;
}

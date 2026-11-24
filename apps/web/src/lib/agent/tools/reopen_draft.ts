import type { AgentContext, Tool } from '../types.js';

export interface ReopenDraftArgs {
	draft_ref?: string;
}

export interface ReopenDraftResult {
	status: 'reopened' | 'not_found' | 'error';
	draft_ref?: string;
	hint?: string;
	error?: string;
}

/**
 * `reopen_draft` brings a previously-drafted email back into the compose
 * pane. Only exposed when compose is closed and the active conversation
 * has at least one create proposal carrying a `stalwartDraftId` (registry
 * filter on `hasReopenableDrafts`). The model is expected to chain it
 * with `revise_draft` on the next turn — reopen, then revise.
 *
 * `draft_ref` is optional: omit it and the tool reopens the most recent
 * reopenable draft from this conversation. Pass it explicitly to target
 * an older one. The Stalwart side may have deleted the draft (sent,
 * trashed, expired) — in that case the result is `not_found` and the
 * model is told via `hint` to offer a fresh draft instead.
 */
export const reopenDraftTool: Tool<ReopenDraftArgs, ReopenDraftResult> = {
	def: {
		name: 'reopen_draft',
		description:
			'Reopens a previously-drafted email in the compose pane. Use this ' +
			'when the user asks to revise an email from earlier in this ' +
			'conversation but compose is currently closed (e.g. after a ' +
			"refresh). After 'reopened' you can immediately call revise_draft " +
			'on the next turn to apply their requested change.',
		parameters: {
			type: 'object',
			properties: {
				draft_ref: {
					type: 'string',
					description:
						'Optional. The id of the proposal to reopen, from a previous create_draft tool result. Defaults to the most recent reopenable draft in this conversation.'
				}
			}
		}
	},
	async execute(args: ReopenDraftArgs, ctx: AgentContext): Promise<ReopenDraftResult> {
		const proposalId = args.draft_ref ?? ctx.findLatestReopenableDraft();
		if (!proposalId) {
			return {
				status: 'not_found',
				hint: 'No reopenable draft found in this conversation. Offer to create a new one.'
			};
		}

		const stalwartId = ctx.lookupStalwartDraftId(proposalId);
		if (!stalwartId) {
			return {
				status: 'not_found',
				draft_ref: proposalId,
				hint: 'That proposal has no saved Stalwart draft id. Offer to create a new one.'
			};
		}

		const outcome = await ctx.reopenStalwartDraft(stalwartId);
		if (outcome.ok) {
			return { status: 'reopened', draft_ref: proposalId };
		}
		if (outcome.reason === 'not_found') {
			return {
				status: 'not_found',
				draft_ref: proposalId,
				hint: 'The draft was deleted (sent, trashed, or expired). Offer to create a new one.'
			};
		}
		return {
			status: 'error',
			draft_ref: proposalId,
			error: 'Failed to reopen draft. The user can try again or start fresh.'
		};
	}
};

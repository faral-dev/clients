import type { AgentContext, DraftProposal, Tool } from '../types.js';

export interface CreateDraftArgs {
	to: string[];
	cc?: string[];
	subject: string;
	body: string;
}

export interface CreateDraftResult {
	status: 'proposed' | 'replaced_existing_draft' | 'user_kept_current' | 'user_dismissed';
	draft_id: string;
	/** Set when the model should suggest revise_draft instead — the user
	 *  declined to replace their open draft. */
	hint?: string;
}

/**
 * `create_draft` is a propose-only tool: it surfaces the agent's draft to
 * the chat UI, but ComposePanel only opens when the user clicks the
 * "Open in compose" button on the rendered draft card. This is the
 * contract every future side-effecting tool follows — the agent never
 * acts on the user's behalf without an explicit click.
 *
 * If the model misses required fields we throw; the agent loop catches and
 * surfaces a `tool` error message so the model can correct itself.
 */
export const createDraftTool: Tool<CreateDraftArgs, CreateDraftResult> = {
	def: {
		name: 'create_draft',
		description:
			'Creates a new email draft and surfaces it in the chat as a proposal ' +
			"card. The user reviews the draft and clicks 'Open in compose' to commit " +
			'it. Use this only when the user asks you to write a NEW email. To ' +
			'change an email already open in compose, use revise_draft instead. If a ' +
			'compose is already open with content, the user will be prompted to ' +
			'confirm before it is replaced.',
		parameters: {
			type: 'object',
			properties: {
				to: {
					type: 'array',
					items: { type: 'string', format: 'email' },
					description:
						'Recipient email addresses. Empty if the user did not provide a literal address.'
				},
				cc: {
					type: 'array',
					items: { type: 'string', format: 'email' }
				},
				subject: { type: 'string' },
				body: {
					type: 'string',
					description: 'Plain text only. No HTML, no markdown.'
				}
			},
			required: ['to', 'subject', 'body']
		}
	},
	async execute(args: CreateDraftArgs, ctx: AgentContext): Promise<CreateDraftResult> {
		const draft = normalize(args);

		// Decide whether the user needs to confirm. A non-empty open
		// compose means there's existing content (typed by the user or a
		// prior draft) we shouldn't blindly overwrite.
		const compose = ctx.readCompose();
		const requiresConfirm =
			compose !== null && (compose.body.trim() !== '' || compose.subject.trim() !== '');

		const { id } = ctx.proposeDraft(draft, { requiresConfirm });

		if (!requiresConfirm) {
			// Empty compose / closed compose → the existing flow stands.
			// User clicks "Open in compose" later; the tool already returned.
			return { status: 'proposed', draft_id: id };
		}

		// Pause the loop until the user picks. The model's next turn is
		// shaped by what they chose.
		const verdict = await ctx.awaitDraftDecision(id);
		switch (verdict) {
			case 'replaced':
				return { status: 'replaced_existing_draft', draft_id: id };
			case 'kept':
				return {
					status: 'user_kept_current',
					draft_id: id,
					hint: 'The user kept their existing draft. Offer to revise it with revise_draft instead of starting over.'
				};
			case 'dismissed':
			default:
				return { status: 'user_dismissed', draft_id: id };
		}
	}
};

/**
 * Defensive normalization: enforce the parameter contract regardless of
 * what the model actually sent. JSON-schema enforcement happens server-
 * side too if we ever wire a validator, but this catches the common
 * shape drift (string instead of array, null body, etc.).
 */
export function normalize(raw: unknown): DraftProposal {
	if (!raw || typeof raw !== 'object') {
		throw new TypeError('create_draft: arguments object expected');
	}
	const r = raw as Record<string, unknown>;

	const subject = typeof r.subject === 'string' ? r.subject.trim() : '';
	const body = typeof r.body === 'string' ? r.body : '';
	if (!subject) throw new TypeError('create_draft: subject is required');
	if (!body) throw new TypeError('create_draft: body is required');

	return {
		to: toEmailArray(r.to),
		cc: r.cc !== undefined ? toEmailArray(r.cc) : undefined,
		subject,
		body
	};
}

function toEmailArray(v: unknown): string[] {
	if (Array.isArray(v)) {
		return v.filter((x): x is string => typeof x === 'string' && x.length > 0);
	}
	if (typeof v === 'string' && v.length > 0) {
		return [v];
	}
	return [];
}

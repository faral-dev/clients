import { markdownToHTML, stripMarkdown } from '../markdown.js';
import type { AgentContext, AnnouncedRevision, Tool } from '../types.js';

export type BodyModification = 'replace' | 'append' | 'prepend';

export interface ReviseDraftArgs {
	to?: string[];
	cc?: string[];
	bcc?: string[];
	subject?: string;
	body?: string;
	body_modification?: BodyModification;
}

export interface ReviseDraftResult {
	status: 'revised' | 'compose_closed' | 'no_changes';
	revision_id?: string;
	error?: string;
}

/**
 * `revise_draft` modifies the currently-open compose draft in place. Only
 * exposed to the model when compose is open (registry filter). Each field
 * is optional — anything omitted stays untouched.
 *
 * `body_modification` controls how `body` interacts with the existing body:
 *   - replace (default): body becomes the new content
 *   - append: existing + "\n\n" + body
 *   - prepend: body + "\n\n" + existing
 *
 * append/prepend with an empty existing body collapse to replace — the
 * model shouldn't have to reason about empty-state edge cases.
 *
 * Compose state is read at execute time, not from the system-prompt
 * snapshot the model saw. This is intentional: if the user manually
 * edited the draft between turns, the revision is layered on top of
 * those edits, not on top of what the model "thought" was there.
 */
export const reviseDraftTool: Tool<ReviseDraftArgs, ReviseDraftResult> = {
	def: {
		name: 'revise_draft',
		description:
			'Revises the currently open compose draft. Use this when the user ' +
			'asks for changes to an email they are already drafting (e.g. ' +
			"'make it shorter', 'more formal', 'add a paragraph about X', " +
			"'change recipient to Y'). The current draft body — including any " +
			'manual edits the user made — is provided in the conversation ' +
			'context, so revise based on what the draft currently contains, ' +
			'not what you originally drafted. Do not use this to start a new ' +
			'email — use create_draft for that.',
		parameters: {
			type: 'object',
			properties: {
				to: {
					type: 'array',
					items: { type: 'string', format: 'email' },
					description: 'Replace the recipients. Omit to leave unchanged.'
				},
				cc: { type: 'array', items: { type: 'string', format: 'email' } },
				bcc: { type: 'array', items: { type: 'string', format: 'email' } },
				subject: {
					type: 'string',
					description: 'Replace the subject. Omit to leave unchanged.'
				},
				body: {
					type: 'string',
					description:
						'New body content. Plain text or simple markdown — see body_modification for how it combines with the existing body.'
				},
				body_modification: {
					type: 'string',
					enum: ['replace', 'append', 'prepend'],
					description: "How to merge the new body with the existing one. Defaults to 'replace'."
				}
			}
		}
	},
	async execute(args: ReviseDraftArgs, ctx: AgentContext): Promise<ReviseDraftResult> {
		const snapshot = ctx.readCompose();
		if (!snapshot) {
			return {
				status: 'compose_closed',
				error: 'No compose is currently open. The user closed the draft.'
			};
		}

		const patch: Parameters<AgentContext['applyComposeRevision']>[0] = {};
		const announce: AnnouncedRevision = {};

		if (Array.isArray(args.to)) {
			patch.to = args.to.join(', ');
			announce.changedTo = args.to;
		}
		if (Array.isArray(args.cc)) {
			patch.cc = args.cc.join(', ');
			announce.changedCc = args.cc;
		}
		if (Array.isArray(args.bcc)) {
			patch.bcc = args.bcc.join(', ');
			announce.changedBcc = args.bcc;
		}
		if (typeof args.subject === 'string') {
			patch.subject = args.subject.trim();
			announce.changedSubject = patch.subject;
		}

		if (typeof args.body === 'string' && args.body.length > 0) {
			const mod = args.body_modification ?? 'replace';
			const { newText, newHtml, effectiveMod } = mergeBody(snapshot, args.body, mod);
			patch.bodyText = newText;
			patch.bodyHtml = newHtml;
			announce.changedBody = args.body;
			announce.bodyModification = effectiveMod;
		}

		if (Object.keys(patch).length === 0) {
			return { status: 'no_changes', error: 'No fields were specified.' };
		}

		const ok = ctx.applyComposeRevision(patch);
		if (!ok) {
			return {
				status: 'compose_closed',
				error: 'Compose closed before the revision could be applied.'
			};
		}

		const { id } = ctx.announceRevision(announce);
		return { status: 'revised', revision_id: id };
	}
};

interface MergeResult {
	newText: string;
	newHtml: string;
	effectiveMod: BodyModification;
}

/**
 * Compute the post-revision body for both the plain-text and HTML forms.
 * Empty existing body short-circuits append/prepend to replace so the
 * model doesn't need to reason about "is there anything to append to."
 */
export function mergeBody(
	snapshot: { body: string; htmlBody: string },
	incoming: string,
	mod: BodyModification
): MergeResult {
	const newSegmentText = stripMarkdown(incoming);
	const newSegmentHtml = markdownToHTML(incoming);
	const existingText = snapshot.body;
	const existingHtml = snapshot.htmlBody;

	if (mod === 'replace' || existingText.trim() === '') {
		return { newText: newSegmentText, newHtml: newSegmentHtml, effectiveMod: 'replace' };
	}
	if (mod === 'append') {
		return {
			newText: `${existingText}\n\n${newSegmentText}`,
			newHtml: `${existingHtml}\n${newSegmentHtml}`,
			effectiveMod: 'append'
		};
	}
	// prepend
	return {
		newText: `${newSegmentText}\n\n${existingText}`,
		newHtml: `${newSegmentHtml}\n${existingHtml}`,
		effectiveMod: 'prepend'
	};
}

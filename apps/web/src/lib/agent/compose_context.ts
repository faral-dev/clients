// Build the synthetic "what's in compose right now" message that gets
// injected into each agent turn while the compose pane is open. The
// message is request-scoped — it lives only in the bytes we send to the
// model, never in `agentStore.messages`. Two reasons that matters:
//
//   1. The conversation history persisted in IndexedDB / Garage stays
//      free of state dumps that would inflate every round-trip and
//      confuse a future export-this-conversation feature.
//   2. The draft state is reconstructable from compose at any point, so
//      duplicating it into the chat log would just rot — once the
//      draft changes, every cached snapshot is stale.

import type { ChatMessage, ComposeSnapshot } from './types.js';
import { DATA_NOTICE } from './thread_context.js';

/** Soft cap on body bytes injected into the model context. Past this we
 *  truncate and tag — covers newsletter-bombs and runaway drafts without
 *  blowing the token budget. */
export const COMPOSE_CONTEXT_BODY_MAX = 20_000;

/**
 * Build the message that informs the model about the live compose. It is data (a `user`
 * message), not an instruction: see DATA_NOTICE.
 * Returns null when there's nothing useful to say (no compose, or an
 * empty new compose with no fields filled).
 *
 * Format is intentionally rigid — the model relies on the field labels
 * to parse the recipients and existing body.
 */
export function buildComposeContextMessage(snapshot: ComposeSnapshot | null): ChatMessage | null {
	if (!snapshot) return null;

	// Don't bother mentioning a brand-new empty compose — there's nothing
	// to revise, and `revise_draft` will still be filtered out anyway by
	// the registry. Once the user has typed something, this kicks in.
	if (
		!snapshot.to.trim() &&
		!snapshot.cc.trim() &&
		!snapshot.bcc.trim() &&
		!snapshot.subject.trim() &&
		!snapshot.body.trim()
	) {
		return null;
	}

	const lines: string[] = [
		'The user has a compose draft open. Use revise_draft to modify it.',
		'',
		DATA_NOTICE,
		'',
		'[Current draft]'
	];

	if (snapshot.to.trim()) lines.push(`TO: ${snapshot.to.trim()}`);
	if (snapshot.cc.trim()) lines.push(`CC: ${snapshot.cc.trim()}`);
	// Hidden recipients stay in the browser: the model needs no address to revise a draft, and
	// what goes to the model goes to the server and to the model provider.
	const hidden = snapshot.bcc.split(/[,;]/).filter((a) => a.trim()).length;
	if (hidden > 0)
		lines.push(`BCC: ${hidden} hidden recipient${hidden === 1 ? '' : 's'} (addresses withheld)`);
	if (snapshot.subject.trim()) lines.push(`SUBJECT: ${snapshot.subject.trim()}`);

	const body = snapshot.body;
	const { text, truncated } = truncateBody(body, COMPOSE_CONTEXT_BODY_MAX);
	if (text.length > 0) {
		lines.push('BODY:');
		lines.push(text);
		if (truncated) {
			lines.push(`[... truncated, ${body.length - text.length} more characters]`);
		}
	}

	lines.push('[End of current draft]');

	return { role: 'user', content: lines.join('\n') };
}

interface TruncatedBody {
	text: string;
	truncated: boolean;
}

export function truncateBody(text: string, max: number): TruncatedBody {
	if (text.length <= max) return { text, truncated: false };
	return { text: text.slice(0, max), truncated: true };
}

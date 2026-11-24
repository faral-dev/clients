// Build the synthetic "what time is it right now" message injected into
// each agent turn. Without this the model anchors relative dates like
// "tomorrow" to its training cut-off, which silently produces wrong
// years on every calendar proposal.
//
// Mirrors compose_context / thread_context: request-scoped, never
// persisted into agentStore.messages — so the conversation history
// stays free of timestamps that would lie the moment the user came
// back to the conversation tomorrow.

import type { ChatMessage } from './types.js';

/** Resolve the user's browser timezone with a UTC fallback. Pure
 *  function so callers can override in tests via the parameter. */
export function resolveTimezone(): string {
	try {
		return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
	} catch {
		return 'UTC';
	}
}

/**
 * Build the system message that tells the model the current instant.
 * Format: ISO 8601 first (machine-parseable), then a human-readable
 * gloss including weekday and the resolved timezone, then a one-line
 * instruction. The model relies on the ISO for arithmetic and the
 * human gloss for sanity-checking.
 */
export function buildNowContextMessage(
	now: Date = new Date(),
	timezone: string = resolveTimezone()
): ChatMessage {
	const iso = now.toISOString();
	let human: string;
	try {
		human = new Intl.DateTimeFormat(undefined, {
			weekday: 'long',
			year: 'numeric',
			month: 'long',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit',
			timeZone: timezone
		}).format(now);
	} catch {
		// Bad / unsupported timezone string — fall back to the raw ISO.
		human = iso;
	}

	const content = `Current date and time: ${iso} (${human}, ${timezone}). Resolve natural-language dates and times ("today", "tomorrow", "next Friday", "in 2 weeks") relative to this instant. When you pass timestamps to tools, format them as ISO 8601 in UTC (trailing Z).`;
	return { role: 'system', content };
}

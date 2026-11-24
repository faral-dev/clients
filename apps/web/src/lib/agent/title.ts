// Auto-generate a 3–5 word title from the first user/assistant exchange.
//
// Runs as a non-streaming, single-round model call to a cheap model
// (`mistral-small-latest`). Fire-and-forget: the caller updates the
// conversation title when the promise resolves; if it rejects, we keep
// the placeholder. No retries — title gen is cosmetic, not load-bearing.

import { MistralProvider } from './provider.js';
import type { ChatMessage } from './types.js';

const TITLE_MODEL = 'mistral-small-latest';
const TITLE_MAX_CHARS = 60;
const ASSISTANT_CONTEXT_MAX_CHARS = 200;

const TITLE_SYSTEM_PROMPT = [
	'You generate short, descriptive titles for chat conversations between a user and an email-drafting assistant.',
	'Output only the title — 3 to 5 words, plain text, no quotes, no trailing punctuation.',
	'Do not include the words "conversation", "chat", "draft", or "email" unless they are essential.',
	'Prefer specific nouns from the message (recipient, topic, action) over generic verbs.'
].join(' ');

const provider = new MistralProvider();

/**
 * Generate a title from the first user message + first assistant response.
 * Returns null on any failure — the caller decides whether to keep the
 * placeholder.
 */
export async function generateTitle(messages: ChatMessage[]): Promise<string | null> {
	const firstUser = messages.find((m) => m.role === 'user' && m.content);
	const firstAssistant = messages.find((m) => m.role === 'assistant' && m.content);
	if (!firstUser?.content) return null;

	const assistantSummary = firstAssistant?.content?.slice(0, ASSISTANT_CONTEXT_MAX_CHARS) ?? '';

	const prompt: ChatMessage[] = [
		{ role: 'system', content: TITLE_SYSTEM_PROMPT },
		{ role: 'user', content: firstUser.content }
	];
	if (assistantSummary) {
		prompt.push({ role: 'assistant', content: assistantSummary });
	}
	prompt.push({
		role: 'user',
		content: 'Title for this conversation (3–5 words, plain text):'
	});

	let raw = '';
	try {
		for await (const chunk of provider.chat({
			model: TITLE_MODEL,
			messages: prompt
		})) {
			if (chunk.delta.content) raw += chunk.delta.content;
		}
	} catch {
		return null;
	}

	const cleaned = sanitizeTitle(raw);
	return cleaned.length > 0 ? cleaned : null;
}

/**
 * Strip the boilerplate model output writers tend to emit even when told
 * not to: surrounding quotes, leading "Title:" prefix, trailing periods,
 * over-eager line breaks. Caps at TITLE_MAX_CHARS.
 */
export function sanitizeTitle(raw: string): string {
	const quotes = /^["“”'`]+|["“”'`]+$/g;
	// Take only the first line — model occasionally adds an explanation.
	// Done first so quotes and punctuation are judged on the title line
	// itself, not on the end of the explanation that followed it.
	let s = (raw.trim().split(/\r?\n/, 1)[0] ?? '').trim();
	// Drop surrounding quotes (straight or curly).
	s = s.replace(quotes, '');
	// Drop a leading "Title:" / "Title -" / "Subject:" prefix, then any
	// quotes that sat inside it ('Title: "Q3 budget"').
	s = s.replace(/^(?:title|subject)\s*[-:]\s*/i, '').replace(quotes, '');
	// Strip trailing period or exclamation, and a quote left outside it.
	s = s.replace(/[.!?]+$/, '').replace(quotes, '');
	// Collapse whitespace.
	s = s.replace(/\s+/g, ' ').trim();
	if (s.length > TITLE_MAX_CHARS) s = s.slice(0, TITLE_MAX_CHARS).trim();
	return s;
}

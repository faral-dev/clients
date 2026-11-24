import type { AgentContext, MailSearchHit, Tool } from '../types.js';

/** Hard cap on results returned to the model regardless of what it asks
 *  for. Ten is enough for typical "find that email from Bob about X"
 *  flows; broader summarise-my-mail asks are best done as multiple
 *  narrower searches. */
export const FIND_EMAILS_MAX_RESULTS = 10;

/** Per-hit snippet character cap. The full body lives in the index and
 *  comes back via read_email — the snippet is just enough for the
 *  model to pick the right candidate to read in full. */
export const FIND_EMAILS_SNIPPET_MAX = 200;

export interface FindEmailsArgs {
	query: string;
	limit?: number;
}

export interface FindEmailsResult {
	status: 'ok' | 'index_unavailable';
	results: MailSearchHit[];
	hint?: string;
}

/**
 * Searches the client-side encrypted mail index. The index covers all
 * mail the current device has seen — subject/from/to/body are indexed,
 * MiniSearch handles prefix matching + light fuzziness.
 *
 * The tool is intentionally narrow: free-text query only. Amal can
 * express temporal / sender filters as keywords in the query string
 * ("alice budget Q3"). Structured filters are a deliberate v2 expansion.
 */
export const findEmailsTool: Tool<FindEmailsArgs, FindEmailsResult> = {
	def: {
		name: 'find_emails',
		description:
			"Searches the user's mail for emails matching a free-text query. Returns up to 10 hits with subject, sender, and a short snippet. " +
			'Use this when the user references an email you have not seen ("the message from Bob about Q3", "did anyone reply to my last note?"). ' +
			'After picking a candidate, call read_email to get the full body, or start_reply to draft a reply. ' +
			'Searches everything indexed (inbox, sent, archive, etc) — there is no mailbox filter. ' +
			'Snippets are short; for content questions, read_email the most promising hit.',
		parameters: {
			type: 'object',
			properties: {
				query: {
					type: 'string',
					description:
						'Free-text search query. Multiple words narrow the result (AND semantics). Prefix matches and light fuzziness are applied automatically.'
				},
				limit: {
					type: 'integer',
					description: `Max results to return. Default 10, hard cap ${FIND_EMAILS_MAX_RESULTS}.`,
					minimum: 1,
					maximum: FIND_EMAILS_MAX_RESULTS
				}
			},
			required: ['query']
		}
	},
	async execute(args: FindEmailsArgs, ctx: AgentContext): Promise<FindEmailsResult> {
		const query = normalizeQuery(args.query);
		const limit = clampLimit(args.limit);

		if (!ctx.searchMail) {
			return {
				status: 'index_unavailable',
				results: [],
				hint: 'The mail search index is not available in this session. Ask the user to ensure they are signed in and the index has finished building.'
			};
		}

		const hits = await ctx.searchMail(query, limit);
		return { status: 'ok', results: hits.map(trimHit) };
	}
};

function normalizeQuery(raw: unknown): string {
	if (typeof raw !== 'string') {
		throw new TypeError('find_emails: query must be a string');
	}
	const trimmed = raw.trim();
	if (!trimmed) throw new TypeError('find_emails: query must not be empty');
	return trimmed;
}

export function clampLimit(raw: unknown): number {
	if (typeof raw !== 'number' || !Number.isFinite(raw)) {
		return FIND_EMAILS_MAX_RESULTS;
	}
	const n = Math.floor(raw);
	if (n <= 0) return FIND_EMAILS_MAX_RESULTS;
	return Math.min(n, FIND_EMAILS_MAX_RESULTS);
}

/** Per-hit normalization. Snippet is trimmed to a sentence-boundary-ish
 *  cap; subject/from default to '' to give the model a stable shape even
 *  when older index snapshots lack stored fields. */
export function trimHit(hit: MailSearchHit): MailSearchHit {
	return {
		id: hit.id,
		subject: hit.subject ?? '',
		from: hit.from ?? '',
		snippet: truncateSnippet(hit.snippet ?? ''),
		score: hit.score
	};
}

export function truncateSnippet(s: string): string {
	const flat = s.replace(/\s+/g, ' ').trim();
	if (flat.length <= FIND_EMAILS_SNIPPET_MAX) return flat;
	return flat.slice(0, FIND_EMAILS_SNIPPET_MAX) + '…';
}

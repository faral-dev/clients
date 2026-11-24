import { describe, it, expect, vi } from 'vitest';
import {
	FIND_EMAILS_MAX_RESULTS,
	FIND_EMAILS_SNIPPET_MAX,
	clampLimit,
	findEmailsTool,
	truncateSnippet
} from './find_emails.js';
import type { AgentContext, MailSearchHit } from '../types.js';

function ctxWithSearch(hits: MailSearchHit[], overrides: Partial<AgentContext> = {}): AgentContext {
	return {
		proposeDraft: () => ({ id: 'd1' }),
		awaitDraftDecision: async () => 'dismissed' as const,
		readCompose: () => null,
		applyComposeRevision: () => false,
		announceRevision: () => ({ id: 'r1' }),
		findLatestReopenableDraft: () => null,
		lookupStalwartDraftId: () => null,
		reopenStalwartDraft: async () => ({ ok: false, reason: 'error' }),
		searchMail: vi.fn(async (_q: string, _limit: number) => hits),
		...overrides
	};
}

const hit = (overrides: Partial<MailSearchHit> = {}): MailSearchHit => ({
	id: 'm-1',
	subject: 'Q3 budget',
	from: 'alice@example.com',
	snippet: 'Hey Bob, attached is the projection.',
	score: 1.0,
	...overrides
});

describe('findEmailsTool', () => {
	it('returns the hits searchMail produced', async () => {
		const ctx = ctxWithSearch([hit({ id: 'a' }), hit({ id: 'b' })]);
		const result = await findEmailsTool.execute({ query: 'Q3 budget' }, ctx);
		expect(result.status).toBe('ok');
		expect(result.results).toHaveLength(2);
		expect(result.results[0].id).toBe('a');
	});

	it('passes the default limit when the model omits it', async () => {
		const search = vi.fn(async (_q: string, _limit: number): Promise<MailSearchHit[]> => []);
		const ctx = ctxWithSearch([], { searchMail: search });
		await findEmailsTool.execute({ query: 'x' }, ctx);
		expect(search.mock.calls[0][1]).toBe(FIND_EMAILS_MAX_RESULTS);
	});

	it('honors the model-provided limit when below the cap', async () => {
		const search = vi.fn(async (_q: string, _limit: number): Promise<MailSearchHit[]> => []);
		const ctx = ctxWithSearch([], { searchMail: search });
		await findEmailsTool.execute({ query: 'x', limit: 3 }, ctx);
		expect(search.mock.calls[0][1]).toBe(3);
	});

	it('clamps an over-budget limit', async () => {
		const search = vi.fn(async (_q: string, _limit: number): Promise<MailSearchHit[]> => []);
		const ctx = ctxWithSearch([], { searchMail: search });
		await findEmailsTool.execute({ query: 'x', limit: 999 }, ctx);
		expect(search.mock.calls[0][1]).toBe(FIND_EMAILS_MAX_RESULTS);
	});

	it('returns index_unavailable when ctx.searchMail is not wired', async () => {
		const ctx = ctxWithSearch([]);
		delete ctx.searchMail;
		const result = await findEmailsTool.execute({ query: 'x' }, ctx);
		expect(result.status).toBe('index_unavailable');
		expect(result.results).toEqual([]);
		expect(result.hint).toMatch(/index/i);
	});

	it('throws on empty query (the model should not call this with nothing)', async () => {
		const ctx = ctxWithSearch([]);
		await expect(findEmailsTool.execute({ query: '   ' }, ctx)).rejects.toThrow(/query/);
	});

	it('throws on non-string query', async () => {
		const ctx = ctxWithSearch([]);
		await expect(findEmailsTool.execute({ query: 42 as unknown as string }, ctx)).rejects.toThrow(
			/query/
		);
	});

	it('truncates over-long snippets in returned hits', async () => {
		const big = 'a'.repeat(FIND_EMAILS_SNIPPET_MAX + 50);
		const ctx = ctxWithSearch([hit({ snippet: big })]);
		const result = await findEmailsTool.execute({ query: 'x' }, ctx);
		expect(result.results[0].snippet.endsWith('…')).toBe(true);
		expect(result.results[0].snippet.length).toBeLessThanOrEqual(FIND_EMAILS_SNIPPET_MAX + 1);
	});

	it('normalises missing subject/from fields to empty strings', async () => {
		const ctx = ctxWithSearch([
			{
				id: 'a',
				subject: undefined as unknown as string,
				from: undefined as unknown as string,
				snippet: '',
				score: 0.5
			}
		]);
		const result = await findEmailsTool.execute({ query: 'x' }, ctx);
		expect(result.results[0].subject).toBe('');
		expect(result.results[0].from).toBe('');
	});
});

describe('clampLimit', () => {
	it('returns the default for non-numeric input', () => {
		expect(clampLimit(undefined)).toBe(FIND_EMAILS_MAX_RESULTS);
		expect(clampLimit('5')).toBe(FIND_EMAILS_MAX_RESULTS);
		expect(clampLimit(NaN)).toBe(FIND_EMAILS_MAX_RESULTS);
	});

	it('returns the default for zero or negative input', () => {
		expect(clampLimit(0)).toBe(FIND_EMAILS_MAX_RESULTS);
		expect(clampLimit(-1)).toBe(FIND_EMAILS_MAX_RESULTS);
	});

	it('floors fractional input', () => {
		expect(clampLimit(3.7)).toBe(3);
	});

	it('clamps above the cap', () => {
		expect(clampLimit(100)).toBe(FIND_EMAILS_MAX_RESULTS);
	});
});

describe('truncateSnippet', () => {
	it('passes through short text', () => {
		expect(truncateSnippet('short')).toBe('short');
	});

	it('collapses whitespace', () => {
		expect(truncateSnippet('a  b\n\tc')).toBe('a b c');
	});

	it('appends ellipsis when truncating', () => {
		const big = 'a'.repeat(FIND_EMAILS_SNIPPET_MAX + 100);
		const out = truncateSnippet(big);
		expect(out.endsWith('…')).toBe(true);
		expect(out.length).toBe(FIND_EMAILS_SNIPPET_MAX + 1);
	});
});

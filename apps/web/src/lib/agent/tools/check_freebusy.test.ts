import { describe, it, expect, vi } from 'vitest';
import { CHECK_FREEBUSY_MAX_EMAILS, checkFreeBusyTool, normalizeEmails } from './check_freebusy.js';
import type { AgentContext, FreeBusyResult } from '../types.js';

function ctx(overrides: Partial<AgentContext> = {}): AgentContext {
	return {
		proposeDraft: () => ({ id: 'd1' }),
		awaitDraftDecision: async () => 'dismissed' as const,
		readCompose: () => null,
		applyComposeRevision: () => false,
		announceRevision: () => ({ id: 'r1' }),
		findLatestReopenableDraft: () => null,
		lookupStalwartDraftId: () => null,
		reopenStalwartDraft: async () => ({ ok: false, reason: 'error' }),
		...overrides
	};
}

describe('checkFreeBusyTool', () => {
	it('returns the results from ctx.checkFreeBusy', async () => {
		const results: FreeBusyResult[] = [
			{ email: 'alice@example.com', status: 'busy' },
			{ email: 'bob@example.com', status: 'free' }
		];
		const c = ctx({ checkFreeBusy: async () => results });
		const out = await checkFreeBusyTool.execute(
			{
				emails: ['alice@example.com', 'bob@example.com'],
				from: '2026-05-22T09:00:00Z',
				to: '2026-05-22T10:00:00Z'
			},
			c
		);
		expect(out.status).toBe('ok');
		expect(out.results).toEqual(results);
	});

	it('passes trimmed emails through unchanged', async () => {
		const spy = vi.fn(
			async (_emails: string[], _from: string, _to: string): Promise<FreeBusyResult[]> => []
		);
		const c = ctx({ checkFreeBusy: spy });
		await checkFreeBusyTool.execute(
			{
				emails: ['  alice@example.com  ', 'bob@example.com'],
				from: '2026-05-22T09:00:00Z',
				to: '2026-05-22T10:00:00Z'
			},
			c
		);
		expect(spy.mock.calls[0][0]).toEqual(['alice@example.com', 'bob@example.com']);
	});

	it('marks unknown for external addresses (passthrough)', async () => {
		const c = ctx({
			checkFreeBusy: async () => [{ email: 'guest@example.com', status: 'unknown' as const }]
		});
		const out = await checkFreeBusyTool.execute(
			{
				emails: ['guest@example.com'],
				from: '2026-05-22T09:00:00Z',
				to: '2026-05-22T10:00:00Z'
			},
			c
		);
		expect(out.results[0].status).toBe('unknown');
	});

	it('returns unavailable when ctx.checkFreeBusy is missing', async () => {
		const out = await checkFreeBusyTool.execute(
			{
				emails: ['alice@example.com'],
				from: '2026-05-22T09:00:00Z',
				to: '2026-05-22T10:00:00Z'
			},
			ctx()
		);
		expect(out.status).toBe('unavailable');
	});

	it('throws when `to` is not after `from`', async () => {
		const c = ctx({ checkFreeBusy: async () => [] });
		await expect(
			checkFreeBusyTool.execute(
				{
					emails: ['alice@example.com'],
					from: '2026-05-22T10:00:00Z',
					to: '2026-05-22T09:00:00Z'
				},
				c
			)
		).rejects.toThrow(/after/);
	});

	it('throws on empty email list', async () => {
		const c = ctx({ checkFreeBusy: async () => [] });
		await expect(
			checkFreeBusyTool.execute(
				{ emails: [], from: '2026-05-22T09:00:00Z', to: '2026-05-22T10:00:00Z' },
				c
			)
		).rejects.toThrow(/at least one email/);
	});

	it('throws when too many emails', async () => {
		const c = ctx({ checkFreeBusy: async () => [] });
		const emails = Array.from({ length: CHECK_FREEBUSY_MAX_EMAILS + 1 }, (_, i) => `u${i}@x.com`);
		await expect(
			checkFreeBusyTool.execute(
				{ emails, from: '2026-05-22T09:00:00Z', to: '2026-05-22T10:00:00Z' },
				c
			)
		).rejects.toThrow(/too many/);
	});
});

describe('normalizeEmails', () => {
	it('drops non-strings and empty entries', () => {
		expect(normalizeEmails(['a@x.com', '', '  ', 42 as unknown as string, 'b@x.com'])).toEqual([
			'a@x.com',
			'b@x.com'
		]);
	});
	it('rejects non-array input', () => {
		expect(() => normalizeEmails('a@x.com')).toThrow(/array/);
	});
});

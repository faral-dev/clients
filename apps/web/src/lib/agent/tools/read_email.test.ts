import { describe, it, expect, vi } from 'vitest';
import { READ_EMAIL_BODY_MAX, readEmailTool, truncateBody } from './read_email.js';
import type { AgentContext, IndexedMail } from '../types.js';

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

const sample: IndexedMail = {
	id: 'm-7',
	subject: 'Q3 budget',
	from: 'alice@example.com',
	body: 'Hi Bob — projection attached. Lmk if questions.'
};

describe('readEmailTool', () => {
	it('returns the indexed body when the id is found', async () => {
		const c = ctx({ getIndexedMail: async () => sample });
		const result = await readEmailTool.execute({ email_id: 'm-7' }, c);
		expect(result.status).toBe('ok');
		if (result.status !== 'ok') throw new Error('unreachable');
		expect(result.email.subject).toBe('Q3 budget');
		expect(result.email.body).toContain('projection attached');
		expect(result.truncated).toBe(false);
	});

	it('returns not_found when the id is unknown', async () => {
		const c = ctx({ getIndexedMail: async () => null });
		const result = await readEmailTool.execute({ email_id: 'missing' }, c);
		expect(result.status).toBe('not_found');
		if (result.status === 'not_found') {
			expect(result.hint).toMatch(/find_emails/);
		}
	});

	it('returns index_unavailable when getIndexedMail is not wired', async () => {
		const c = ctx();
		const result = await readEmailTool.execute({ email_id: 'x' }, c);
		expect(result.status).toBe('index_unavailable');
	});

	it('throws on empty / non-string id', async () => {
		const c = ctx({ getIndexedMail: async () => sample });
		await expect(readEmailTool.execute({ email_id: '   ' }, c)).rejects.toThrow(/email_id/);
		await expect(readEmailTool.execute({ email_id: 42 as unknown as string }, c)).rejects.toThrow(
			/email_id/
		);
	});

	it('caps body at READ_EMAIL_BODY_MAX and flags truncated', async () => {
		const big = 'a'.repeat(READ_EMAIL_BODY_MAX + 250);
		const c = ctx({ getIndexedMail: async () => ({ ...sample, body: big }) });
		const result = await readEmailTool.execute({ email_id: 'm-7' }, c);
		expect(result.status).toBe('ok');
		if (result.status !== 'ok') throw new Error('unreachable');
		expect(result.email.body.length).toBe(READ_EMAIL_BODY_MAX);
		expect(result.truncated).toBe(true);
	});

	it('emits a read-receipt audit card when announceEmailRead is wired', async () => {
		type AnnounceRef = { emailId: string; from: string; subject: string };
		const announce = vi.fn((_ref: AnnounceRef) => ({ id: 'a1' }));
		const c = ctx({
			getIndexedMail: async () => sample,
			announceEmailRead: announce
		});
		await readEmailTool.execute({ email_id: 'm-7' }, c);
		expect(announce).toHaveBeenCalledTimes(1);
		expect(announce.mock.calls[0][0]).toEqual({
			emailId: 'm-7',
			from: 'alice@example.com',
			subject: 'Q3 budget'
		});
	});

	it('still succeeds when announceEmailRead is missing (best-effort)', async () => {
		const c = ctx({ getIndexedMail: async () => sample });
		const result = await readEmailTool.execute({ email_id: 'm-7' }, c);
		expect(result.status).toBe('ok');
	});
});

describe('truncateBody', () => {
	it('passes through under-cap text', () => {
		expect(truncateBody('short', 100)).toEqual({ body: 'short', truncated: false });
	});
	it('slices at the cap', () => {
		expect(truncateBody('aaaaa', 3)).toEqual({ body: 'aaa', truncated: true });
	});
});

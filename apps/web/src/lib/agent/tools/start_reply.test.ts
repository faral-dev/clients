import { describe, it, expect, vi } from 'vitest';
import { startReplyTool } from './start_reply.js';
import type { AgentContext } from '../types.js';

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

describe('startReplyTool', () => {
	it('returns opened when openReplyForEmail succeeds', async () => {
		const open = vi.fn(async () => ({ ok: true as const }));
		const result = await startReplyTool.execute(
			{ email_id: 'm-1' },
			ctx({ openReplyForEmail: open })
		);
		expect(result.status).toBe('opened');
		if (result.status === 'opened') {
			expect(result.hint).toMatch(/revise_draft/);
		}
		expect(open).toHaveBeenCalledWith('m-1');
	});

	it('refuses to replace a draft that is open in compose', async () => {
		const open = vi.fn(async () => ({ ok: true as const }));
		const draft = {
			to: '',
			cc: '',
			bcc: '',
			subject: '',
			body: 'Half a sentence I was typing',
			htmlBody: ''
		};
		for (const compose of [draft, { ...draft, body: '', subject: 'Only a subject' }]) {
			const result = await startReplyTool.execute(
				{ email_id: 'm-1' },
				ctx({ openReplyForEmail: open, readCompose: () => compose })
			);
			expect(result.status).toBe('compose_in_use');
		}
		expect(open).not.toHaveBeenCalled();
	});

	it('opens over an empty compose', async () => {
		const open = vi.fn(async () => ({ ok: true as const }));
		const empty = { to: '', cc: '', bcc: '', subject: '', body: '  ', htmlBody: '' };
		const result = await startReplyTool.execute(
			{ email_id: 'm-1' },
			ctx({ openReplyForEmail: open, readCompose: () => empty })
		);
		expect(result.status).toBe('opened');
	});

	it('returns not_found when the email cannot be fetched', async () => {
		const result = await startReplyTool.execute(
			{ email_id: 'gone' },
			ctx({ openReplyForEmail: async () => ({ ok: false, reason: 'not_found' }) })
		);
		expect(result.status).toBe('not_found');
		if (result.status === 'not_found') {
			expect(result.hint).toMatch(/find_emails/);
		}
	});

	it('returns error for transient failures', async () => {
		const result = await startReplyTool.execute(
			{ email_id: 'm-1' },
			ctx({ openReplyForEmail: async () => ({ ok: false, reason: 'error' }) })
		);
		expect(result.status).toBe('error');
	});

	it('returns error when openReplyForEmail is not wired', async () => {
		const result = await startReplyTool.execute({ email_id: 'm-1' }, ctx());
		expect(result.status).toBe('error');
		if (result.status === 'error') {
			expect(result.hint).toMatch(/not available/i);
		}
	});

	it('throws on empty / non-string id', async () => {
		const c = ctx({ openReplyForEmail: async () => ({ ok: true as const }) });
		await expect(startReplyTool.execute({ email_id: '   ' }, c)).rejects.toThrow(/email_id/);
		await expect(startReplyTool.execute({ email_id: 42 as unknown as string }, c)).rejects.toThrow(
			/email_id/
		);
	});

	it('trims whitespace from valid ids before calling openReplyForEmail', async () => {
		const open = vi.fn(async () => ({ ok: true as const }));
		await startReplyTool.execute({ email_id: '  m-1  ' }, ctx({ openReplyForEmail: open }));
		expect(open).toHaveBeenCalledWith('m-1');
	});
});

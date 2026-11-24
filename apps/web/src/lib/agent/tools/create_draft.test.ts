import { describe, it, expect } from 'vitest';
import { createDraftTool } from './create_draft.js';
import type { AgentContext, ComposeSnapshot, DraftProposal } from '../types.js';

interface CtxState {
	proposed: DraftProposal[];
	requiresConfirms: boolean[];
	verdict: 'replaced' | 'kept' | 'dismissed';
	compose: ComposeSnapshot | null;
}

function fakeCtx(initial: Partial<CtxState> = {}): { ctx: AgentContext; state: CtxState } {
	const state: CtxState = {
		proposed: [],
		requiresConfirms: [],
		verdict: 'replaced',
		compose: null,
		...initial
	};
	const ctx: AgentContext = {
		proposeDraft: (d, opts) => {
			state.proposed.push(d);
			state.requiresConfirms.push(!!opts?.requiresConfirm);
			return { id: `d${state.proposed.length}` };
		},
		awaitDraftDecision: async () => state.verdict,
		readCompose: () => state.compose,
		applyComposeRevision: () => true,
		announceRevision: () => ({ id: 'unused' }),
		findLatestReopenableDraft: () => null,
		lookupStalwartDraftId: () => null,
		reopenStalwartDraft: async () => ({ ok: false, reason: 'error' })
	};
	return { ctx, state };
}

const args = (): Parameters<typeof createDraftTool.execute>[0] => ({
	to: ['alice@example.com'],
	subject: 'Q3',
	body: 'Hi Alice, ...'
});

const occupiedSnapshot = (): ComposeSnapshot => ({
	to: '',
	cc: '',
	bcc: '',
	subject: 'Existing draft',
	body: 'I was already typing this',
	htmlBody: '<p>I was already typing this</p>'
});

describe('create_draft confirmation flow', () => {
	it('returns "proposed" immediately when compose is closed (no confirm needed)', async () => {
		const { ctx, state } = fakeCtx({ compose: null });
		const result = await createDraftTool.execute(args(), ctx);
		expect(result.status).toBe('proposed');
		expect(state.requiresConfirms[0]).toBe(false);
	});

	it('returns "proposed" immediately when compose is open but empty', async () => {
		const empty: ComposeSnapshot = {
			to: '',
			cc: '',
			bcc: '',
			subject: '',
			body: '',
			htmlBody: ''
		};
		const { ctx, state } = fakeCtx({ compose: empty });
		const result = await createDraftTool.execute(args(), ctx);
		expect(result.status).toBe('proposed');
		expect(state.requiresConfirms[0]).toBe(false);
	});

	it('flags requiresConfirm and awaits the verdict when compose has content', async () => {
		const { ctx, state } = fakeCtx({ compose: occupiedSnapshot(), verdict: 'replaced' });
		const result = await createDraftTool.execute(args(), ctx);
		expect(state.requiresConfirms[0]).toBe(true);
		expect(result.status).toBe('replaced_existing_draft');
	});

	it('returns user_kept_current with a hint when the user keeps their draft', async () => {
		const { ctx } = fakeCtx({ compose: occupiedSnapshot(), verdict: 'kept' });
		const result = await createDraftTool.execute(args(), ctx);
		expect(result.status).toBe('user_kept_current');
		expect(result.hint).toContain('revise_draft');
	});

	it('returns user_dismissed when the user closes without picking', async () => {
		const { ctx } = fakeCtx({ compose: occupiedSnapshot(), verdict: 'dismissed' });
		const result = await createDraftTool.execute(args(), ctx);
		expect(result.status).toBe('user_dismissed');
	});

	it('treats a compose with only a subject as occupied', async () => {
		const onlySubject: ComposeSnapshot = {
			to: '',
			cc: '',
			bcc: '',
			subject: 'Halfway typed',
			body: '',
			htmlBody: ''
		};
		const { ctx, state } = fakeCtx({ compose: onlySubject, verdict: 'replaced' });
		await createDraftTool.execute(args(), ctx);
		expect(state.requiresConfirms[0]).toBe(true);
	});
});

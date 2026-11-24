import { describe, it, expect } from 'vitest';
import { reopenDraftTool } from './reopen_draft.js';
import { toolDefinitions } from '../registry.js';
import type { AgentContext } from '../types.js';

interface CtxState {
	latest: string | null;
	stalwartIds: Record<string, string | null>;
	reopenOutcome: { ok: true } | { ok: false; reason: 'not_found' | 'error' };
	reopenedWith: string[];
}

function fakeCtx(initial: Partial<CtxState> = {}): { ctx: AgentContext; state: CtxState } {
	const state: CtxState = {
		latest: null,
		stalwartIds: {},
		reopenOutcome: { ok: true },
		reopenedWith: [],
		...initial
	};
	const ctx: AgentContext = {
		proposeDraft: () => ({ id: 'unused' }),
		awaitDraftDecision: async () => 'dismissed' as const,
		readCompose: () => null,
		applyComposeRevision: () => false,
		announceRevision: () => ({ id: 'r0' }),
		findLatestReopenableDraft: () => state.latest,
		lookupStalwartDraftId: (pid) => state.stalwartIds[pid] ?? null,
		reopenStalwartDraft: async (sid) => {
			state.reopenedWith.push(sid);
			return state.reopenOutcome;
		}
	};
	return { ctx, state };
}

describe('reopen_draft execute', () => {
	it('reopens the latest reopenable draft when no ref is supplied', async () => {
		const { ctx, state } = fakeCtx({
			latest: 'p7',
			stalwartIds: { p7: 'stalwart-7' },
			reopenOutcome: { ok: true }
		});
		const result = await reopenDraftTool.execute({}, ctx);
		expect(result.status).toBe('reopened');
		expect(result.draft_ref).toBe('p7');
		expect(state.reopenedWith).toEqual(['stalwart-7']);
	});

	it('reopens the explicitly-referenced draft', async () => {
		const { ctx, state } = fakeCtx({
			latest: 'p9',
			stalwartIds: { p3: 'stalwart-3', p9: 'stalwart-9' },
			reopenOutcome: { ok: true }
		});
		const result = await reopenDraftTool.execute({ draft_ref: 'p3' }, ctx);
		expect(result.status).toBe('reopened');
		expect(result.draft_ref).toBe('p3');
		expect(state.reopenedWith).toEqual(['stalwart-3']);
	});

	it('returns not_found with a hint when there is nothing to reopen', async () => {
		const { ctx, state } = fakeCtx({ latest: null });
		const result = await reopenDraftTool.execute({}, ctx);
		expect(result.status).toBe('not_found');
		expect(result.hint).toMatch(/offer to create/i);
		expect(state.reopenedWith).toEqual([]);
	});

	it('returns not_found when the proposal has no stalwart id', async () => {
		const { ctx, state } = fakeCtx({
			latest: 'p1',
			stalwartIds: { p1: null }
		});
		const result = await reopenDraftTool.execute({ draft_ref: 'p1' }, ctx);
		expect(result.status).toBe('not_found');
		expect(state.reopenedWith).toEqual([]);
	});

	it('returns not_found when the Stalwart fetch reports gone', async () => {
		const { ctx } = fakeCtx({
			latest: 'p1',
			stalwartIds: { p1: 'stalwart-1' },
			reopenOutcome: { ok: false, reason: 'not_found' }
		});
		const result = await reopenDraftTool.execute({}, ctx);
		expect(result.status).toBe('not_found');
		expect(result.hint).toMatch(/deleted/i);
	});

	it('returns error on a transient Stalwart failure', async () => {
		const { ctx } = fakeCtx({
			latest: 'p1',
			stalwartIds: { p1: 'stalwart-1' },
			reopenOutcome: { ok: false, reason: 'error' }
		});
		const result = await reopenDraftTool.execute({}, ctx);
		expect(result.status).toBe('error');
		expect(result.error).toBeDefined();
	});
});

describe('toolDefinitions filter', () => {
	const namesOf = (defs: ReturnType<typeof toolDefinitions>) =>
		defs.map((d) => d.function.name).sort();

	// Always-available tools: every filter combo should include these.
	const ALWAYS = [
		'create_draft',
		'find_emails',
		'read_email',
		'start_reply',
		'list_events',
		'check_freebusy',
		'propose_event',
		'propose_event_update',
		'propose_event_cancel'
	].sort();

	it('compose closed + no reopenable → only the always-available set', () => {
		const names = namesOf(toolDefinitions({ composeOpen: false, hasReopenableDrafts: false }));
		expect(names).toEqual(ALWAYS);
	});

	it('compose closed + reopenable → adds reopen_draft', () => {
		const names = namesOf(toolDefinitions({ composeOpen: false, hasReopenableDrafts: true }));
		expect(names).toEqual([...ALWAYS, 'reopen_draft'].sort());
	});

	it('compose open → adds revise_draft (no reopen, even with reopenable)', () => {
		const names = namesOf(toolDefinitions({ composeOpen: true, hasReopenableDrafts: true }));
		expect(names).toEqual([...ALWAYS, 'revise_draft'].sort());
	});

	it('compose open + no reopenable → adds revise_draft', () => {
		const names = namesOf(toolDefinitions({ composeOpen: true, hasReopenableDrafts: false }));
		expect(names).toEqual([...ALWAYS, 'revise_draft'].sort());
	});
});

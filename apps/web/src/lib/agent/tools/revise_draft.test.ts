// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { reviseDraftTool, mergeBody } from './revise_draft.js';
import type { AgentContext, AnnouncedRevision, ComposeSnapshot } from '../types.js';

interface FakeCtxState {
	compose: ComposeSnapshot | null;
	patch: Parameters<AgentContext['applyComposeRevision']>[0] | null;
	announces: AnnouncedRevision[];
}

function fakeCtx(initial: ComposeSnapshot | null): {
	ctx: AgentContext;
	state: FakeCtxState;
} {
	const state: FakeCtxState = {
		compose: initial,
		patch: null,
		announces: []
	};
	const ctx: AgentContext = {
		proposeDraft: () => ({ id: 'unused' }),
		awaitDraftDecision: async () => 'dismissed' as const,
		readCompose: () => state.compose,
		applyComposeRevision: (patch) => {
			if (!state.compose) return false;
			state.patch = patch;
			// Mutate the snapshot so chained reads see the new state, mirroring
			// real compose store behaviour.
			if (patch.to !== undefined) state.compose.to = patch.to;
			if (patch.cc !== undefined) state.compose.cc = patch.cc;
			if (patch.bcc !== undefined) state.compose.bcc = patch.bcc;
			if (patch.subject !== undefined) state.compose.subject = patch.subject;
			if (patch.bodyText !== undefined) state.compose.body = patch.bodyText;
			if (patch.bodyHtml !== undefined) state.compose.htmlBody = patch.bodyHtml;
			return true;
		},
		announceRevision: (rev) => {
			state.announces.push(rev);
			return { id: `r${state.announces.length}` };
		},
		findLatestReopenableDraft: () => null,
		lookupStalwartDraftId: () => null,
		reopenStalwartDraft: async () => ({ ok: false, reason: 'error' })
	};
	return { ctx, state };
}

const baseSnapshot = (): ComposeSnapshot => ({
	to: 'a@b.com',
	cc: '',
	bcc: '',
	subject: 'Original',
	body: 'Hello there.',
	htmlBody: '<p>Hello there.</p>'
});

describe('revise_draft execute', () => {
	it('returns compose_closed when compose is not open', async () => {
		const { ctx, state } = fakeCtx(null);
		const r = await reviseDraftTool.execute({ subject: 'New' }, ctx);
		expect(r.status).toBe('compose_closed');
		expect(state.patch).toBeNull();
		expect(state.announces).toEqual([]);
	});

	it('returns no_changes when no fields are set', async () => {
		const { ctx, state } = fakeCtx(baseSnapshot());
		const r = await reviseDraftTool.execute({}, ctx);
		expect(r.status).toBe('no_changes');
		expect(state.patch).toBeNull();
	});

	it('applies subject-only revision and announces only that change', async () => {
		const { ctx, state } = fakeCtx(baseSnapshot());
		const r = await reviseDraftTool.execute({ subject: 'Renamed' }, ctx);
		expect(r.status).toBe('revised');
		expect(state.patch).toEqual({ subject: 'Renamed' });
		expect(state.announces).toHaveLength(1);
		expect(state.announces[0]).toEqual({ changedSubject: 'Renamed' });
	});

	it('replaces body and converts markdown to HTML', async () => {
		const { ctx, state } = fakeCtx(baseSnapshot());
		const r = await reviseDraftTool.execute(
			{ body: 'Hi **Alice**', body_modification: 'replace' },
			ctx
		);
		expect(r.status).toBe('revised');
		expect(state.patch?.bodyHtml).toContain('<strong>Alice</strong>');
		expect(state.patch?.bodyText).toBe('Hi Alice');
		expect(state.announces[0].bodyModification).toBe('replace');
	});

	it('appends to an existing body', async () => {
		const { ctx, state } = fakeCtx(baseSnapshot());
		await reviseDraftTool.execute({ body: 'PS one more thing.', body_modification: 'append' }, ctx);
		expect(state.patch?.bodyText).toContain('Hello there.');
		expect(state.patch?.bodyText).toContain('PS one more thing.');
		expect(state.patch?.bodyText?.indexOf('Hello there.')).toBeLessThan(
			state.patch!.bodyText!.indexOf('PS one more thing.')
		);
		expect(state.announces[0].bodyModification).toBe('append');
	});

	it('prepends to an existing body', async () => {
		const { ctx, state } = fakeCtx(baseSnapshot());
		await reviseDraftTool.execute(
			{ body: 'Quick note before everything else:', body_modification: 'prepend' },
			ctx
		);
		expect(state.patch?.bodyText?.indexOf('Quick note')).toBeLessThan(
			state.patch!.bodyText!.indexOf('Hello there.')
		);
		expect(state.announces[0].bodyModification).toBe('prepend');
	});

	it('collapses append to replace when existing body is empty', async () => {
		const snap = baseSnapshot();
		snap.body = '';
		snap.htmlBody = '';
		const { ctx, state } = fakeCtx(snap);
		await reviseDraftTool.execute({ body: 'New', body_modification: 'append' }, ctx);
		expect(state.patch?.bodyText).toBe('New');
		expect(state.announces[0].bodyModification).toBe('replace');
	});

	it('updates recipients (joined for compose) and announces the array form', async () => {
		const { ctx, state } = fakeCtx(baseSnapshot());
		await reviseDraftTool.execute({ to: ['x@y.com', 'z@y.com'] }, ctx);
		expect(state.patch?.to).toBe('x@y.com, z@y.com');
		expect(state.announces[0].changedTo).toEqual(['x@y.com', 'z@y.com']);
	});
});

describe('mergeBody', () => {
	it('replace returns the new content for both forms', () => {
		const r = mergeBody({ body: 'old', htmlBody: '<p>old</p>' }, 'new', 'replace');
		expect(r.newText).toBe('new');
		expect(r.newHtml).toContain('new');
		expect(r.effectiveMod).toBe('replace');
	});

	it('append concatenates with separator', () => {
		const r = mergeBody({ body: 'old', htmlBody: '<p>old</p>' }, 'new', 'append');
		expect(r.newText.startsWith('old')).toBe(true);
		expect(r.newText).toContain('new');
	});

	it('whitespace-only existing body collapses to replace', () => {
		const r = mergeBody({ body: '   \n  ', htmlBody: '' }, 'fresh', 'append');
		expect(r.effectiveMod).toBe('replace');
		expect(r.newText).toBe('fresh');
	});
});

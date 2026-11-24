import { describe, it, expect, vi } from 'vitest';
import { normalizePatch, patchIsEmpty, proposeEventUpdateTool } from './propose_event_update.js';
import type { AgentContext, EventSummary, EventUpdatePatch } from '../types.js';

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

const sample: EventSummary = {
	id: 'e-1',
	title: 'Standup',
	start: '2026-05-22T09:00:00Z',
	end: '2026-05-22T09:15:00Z',
	attendees: []
};

describe('proposeEventUpdateTool', () => {
	it('proposes, waits, returns updated on commit', async () => {
		const propose = vi.fn(
			(_eventId: string, _summary: { title: string; start: string }, _patch: EventUpdatePatch) => ({
				id: 'p1'
			})
		);
		const c = ctx({
			listEvents: async () => [sample],
			proposeEventUpdate: propose,
			awaitEventDecision: async () => 'committed' as const
		});
		const result = await proposeEventUpdateTool.execute({ event_id: 'e-1', title: 'New title' }, c);
		expect(result.status).toBe('updated');
		expect(propose).toHaveBeenCalledTimes(1);
		const [eid, summary, patch] = propose.mock.calls[0];
		expect(eid).toBe('e-1');
		expect(summary).toEqual({ title: 'Standup', start: '2026-05-22T09:00:00Z' });
		expect(patch.title).toBe('New title');
	});

	it('returns not_found when listEvents has no match', async () => {
		const c = ctx({
			listEvents: async () => [],
			proposeEventUpdate: () => ({ id: 'p1' }),
			awaitEventDecision: async () => 'committed' as const
		});
		const result = await proposeEventUpdateTool.execute({ event_id: 'missing', title: 'New' }, c);
		expect(result.status).toBe('not_found');
	});

	it('returns declined when user discards', async () => {
		const c = ctx({
			listEvents: async () => [sample],
			proposeEventUpdate: () => ({ id: 'p1' }),
			awaitEventDecision: async () => 'discarded' as const
		});
		const result = await proposeEventUpdateTool.execute({ event_id: 'e-1', title: 'x' }, c);
		expect(result.status).toBe('declined');
	});

	it('returns unavailable when tooling missing', async () => {
		const result = await proposeEventUpdateTool.execute({ event_id: 'e-1', title: 'x' }, ctx());
		expect(result.status).toBe('unavailable');
	});

	it('throws when no fields would change', async () => {
		const c = ctx({
			listEvents: async () => [sample],
			proposeEventUpdate: () => ({ id: 'p1' }),
			awaitEventDecision: async () => 'committed' as const
		});
		await expect(proposeEventUpdateTool.execute({ event_id: 'e-1' }, c)).rejects.toThrow(
			/at least one field/
		);
	});

	it('throws on inconsistent start/end pair in the patch', async () => {
		const c = ctx({
			listEvents: async () => [sample],
			proposeEventUpdate: () => ({ id: 'p1' }),
			awaitEventDecision: async () => 'committed' as const
		});
		await expect(
			proposeEventUpdateTool.execute(
				{
					event_id: 'e-1',
					start: '2026-05-22T10:00:00Z',
					end: '2026-05-22T09:00:00Z'
				},
				c
			)
		).rejects.toThrow(/after/);
	});

	it('throws on empty event_id', async () => {
		const c = ctx({
			listEvents: async () => [sample],
			proposeEventUpdate: () => ({ id: 'p1' }),
			awaitEventDecision: async () => 'committed' as const
		});
		await expect(
			proposeEventUpdateTool.execute({ event_id: '   ', title: 'x' }, c)
		).rejects.toThrow(/event_id/);
	});
});

describe('normalizePatch + patchIsEmpty', () => {
	it('keeps only the fields actually provided', () => {
		const p = normalizePatch({ event_id: 'e-1', title: 'x' });
		expect(p).toEqual({ title: 'x' });
		expect(patchIsEmpty(p)).toBe(false);
	});

	it('returns empty when nothing changes', () => {
		const p = normalizePatch({ event_id: 'e-1' });
		expect(patchIsEmpty(p)).toBe(true);
	});

	it('rejects bad timestamps', () => {
		expect(() => normalizePatch({ event_id: 'e-1', start: 'no' })).toThrow(/ISO/);
	});

	it('overwrites attendees as a full list', () => {
		const p = normalizePatch({
			event_id: 'e-1',
			attendees: [' alice@x.com ', '', 'bob@x.com']
		});
		expect(p.attendees).toEqual(['alice@x.com', 'bob@x.com']);
	});
});

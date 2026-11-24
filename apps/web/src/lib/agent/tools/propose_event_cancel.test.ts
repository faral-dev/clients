import { describe, it, expect, vi } from 'vitest';
import { proposeEventCancelTool } from './propose_event_cancel.js';
import type { AgentContext, EventSummary } from '../types.js';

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

describe('proposeEventCancelTool', () => {
	it('proposes and returns cancelled on commit', async () => {
		const propose = vi.fn((_eventId: string, _summary: { title: string; start: string }) => ({
			id: 'p1'
		}));
		const c = ctx({
			listEvents: async () => [sample],
			proposeEventCancel: propose,
			awaitEventDecision: async () => 'committed' as const
		});
		const result = await proposeEventCancelTool.execute({ event_id: 'e-1' }, c);
		expect(result.status).toBe('cancelled');
		const [eid, summary] = propose.mock.calls[0];
		expect(eid).toBe('e-1');
		expect(summary.title).toBe('Standup');
	});

	it('returns kept when user discards', async () => {
		const c = ctx({
			listEvents: async () => [sample],
			proposeEventCancel: () => ({ id: 'p1' }),
			awaitEventDecision: async () => 'discarded' as const
		});
		const result = await proposeEventCancelTool.execute({ event_id: 'e-1' }, c);
		expect(result.status).toBe('kept');
	});

	it('returns dismissed on dismissal', async () => {
		const c = ctx({
			listEvents: async () => [sample],
			proposeEventCancel: () => ({ id: 'p1' }),
			awaitEventDecision: async () => 'dismissed' as const
		});
		const result = await proposeEventCancelTool.execute({ event_id: 'e-1' }, c);
		expect(result.status).toBe('dismissed');
	});

	it('returns not_found when event cannot be resolved', async () => {
		const c = ctx({
			listEvents: async () => [],
			proposeEventCancel: () => ({ id: 'p1' }),
			awaitEventDecision: async () => 'committed' as const
		});
		const result = await proposeEventCancelTool.execute({ event_id: 'gone' }, c);
		expect(result.status).toBe('not_found');
	});

	it('returns unavailable when tooling missing', async () => {
		const result = await proposeEventCancelTool.execute({ event_id: 'e-1' }, ctx());
		expect(result.status).toBe('unavailable');
	});

	it('throws on empty event_id', async () => {
		const c = ctx({
			listEvents: async () => [sample],
			proposeEventCancel: () => ({ id: 'p1' }),
			awaitEventDecision: async () => 'committed' as const
		});
		await expect(proposeEventCancelTool.execute({ event_id: '   ' }, c)).rejects.toThrow(
			/event_id/
		);
	});
});

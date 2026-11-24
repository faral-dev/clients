import { describe, it, expect, vi } from 'vitest';
import { findConflicts, normalizeProposal, proposeEventTool } from './propose_event.js';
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

const evt = (overrides: Partial<EventSummary> = {}): EventSummary => ({
	id: 'e-1',
	title: 'Existing',
	start: '2026-05-22T09:00:00Z',
	end: '2026-05-22T10:00:00Z',
	attendees: [],
	...overrides
});

const goodArgs = {
	title: 'Sync with Alice',
	start: '2026-05-22T14:00:00Z',
	end: '2026-05-22T14:30:00Z'
};

describe('proposeEventTool', () => {
	it('proposes, waits for the user, returns created on commit', async () => {
		const propose = vi.fn(() => ({ id: 'p1' }));
		const await_ = vi.fn(async () => 'committed' as const);
		const c = ctx({
			listEvents: async () => [],
			proposeEventCreate: propose,
			awaitEventDecision: await_
		});
		const result = await proposeEventTool.execute(goodArgs, c);
		expect(result.status).toBe('created');
		expect(propose).toHaveBeenCalledTimes(1);
		expect(await_).toHaveBeenCalledWith('p1');
	});

	it('surfaces conflicts when the proposed window overlaps existing events', async () => {
		const c = ctx({
			listEvents: async () => [
				evt({ id: 'a', start: '2026-05-22T14:15:00Z', end: '2026-05-22T15:00:00Z' })
			],
			proposeEventCreate: () => ({ id: 'p1' }),
			awaitEventDecision: async () => 'committed' as const
		});
		const result = await proposeEventTool.execute(goodArgs, c);
		expect(result.status).toBe('created');
		if (result.status !== 'created') throw new Error('unreachable');
		expect(result.conflicts).toHaveLength(1);
		expect(result.conflicts[0].id).toBe('a');
	});

	it('still proposes when listEvents fails (conflict-check is non-fatal)', async () => {
		const c = ctx({
			listEvents: async () => {
				throw new Error('boom');
			},
			proposeEventCreate: () => ({ id: 'p1' }),
			awaitEventDecision: async () => 'committed' as const
		});
		const result = await proposeEventTool.execute(goodArgs, c);
		expect(result.status).toBe('created');
	});

	it('returns declined when the user discards', async () => {
		const c = ctx({
			listEvents: async () => [],
			proposeEventCreate: () => ({ id: 'p1' }),
			awaitEventDecision: async () => 'discarded' as const
		});
		const result = await proposeEventTool.execute(goodArgs, c);
		expect(result.status).toBe('declined');
	});

	it('returns dismissed when the proposal is dropped without decision', async () => {
		const c = ctx({
			listEvents: async () => [],
			proposeEventCreate: () => ({ id: 'p1' }),
			awaitEventDecision: async () => 'dismissed' as const
		});
		const result = await proposeEventTool.execute(goodArgs, c);
		expect(result.status).toBe('dismissed');
	});

	it('returns unavailable when tooling is not wired', async () => {
		const result = await proposeEventTool.execute(goodArgs, ctx());
		expect(result.status).toBe('unavailable');
	});

	it('throws on missing title', async () => {
		const c = ctx({
			proposeEventCreate: () => ({ id: 'p1' }),
			awaitEventDecision: async () => 'committed' as const
		});
		await expect(proposeEventTool.execute({ ...goodArgs, title: '   ' }, c)).rejects.toThrow(
			/title/
		);
	});

	it('throws when end is not after start', async () => {
		const c = ctx({
			proposeEventCreate: () => ({ id: 'p1' }),
			awaitEventDecision: async () => 'committed' as const
		});
		await expect(proposeEventTool.execute({ ...goodArgs, end: goodArgs.start }, c)).rejects.toThrow(
			/after/
		);
	});
});

describe('normalizeProposal', () => {
	it('trims title / location / description', () => {
		const p = normalizeProposal({
			title: '  meeting  ',
			start: '2026-05-22T09:00:00Z',
			end: '2026-05-22T10:00:00Z',
			location: '  room 3  ',
			description: '  agenda  '
		});
		expect(p.title).toBe('meeting');
		expect(p.location).toBe('room 3');
		expect(p.description).toBe('agenda');
	});

	it('drops empty/non-string attendees', () => {
		const p = normalizeProposal({
			title: 'x',
			start: '2026-05-22T09:00:00Z',
			end: '2026-05-22T10:00:00Z',
			attendees: ['alice@x', '', 42, '  bob@x  ', null]
		});
		expect(p.attendees).toEqual(['alice@x', 'bob@x']);
	});

	it('rejects bad timestamps', () => {
		expect(() =>
			normalizeProposal({
				title: 'x',
				start: 'invalid',
				end: '2026-05-22T10:00:00Z'
			})
		).toThrow(/ISO/);
	});
});

describe('findConflicts', () => {
	const W = (s: string, e: string) => evt({ start: s, end: e, id: `${s}-${e}` });

	it('flags overlapping events', () => {
		const conflicts = findConflicts(
			[W('2026-05-22T09:00:00Z', '2026-05-22T10:00:00Z')],
			'2026-05-22T09:30:00Z',
			'2026-05-22T10:30:00Z'
		);
		expect(conflicts).toHaveLength(1);
	});

	it('does NOT flag back-to-back meetings (half-open intervals)', () => {
		const conflicts = findConflicts(
			[W('2026-05-22T09:00:00Z', '2026-05-22T09:30:00Z')],
			'2026-05-22T09:30:00Z',
			'2026-05-22T10:00:00Z'
		);
		expect(conflicts).toHaveLength(0);
	});

	it('flags fully-contained events', () => {
		const conflicts = findConflicts(
			[W('2026-05-22T09:10:00Z', '2026-05-22T09:20:00Z')],
			'2026-05-22T09:00:00Z',
			'2026-05-22T10:00:00Z'
		);
		expect(conflicts).toHaveLength(1);
	});

	it('flags containing events', () => {
		const conflicts = findConflicts(
			[W('2026-05-22T08:00:00Z', '2026-05-22T11:00:00Z')],
			'2026-05-22T09:00:00Z',
			'2026-05-22T10:00:00Z'
		);
		expect(conflicts).toHaveLength(1);
	});

	it('skips events with malformed timestamps', () => {
		const bad: EventSummary = {
			id: 'bad',
			title: 'bad',
			start: 'not-a-date',
			end: 'not-a-date',
			attendees: []
		};
		const conflicts = findConflicts([bad], '2026-05-22T09:00:00Z', '2026-05-22T10:00:00Z');
		expect(conflicts).toHaveLength(0);
	});
});

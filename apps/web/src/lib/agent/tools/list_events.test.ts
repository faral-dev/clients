import { describe, it, expect, vi } from 'vitest';
import { LIST_EVENTS_MAX_RESULTS, listEventsTool, normalizeISO } from './list_events.js';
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
	title: 'Standup',
	start: '2026-05-22T09:00:00Z',
	end: '2026-05-22T09:15:00Z',
	attendees: [],
	...overrides
});

describe('listEventsTool', () => {
	it('returns events in range from the store', async () => {
		const c = ctx({ listEvents: async () => [evt({ id: 'a' }), evt({ id: 'b' })] });
		const result = await listEventsTool.execute(
			{ from: '2026-05-22T00:00:00Z', to: '2026-05-23T00:00:00Z' },
			c
		);
		expect(result.status).toBe('ok');
		expect(result.events).toHaveLength(2);
		expect(result.truncated).toBe(false);
	});

	it('passes calendar_id through when provided', async () => {
		const listEvents = vi.fn(async () => []);
		const c = ctx({ listEvents });
		await listEventsTool.execute(
			{ from: '2026-05-22T00:00:00Z', to: '2026-05-23T00:00:00Z', calendar_id: 'cal-work' },
			c
		);
		expect(listEvents).toHaveBeenCalledWith(
			'2026-05-22T00:00:00Z',
			'2026-05-23T00:00:00Z',
			'cal-work'
		);
	});

	it('returns unavailable when ctx.listEvents is not wired', async () => {
		const result = await listEventsTool.execute(
			{ from: '2026-05-22T00:00:00Z', to: '2026-05-23T00:00:00Z' },
			ctx()
		);
		expect(result.status).toBe('unavailable');
		expect(result.events).toEqual([]);
	});

	it('throws when `to` is not after `from`', async () => {
		const c = ctx({ listEvents: async () => [] });
		await expect(
			listEventsTool.execute({ from: '2026-05-22T00:00:00Z', to: '2026-05-22T00:00:00Z' }, c)
		).rejects.toThrow(/after/);
		await expect(
			listEventsTool.execute({ from: '2026-05-23T00:00:00Z', to: '2026-05-22T00:00:00Z' }, c)
		).rejects.toThrow(/after/);
	});

	it('throws on malformed dates', async () => {
		const c = ctx({ listEvents: async () => [] });
		await expect(
			listEventsTool.execute({ from: 'not-a-date', to: '2026-05-22T00:00:00Z' }, c)
		).rejects.toThrow(/ISO 8601/);
	});

	it('throws on missing arguments', async () => {
		const c = ctx({ listEvents: async () => [] });
		await expect(
			listEventsTool.execute({ from: '', to: '2026-05-22T00:00:00Z' }, c)
		).rejects.toThrow(/empty/);
	});

	it('truncates oversize results and surfaces a hint', async () => {
		const many: EventSummary[] = [];
		for (let i = 0; i < LIST_EVENTS_MAX_RESULTS + 5; i++) {
			many.push(evt({ id: `e-${i}` }));
		}
		const c = ctx({ listEvents: async () => many });
		const result = await listEventsTool.execute(
			{ from: '2026-05-22T00:00:00Z', to: '2026-06-22T00:00:00Z' },
			c
		);
		expect(result.truncated).toBe(true);
		expect(result.events).toHaveLength(LIST_EVENTS_MAX_RESULTS);
		expect(result.hint).toContain(String(many.length));
	});
});

describe('normalizeISO', () => {
	it('trims and returns valid ISO', () => {
		expect(normalizeISO('  2026-05-22T00:00:00Z  ', 'from')).toBe('2026-05-22T00:00:00Z');
	});
	it('rejects non-strings', () => {
		expect(() => normalizeISO(42, 'from')).toThrow(/string/);
	});
	it('rejects empty strings', () => {
		expect(() => normalizeISO('  ', 'from')).toThrow(/empty/);
	});
	it('rejects unparseable values', () => {
		expect(() => normalizeISO('nope', 'from')).toThrow(/ISO/);
	});
});

import { describe, it, expect } from 'vitest';
import {
	captureStalwartDraftId,
	findLatestReopenableProposalId,
	hasReopenableDrafts,
	lookupStalwartDraftId,
	type ProposedDraft
} from './agent.svelte.js';

const baseDraft = (overrides: Partial<Extract<ProposedDraft, { kind: 'create' }>> = {}) => ({
	kind: 'create' as const,
	id: 'p1',
	turnIndex: 1,
	draft: { to: [], subject: 's', body: 'b' },
	openedInCompose: true,
	discarded: false,
	requiresConfirm: false,
	...overrides
});

describe('captureStalwartDraftId', () => {
	const NOW = 1_000_000;
	const proposal = baseDraft();

	it('stamps the draft id when within the window and mode is new', () => {
		const result = captureStalwartDraftId({
			now: NOW,
			composeDraftId: 'd-123',
			composeMode: 'new',
			marker: { proposalId: 'p1', openedAt: NOW - 5_000 },
			drafts: [proposal]
		});
		expect(result).not.toBeNull();
		expect(result!.clearMarker).toBe(true);
		const updated = result!.drafts[0] as Extract<ProposedDraft, { kind: 'create' }>;
		expect(updated.stalwartDraftId).toBe('d-123');
	});

	it('clears the marker when the watch window has elapsed', () => {
		const result = captureStalwartDraftId({
			now: NOW,
			composeDraftId: 'd-late',
			composeMode: 'new',
			marker: { proposalId: 'p1', openedAt: NOW - 60_000 }, // outside default 30s
			drafts: [proposal]
		});
		// Marker timed out → return signals "clear marker, no draft change"
		expect(result).not.toBeNull();
		expect(result!.clearMarker).toBe(true);
		const unchanged = result!.drafts[0] as Extract<ProposedDraft, { kind: 'create' }>;
		expect(unchanged.stalwartDraftId).toBeUndefined();
	});

	it('ignores compose modes other than "new" (reply / forward / draft-reopen)', () => {
		const result = captureStalwartDraftId({
			now: NOW,
			composeDraftId: 'd-reply',
			composeMode: 'reply',
			marker: { proposalId: 'p1', openedAt: NOW - 5_000 },
			drafts: [proposal]
		});
		expect(result).toBeNull();
	});

	it('ignores when no marker is set', () => {
		const result = captureStalwartDraftId({
			now: NOW,
			composeDraftId: 'd-stray',
			composeMode: 'new',
			marker: null,
			drafts: [proposal]
		});
		expect(result).toBeNull();
	});

	it('ignores when composeDraftId is null (compose has no Stalwart id yet)', () => {
		const result = captureStalwartDraftId({
			now: NOW,
			composeDraftId: null,
			composeMode: 'new',
			marker: { proposalId: 'p1', openedAt: NOW - 5_000 },
			drafts: [proposal]
		});
		expect(result).toBeNull();
	});

	it('does not overwrite an existing stalwartDraftId', () => {
		const result = captureStalwartDraftId({
			now: NOW,
			composeDraftId: 'd-new',
			composeMode: 'new',
			marker: { proposalId: 'p1', openedAt: NOW - 5_000 },
			drafts: [baseDraft({ stalwartDraftId: 'd-original' })]
		});
		expect(result).toBeNull();
	});

	it('only writes to the proposal the marker points at', () => {
		const result = captureStalwartDraftId({
			now: NOW,
			composeDraftId: 'd-9',
			composeMode: 'new',
			marker: { proposalId: 'p2', openedAt: NOW - 1_000 },
			drafts: [baseDraft({ id: 'p1' }), baseDraft({ id: 'p2' }), baseDraft({ id: 'p3' })]
		});
		expect(result).not.toBeNull();
		const ds = result!.drafts as Extract<ProposedDraft, { kind: 'create' }>[];
		expect(ds.find((d) => d.id === 'p1')!.stalwartDraftId).toBeUndefined();
		expect(ds.find((d) => d.id === 'p2')!.stalwartDraftId).toBe('d-9');
		expect(ds.find((d) => d.id === 'p3')!.stalwartDraftId).toBeUndefined();
	});

	it('does not stamp when the marker points at a discarded proposal (still ok to write — discard is independent)', () => {
		// Discard is a UI signal, not a "don't stamp" signal — the id is
		// still useful for reopening if the user changes their mind.
		const result = captureStalwartDraftId({
			now: NOW,
			composeDraftId: 'd-1',
			composeMode: 'new',
			marker: { proposalId: 'p1', openedAt: NOW - 1_000 },
			drafts: [baseDraft({ discarded: true })]
		});
		expect(result).not.toBeNull();
		const updated = result!.drafts[0] as Extract<ProposedDraft, { kind: 'create' }>;
		expect(updated.stalwartDraftId).toBe('d-1');
	});

	it('respects a custom watch window', () => {
		const insideShortWindow = captureStalwartDraftId({
			now: NOW,
			composeDraftId: 'd',
			composeMode: 'new',
			marker: { proposalId: 'p1', openedAt: NOW - 500 },
			drafts: [proposal],
			windowMs: 1_000
		});
		expect(insideShortWindow!.clearMarker).toBe(true);
		const stamped = insideShortWindow!.drafts[0] as Extract<ProposedDraft, { kind: 'create' }>;
		expect(stamped.stalwartDraftId).toBe('d');

		const outsideShortWindow = captureStalwartDraftId({
			now: NOW,
			composeDraftId: 'd',
			composeMode: 'new',
			marker: { proposalId: 'p1', openedAt: NOW - 1_500 },
			drafts: [proposal],
			windowMs: 1_000
		});
		// Timed out: returns clearMarker but drafts unchanged.
		expect(outsideShortWindow!.clearMarker).toBe(true);
		const unchanged = outsideShortWindow!.drafts[0] as Extract<ProposedDraft, { kind: 'create' }>;
		expect(unchanged.stalwartDraftId).toBeUndefined();
	});
});

describe('findLatestReopenableProposalId / hasReopenableDrafts', () => {
	const create = (
		id: string,
		turnIndex: number,
		extras: Partial<Extract<ProposedDraft, { kind: 'create' }>> = {}
	): ProposedDraft => ({
		kind: 'create',
		id,
		turnIndex,
		draft: { to: [], subject: 's', body: 'b' },
		openedInCompose: true,
		discarded: false,
		requiresConfirm: false,
		...extras
	});

	it('returns null on a null conversation', () => {
		expect(findLatestReopenableProposalId(null)).toBeNull();
		expect(hasReopenableDrafts(null)).toBe(false);
	});

	it('returns null when no create proposal carries a stalwart id', () => {
		const conv = { drafts: [create('p1', 1), create('p2', 3)] };
		expect(findLatestReopenableProposalId(conv)).toBeNull();
		expect(hasReopenableDrafts(conv)).toBe(false);
	});

	it('skips discarded proposals', () => {
		const conv = {
			drafts: [
				create('p1', 1, { stalwartDraftId: 'a', discarded: true }),
				create('p2', 5, { stalwartDraftId: 'b' })
			]
		};
		expect(findLatestReopenableProposalId(conv)).toBe('p2');
	});

	it('picks the highest turnIndex when multiple are reopenable', () => {
		const conv = {
			drafts: [
				create('p1', 2, { stalwartDraftId: 'a' }),
				create('p2', 7, { stalwartDraftId: 'b' }),
				create('p3', 4, { stalwartDraftId: 'c' })
			]
		};
		expect(findLatestReopenableProposalId(conv)).toBe('p2');
	});

	it('hasReopenableDrafts mirrors the find function', () => {
		const empty = { drafts: [create('p1', 1)] };
		const populated = { drafts: [create('p1', 1, { stalwartDraftId: 'x' })] };
		expect(hasReopenableDrafts(empty)).toBe(false);
		expect(hasReopenableDrafts(populated)).toBe(true);
	});
});

describe('lookupStalwartDraftId', () => {
	const create = (id: string, stalwartDraftId?: string): ProposedDraft => ({
		kind: 'create',
		id,
		turnIndex: 0,
		draft: { to: [], subject: 's', body: 'b' },
		openedInCompose: true,
		discarded: false,
		requiresConfirm: false,
		stalwartDraftId
	});

	it('returns null on a null conversation', () => {
		expect(lookupStalwartDraftId(null, 'p1')).toBeNull();
	});

	it('returns null when the id is unknown', () => {
		const conv = { drafts: [create('p1', 'x')] };
		expect(lookupStalwartDraftId(conv, 'pZ')).toBeNull();
	});

	it('returns the stamped id when found', () => {
		const conv = { drafts: [create('p1', 'stalwart-9')] };
		expect(lookupStalwartDraftId(conv, 'p1')).toBe('stalwart-9');
	});

	it('returns null when the proposal carries no stalwart id', () => {
		const conv = { drafts: [create('p1')] };
		expect(lookupStalwartDraftId(conv, 'p1')).toBeNull();
	});
});

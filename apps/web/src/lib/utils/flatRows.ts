import type { Email, ThreadGroup } from '$lib/api/types.js';

export type FlatRow =
	| { kind: 'thread-header'; group: ThreadGroup; threadIndex: number }
	| { kind: 'sub-row'; email: Email; group: ThreadGroup; threadIndex: number; emailIndex: number }
	| { kind: 'show-more'; group: ThreadGroup; threadIndex: number; hiddenCount: number };

const MAX_VISIBLE = 5;

/**
 * Build a flat list of rows from thread groups, interleaving sub-rows for expanded threads.
 * Sub-rows are sorted newest-first (descending) to match the thread header convention.
 * When currentMailboxId is provided, sub-rows are filtered to only emails in that mailbox.
 * When fullyExpandedIds is provided, threads in the set show all sub-rows; others are capped at MAX_VISIBLE.
 */
export function buildFlatRows(
	threads: ThreadGroup[],
	expandedThreadIds: Set<string>,
	currentMailboxId?: string | null,
	fullyExpandedIds?: Set<string>
): FlatRow[] {
	const rows: FlatRow[] = [];
	for (let i = 0; i < threads.length; i++) {
		const group = threads[i];
		rows.push({ kind: 'thread-header', group, threadIndex: i });

		if (expandedThreadIds.has(group.threadId) && group.messageCount > 1) {
			// Filter to current mailbox if provided (thread data can include cross-mailbox emails)
			let eligible = group.emails;
			if (currentMailboxId) {
				eligible = eligible.filter((e) => e.mailboxIds[currentMailboxId]);
			}
			// Skip sub-rows when only 1 or fewer emails are in the current mailbox
			if (eligible.length <= 1) continue;
			// Sort newest-first (descending)
			const sorted = [...eligible].sort(
				(a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
			);
			const limit = fullyExpandedIds?.has(group.threadId)
				? sorted.length
				: Math.min(sorted.length, MAX_VISIBLE);
			for (let j = 0; j < limit; j++) {
				rows.push({ kind: 'sub-row', email: sorted[j], group, threadIndex: i, emailIndex: j });
			}
			if (sorted.length > limit) {
				rows.push({ kind: 'show-more', group, threadIndex: i, hiddenCount: sorted.length - limit });
			}
		}
	}
	return rows;
}

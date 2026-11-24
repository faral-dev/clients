import { describe, expect, it } from 'vitest';
import type { Email, ThreadGroup } from '$lib/api/types.js';
import { buildFlatRows } from './flatRows.js';

// The mail list is one flat, keyboard-navigable list: a header row per thread, plus sub-rows for
// an expanded thread (capped at five unless fully expanded, then a "show more" row).

function mail(id: string, minute: number, mailbox = 'inbox'): Email {
	return {
		id,
		threadId: 't',
		mailboxIds: { [mailbox]: true },
		receivedAt: new Date(Date.UTC(2026, 4, 1, 10, minute)).toISOString()
	} as Email;
}

function thread(threadId: string, emails: Email[]): ThreadGroup {
	return {
		threadId,
		emails,
		latestEmail: emails[0],
		messageCount: emails.length,
		hasUnread: false,
		hasFlagged: false
	};
}

const describeRows = (rows: ReturnType<typeof buildFlatRows>) =>
	rows.map((r) =>
		r.kind === 'thread-header'
			? `H:${r.group.threadId}@${r.threadIndex}`
			: r.kind === 'sub-row'
				? `S:${r.email.id}@${r.threadIndex}.${r.emailIndex}`
				: `M:${r.group.threadId}+${r.hiddenCount}`
	);

describe('buildFlatRows', () => {
	it('collapsed threads are one header row each', () => {
		const rows = buildFlatRows(
			[thread('a', [mail('a1', 1), mail('a2', 2)]), thread('b', [mail('b1', 3)])],
			new Set()
		);
		expect(describeRows(rows)).toEqual(['H:a@0', 'H:b@1']);
	});

	it('an expanded thread lists its messages newest first under its header', () => {
		const rows = buildFlatRows(
			[thread('a', [mail('a1', 1), mail('a3', 3), mail('a2', 2)]), thread('b', [mail('b1', 4)])],
			new Set(['a'])
		);
		expect(describeRows(rows)).toEqual(['H:a@0', 'S:a3@0.0', 'S:a2@0.1', 'S:a1@0.2', 'H:b@1']);
	});

	it('a single-message thread has nothing to expand', () => {
		const rows = buildFlatRows([thread('a', [mail('a1', 1)])], new Set(['a']));
		expect(describeRows(rows)).toEqual(['H:a@0']);
	});

	it('only messages in the open folder become sub-rows', () => {
		const t = thread('a', [mail('a1', 1), mail('a-sent', 2, 'sent'), mail('a2', 3)]);
		expect(describeRows(buildFlatRows([t], new Set(['a']), 'inbox'))).toEqual([
			'H:a@0',
			'S:a2@0.0',
			'S:a1@0.1'
		]);
		// With just one message left in this folder there is nothing to expand.
		const lone = thread('b', [mail('b1', 1), mail('b-sent', 2, 'sent')]);
		expect(describeRows(buildFlatRows([lone], new Set(['b']), 'inbox'))).toEqual(['H:b@0']);
		// No folder given: everything in the thread is listed.
		expect(buildFlatRows([t], new Set(['a']), null)).toHaveLength(4);
	});

	it('caps a long thread at five rows plus "show more", unless fully expanded', () => {
		const emails = Array.from({ length: 8 }, (_, i) => mail(`m${i}`, i));
		const t = thread('a', emails);

		const capped = describeRows(buildFlatRows([t], new Set(['a'])));
		expect(capped).toEqual([
			'H:a@0',
			'S:m7@0.0',
			'S:m6@0.1',
			'S:m5@0.2',
			'S:m4@0.3',
			'S:m3@0.4',
			'M:a+3'
		]);

		const full = buildFlatRows([t], new Set(['a']), undefined, new Set(['a']));
		expect(full.filter((r) => r.kind === 'sub-row')).toHaveLength(8);
		expect(full.some((r) => r.kind === 'show-more')).toBe(false);
	});

	it('does not reorder the caller’s thread array', () => {
		const emails = [mail('a1', 1), mail('a2', 2)];
		buildFlatRows([thread('a', emails)], new Set(['a']));
		expect(emails.map((e) => e.id)).toEqual(['a1', 'a2']);
	});
});

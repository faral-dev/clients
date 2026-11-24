import { describe, expect, it, vi } from 'vitest';
import { FeedAccountMismatchError, feedMatchesAccount, mailIndexPages } from './mail-feed.js';
import { accountOfMailIndex, baseIndexName, mailIndexName } from './protocol.js';
import type { Email } from '$lib/api/types.js';

const emails = (n: number, prefix = 'e') =>
	Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}` }) as Email);

async function collect(pages: AsyncIterable<{ emails: Email[] }>): Promise<string[]> {
	const ids: string[] = [];
	for await (const page of pages) ids.push(...page.emails.map((e) => e.id));
	return ids;
}

describe('feedMatchesAccount', () => {
	it.each([
		// The user's own mailbox: the current API sends '', an older one sends nothing.
		[null, '', true],
		[null, undefined, true],
		[null, 'res-1', false],
		// Another mailbox: only an exact echo will do; an older API never sends one.
		['res-1', 'res-1', true],
		['res-1', undefined, false],
		['res-1', '', false],
		['res-1', 'res-2', false]
	])('account %s with marker %s → %s', (account, marker, expected) => {
		expect(feedMatchesAccount(marker, account)).toBe(expected);
	});
});

describe('mailIndexPages', () => {
	it('pages through one account until a short page, asking for that account every time', async () => {
		const fetchPage = vi
			.fn()
			.mockResolvedValueOnce({
				emails: emails(25),
				total: 0,
				position: 0,
				accountResourceId: 'res-1'
			})
			.mockResolvedValueOnce({
				emails: emails(3, 'x'),
				total: 0,
				position: 25,
				accountResourceId: 'res-1'
			});

		const ids = await collect(mailIndexPages('res-1', fetchPage));

		expect(ids).toHaveLength(28);
		expect(fetchPage.mock.calls).toEqual([
			['res-1', 0, 25],
			['res-1', 25, 25]
		]);
	});

	it('ends at once, without retrying, when a page is for another account', async () => {
		const fetchPage = vi
			.fn()
			.mockResolvedValue({ emails: emails(25), total: 0, position: 0, accountResourceId: '' });
		const onSkip = vi.fn();

		await expect(collect(mailIndexPages('res-1', fetchPage, onSkip))).rejects.toBeInstanceOf(
			FeedAccountMismatchError
		);
		expect(fetchPage).toHaveBeenCalledTimes(1);
		expect(onSkip).not.toHaveBeenCalled();
	});

	it('refuses a shared feed from an API that does not echo the account', async () => {
		const fetchPage = vi.fn().mockResolvedValue({ emails: emails(2), total: 0, position: 0 });
		await expect(collect(mailIndexPages('res-1', fetchPage))).rejects.toThrow(/unavailable/);
	});

	it('accepts the user’s own feed from an API that does not echo the account', async () => {
		const fetchPage = vi.fn().mockResolvedValue({ emails: emails(2), total: 0, position: 0 });
		expect(await collect(mailIndexPages(null, fetchPage))).toEqual(['e0', 'e1']);
	});
});

describe('mail index names', () => {
	it('gives each mailbox its own index and maps it back to its account', () => {
		expect(mailIndexName(null)).toBe('mail');
		expect(mailIndexName('res-1')).toBe('mail:res-1');
		expect(accountOfMailIndex('mail')).toBeNull();
		expect(accountOfMailIndex('mail:res-1')).toBe('res-1');
		expect(accountOfMailIndex('docs')).toBeUndefined();
		expect(baseIndexName('mail:res-1')).toBe('mail');
		expect(baseIndexName('drive')).toBe('drive');
	});
});

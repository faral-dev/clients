// The search-index feed for one mailbox.
//
// Every page must describe the mailbox the index is for. The API echoes the `account` it served
// as `accountResourceId` ('' for the caller's own mailbox). A page that names another account,
// or an older API that does not echo it for a shared mailbox, ends the build: indexing it would
// put one mailbox's mail into another mailbox's search.

import { paginateAll } from './paginate.js';
import type { Email } from '$lib/api/types.js';
import type { IndexFeedPage } from '$lib/api/mail.js';

/** Page size: each page is a heavy fetch of full bodies plus per-email decryption. */
export const MAIL_FEED_PAGE = 25;

export class FeedAccountMismatchError extends Error {
	constructor(readonly account: string | null) {
		super('Search is unavailable for this mailbox: the server sent mail for another account.');
		this.name = 'FeedAccountMismatchError';
	}
}

/**
 * Whether a feed page describes the requested account. The user's own mailbox also accepts a
 * missing marker, which is what an older API sends; a shared mailbox never does.
 */
export function feedMatchesAccount(marker: string | undefined, account: string | null): boolean {
	if (account === null) return marker === undefined || marker === '';
	return marker === account;
}

export type FetchFeedPage = (
	account: string | null,
	position: number,
	limit: number
) => Promise<IndexFeedPage>;

/** Page through every email of one account, newest first, checking each page's account. */
export function mailIndexPages(
	account: string | null,
	fetchPage: FetchFeedPage,
	onSkip?: (position: number, err: unknown) => void
): AsyncIterable<{ emails: Email[]; total: number }> {
	return (async function* () {
		for await (const page of paginateAll<Email>({
			pageSize: MAIL_FEED_PAGE,
			fetchPage: async (position, limit) => {
				const result = await fetchPage(account, position, limit);
				if (!feedMatchesAccount(result.accountResourceId, account)) {
					throw new FeedAccountMismatchError(account);
				}
				return { items: result.emails, total: result.total };
			},
			isFatal: (err) => err instanceof FeedAccountMismatchError,
			onSkip
		})) {
			yield { emails: page.items, total: page.total };
		}
	})();
}

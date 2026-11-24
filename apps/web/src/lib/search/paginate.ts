// Page through a server collection until a short/empty page, resiliently.
//
// The search index full-build must NOT trust the JMAP `total` field:
// EmailQueryAll does not request calculateTotal (an exact count over the whole
// account is expensive and errors/times out on large mailboxes), so `total`
// comes back 0. The old `while (position < total)` pager stopped after the very
// first page, silently truncating every index at 50 docs. Paging by advancing
// `position` and stopping on the first short page is correct regardless of what
// the server reports for `total`.
//
// On large mailboxes the rebuild also hammers the backend (each page is an
// EmailGet of many full emails), which can 502 transiently or for a stretch.
// One failed page must NOT throw away the whole index, so each page is retried
// with exponential backoff and, if it still won't load, the window is skipped
// (best-effort coverage) — the walk only gives up after the backend fails for
// several consecutive pages.
//
// Dependency-injected (no fetch/Worker imports) so it can be unit-tested in
// isolation, mirroring reconcile.ts.

export interface Page<T> {
	items: T[];
	total: number;
}

export interface PaginateOptions<T> {
	/** Fetch one page starting at `position`, up to `limit` items. */
	fetchPage: (position: number, limit: number) => Promise<Page<T>>;
	/** Requested page size; a page shorter than this signals the end. */
	pageSize: number;
	/** Retry attempts per page on transient failure (default 3). */
	maxRetries?: number;
	/** Base backoff in ms, doubled each retry (default 500). */
	retryBaseMs?: number;
	/** Give up the whole walk after this many pages fail outright (default 6). */
	maxConsecutiveFailures?: number;
	/** Notified when a page is skipped after exhausting retries (coverage gap). */
	onSkip?: (position: number, err: unknown) => void;
	/**
	 * An error that must end the walk at once instead of being retried and skipped — one that
	 * says every later page is wrong too, such as a feed for the wrong account.
	 */
	isFatal?: (err: unknown) => boolean;
	/** Injectable delay; tests pass a no-op to avoid real timers. */
	sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Yield successive pages until the server returns fewer items than `pageSize`
 * (the canonical last-page signal). Transient page failures are retried with
 * exponential backoff; a page that still fails is skipped (advancing by
 * `pageSize`) so one bad window can't abort the caller. The walk stops once a
 * short/empty page is seen, or returns early if `maxConsecutiveFailures` pages
 * fail in a row (the backend is down — don't loop forever).
 */
export async function* paginateAll<T>(opts: PaginateOptions<T>): AsyncGenerator<Page<T>> {
	const {
		fetchPage,
		pageSize,
		maxRetries = 3,
		retryBaseMs = 500,
		maxConsecutiveFailures = 6,
		onSkip,
		isFatal,
		sleep = defaultSleep
	} = opts;

	let position = 0;
	let consecutiveFailures = 0;

	for (;;) {
		let page: Page<T> | null = null;
		let lastErr: unknown;
		for (let attempt = 0; attempt <= maxRetries; attempt++) {
			try {
				page = await fetchPage(position, pageSize);
				break;
			} catch (err) {
				if (isFatal?.(err)) throw err;
				lastErr = err;
				if (attempt < maxRetries) await sleep(retryBaseMs * 2 ** attempt);
			}
		}

		if (page === null) {
			// Exhausted retries for this window. Skip it rather than aborting the
			// whole build, but bail if the backend keeps failing.
			consecutiveFailures++;
			onSkip?.(position, lastErr);
			if (consecutiveFailures >= maxConsecutiveFailures) return;
			position += pageSize;
			continue;
		}

		consecutiveFailures = 0;
		yield page;
		const got = page.items.length;
		position += got;
		if (got < pageSize) break;
	}
}

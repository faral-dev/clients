// Post-hydrate catch-up for a search index.
//
// When the index is hydrated from a stored snapshot we only have the docs
// that existed when that snapshot was written. Anything delivered since is
// missing, which is why search "loses" recent mail across reloads. This
// reconciler pages through the current items (newest-first), asks the index
// which ids it is missing, and indexes only those — so we don't re-decrypt
// the whole mailbox on every load.
//
// The logic is dependency-injected (no Worker / fetch imports) so it can be
// unit-tested in isolation. The orchestrator wires the real implementations.

export interface ReconcilePage<T> {
	items: T[];
	total: number;
}

export interface ReconcileOptions<T, D> {
	/** Newest-first pages of items to reconcile against the index. */
	pages: AsyncIterable<ReconcilePage<T>>;
	/** Stable id for an item (used to ask the index what it already holds). */
	getId: (item: T) => string;
	/** Returns the subset of the given ids that the index does NOT have. */
	filterMissing: (ids: string[]) => Promise<string[]>;
	/** Build the index document for an item (may decrypt — only called for misses). */
	toDoc: (item: T) => Promise<D>;
	/** Hand newly-built docs to the index. */
	index: (docs: D[]) => void;
	/** Persist the index after catch-up (only invoked when something changed). */
	snapshot: () => void;
}

/**
 * Reconcile a hydrated index against the current item set.
 *
 * Pages are assumed to be ordered newest-first. As soon as a whole page is
 * already present in the index we stop: everything older has been indexed by
 * a previous build/snapshot. Returns the number of docs added.
 */
export async function reconcileIndex<T, D>(opts: ReconcileOptions<T, D>): Promise<number> {
	let added = 0;

	for await (const page of opts.pages) {
		const ids = page.items.map(opts.getId);
		if (ids.length === 0) continue;

		const missing = await opts.filterMissing(ids);
		if (missing.length === 0) {
			// Fully covered page — older pages are covered too. Stop early.
			break;
		}

		const missingSet = new Set(missing);
		const docs: D[] = [];
		for (const item of page.items) {
			if (missingSet.has(opts.getId(item))) {
				docs.push(await opts.toDoc(item));
			}
		}
		if (docs.length > 0) {
			opts.index(docs);
			added += docs.length;
		}
	}

	if (added > 0) opts.snapshot();
	return added;
}

// Shared types for the search Worker message protocol.
// Both the Worker and the main-thread orchestrator import from here.

/** The four kinds of index; each has one schema. */
export type BaseIndexName = 'mail' | 'drive' | 'chat' | 'docs';

/**
 * An index the Worker holds. `mail` is the user's own mailbox; `mail:<resourceId>` is any other
 * mailbox they can open (shared, or an extra personal one). Each mailbox has its own index so
 * search never mixes one mailbox's mail into another's.
 */
export type MailIndexName = 'mail' | `mail:${string}`;
export type IndexName = BaseIndexName | MailIndexName;

/** The index for an account: null is the user's own mailbox. */
export function mailIndexName(account: string | null): MailIndexName {
	return account ? `mail:${account}` : 'mail';
}

/** The account an index belongs to, or undefined when it is not a mail index. */
export function accountOfMailIndex(name: IndexName): string | null | undefined {
	if (name === 'mail') return null;
	if (name.startsWith('mail:')) return name.slice(5);
	return undefined;
}

export function baseIndexName(name: IndexName): BaseIndexName {
	return name.startsWith('mail:') ? 'mail' : (name as BaseIndexName);
}

// --- Document types per index ---

export interface MailSearchDoc {
	id: string;
	subject: string;
	from: string;
	to: string;
	body: string;
}

export interface DriveSearchDoc {
	id: string;
	name: string;
	content: string;
}

export interface DocsSearchDoc {
	id: string;
	title: string;
	content: string;
}

export interface ChatSearchDoc {
	id: string;
	conversationId: string;
	sender: string;
	body: string;
}

export type SearchDoc = MailSearchDoc | DriveSearchDoc | DocsSearchDoc | ChatSearchDoc;

// --- Main Thread → Worker ---

export interface HydrateMessage {
	type: 'hydrate';
	index: IndexName;
	serialized: string;
	cursor: string;
}

export interface IndexMessage {
	type: 'index';
	index: IndexName;
	docs: SearchDoc[];
}

export interface RemoveMessage {
	type: 'remove';
	index: IndexName;
	ids: string[];
}

export interface SearchMessage {
	type: 'search';
	index: IndexName;
	query: string;
	requestId: string;
	limit?: number;
}

export interface SnapshotRequestMessage {
	type: 'snapshot';
	index: IndexName;
}

export interface DestroyMessage {
	type: 'destroy';
	index: IndexName;
}

/** Look up a single indexed document by id. Returns whatever the index has
 *  stored under `storeFields` for that doc — partial / null if the doc
 *  was indexed before the relevant storeFields were added (older
 *  snapshots only carry the id). Used by Amal's read_email / find_emails
 *  tools so it can read indexed body text without re-fetching mail. */
export interface GetDocMessage {
	type: 'getDoc';
	index: IndexName;
	id: string;
	requestId: string;
}

/** Given a list of candidate ids, ask the index which ones it does NOT
 *  already hold. Used by the post-hydrate catch-up to index only the
 *  emails that arrived since the snapshot was taken, without re-decrypting
 *  the whole mailbox. */
export interface FilterMissingMessage {
	type: 'filterMissing';
	index: IndexName;
	ids: string[];
	requestId: string;
}

/** Mark an index as changed so the next snapshot request persists it. Sent
 *  when uploading a snapshot failed: the Worker had already marked the index
 *  clean when it produced that snapshot. */
export interface MarkDirtyMessage {
	type: 'markDirty';
	index: IndexName;
}

export type WorkerInMessage =
	| HydrateMessage
	| IndexMessage
	| RemoveMessage
	| SearchMessage
	| SnapshotRequestMessage
	| DestroyMessage
	| GetDocMessage
	| FilterMissingMessage
	| MarkDirtyMessage;

// --- Worker → Main Thread ---

export interface SearchResultMessage {
	type: 'searchResult';
	requestId: string;
	hits: Array<{ id: string; score: number; match: Record<string, string[]> }>;
}

export interface SnapshotDataMessage {
	type: 'snapshotData';
	index: IndexName;
	serialized: string;
	cursor: string;
	docCount: number;
}

export interface ErrorMessage {
	type: 'error';
	source: string;
	message: string;
}

export interface ReadyMessage {
	type: 'ready';
	index: IndexName;
	docCount: number;
}

export interface ProgressMessage {
	type: 'progress';
	index: IndexName;
	docCount: number;
}

export interface GetDocResultMessage {
	type: 'getDocResult';
	requestId: string;
	/** null when the id is unknown to the index. Otherwise a partial doc —
	 *  callers must treat absent fields as "not stored" and degrade
	 *  gracefully (e.g. missing snippet rather than crashing). */
	doc: Partial<SearchDoc> | null;
}

export interface FilterMissingResultMessage {
	type: 'filterMissingResult';
	requestId: string;
	/** Subset of the requested ids that are NOT present in the index. */
	missing: string[];
}

export type WorkerOutMessage =
	| SearchResultMessage
	| SnapshotDataMessage
	| ErrorMessage
	| ReadyMessage
	| ProgressMessage
	| GetDocResultMessage
	| FilterMissingResultMessage;

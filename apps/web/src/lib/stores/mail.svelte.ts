import * as mailApi from '$lib/api/mail.js';
import { APIError } from '$lib/api/client.js';
import * as searchOrch from '$lib/search/orchestrator.js';
import { emailToSearchEntry } from '$lib/search/extract.js';
import { mailIndexPages } from '$lib/search/mail-feed.js';
import { mailIndexName } from '$lib/search/protocol.js';
import { mailSourceFor } from '$lib/stores/accounts.svelte.js';
import { browser } from '$app/env';
import { auth } from '$lib/stores/auth.svelte.js';
import { toast } from '$lib/stores/toast.svelte.js';
import { ui } from '$lib/stores/ui.svelte.js';
import { realtime } from '$lib/stores/realtime.svelte.js';
import type {
	CreateDraftRequest,
	Email,
	EmailSourceResponse,
	Identity,
	Mailbox,
	MailDeltaMessage,
	SendEmailRequest,
	SendUnifiedRequest,
	ThreadGroup,
	ThreadResponse,
	UploadAttachmentResponse
} from '$lib/api/types.js';

let mailboxes = $state<Mailbox[]>([]);
let emails = $state<Email[]>([]);
let selectedMailboxId = $state<string | null>(null);
let selectedEmail = $state<Email | null>(null);
let selectedThread = $state<ThreadResponse | null>(null);
let totalEmails = $state(0);
let threadCounts = $state<Record<string, number>>({});
let emailsLoading = $state(false);
let loadingMore = $state(false);
let hasMoreEmails = $state(false);
let mailboxesLoading = $state(false);
let identities = $state<Identity[]>([]);
let searchQuery = $state('');
let searchResults = $state<Email[]>([]);
let searchTotal = $state(0);
// Search hits the mail server could not return (deleted since indexing, or no longer
// reachable). Counted rather than hidden, so the total never claims results the list lacks.
let searchUnresolved = $state(0);
let isSearching = $state(false);
let draftThreadEmailIDs = $state<Map<string, string>>(new Map());
let draftSubjectEmailIDs = $state<Map<string, string>>(new Map());
let draftThreadIndexTotal = $state(-1);
let threadViewCutoffTime = $state<number | null>(null);
let inboxResyncInFlight = false;
let inboxResyncPending = false;
let expandedThreadOverlays = $state<Map<string, Email[]>>(new Map());
let deltaQueue: Promise<void> = Promise.resolve();
let emailsLoadSeq = 0;
const handledDeltaEventIDs = new Map<string, number>();
let suppressLocalSendCountRefreshUntil = 0;

const EMAIL_PAGE_SIZE = 50;
const DRAFT_INDEX_PAGE_SIZE = 100;
const DRAFT_INDEX_MAX_EMAILS = 1000;
const DELTA_EVENT_DEDUP_WINDOW_MS = 5 * 60 * 1000;
const DELTA_EVENT_DEDUP_MAX = 2000;
const LOCAL_SEND_COUNT_SUPPRESS_MS = 4000;
const subjectPrefixRE = /^(\s*(re|fwd?|aw|sv|vs)\s*:\s*)+/i;

const STORAGE_KEY_MAILBOX = 'faral:mailboxId';
const STORAGE_KEY_EMAIL = 'faral:emailId';
const STORAGE_KEY_THREAD = 'faral:threadId';
// How many rows were loaded (via infinite scroll) in the active mailbox, so a
// refresh can restore the same scroll depth instead of snapping back to one page.
const STORAGE_KEY_LOADED = 'faral:mailLoadedCount';
// Cap the restore so a pathological/stale value can't trigger a refetch storm.
const MAX_RESTORE_COUNT = 300;

// Set when loadMailboxes restores a saved mailbox: the next email load should
// page up to this many rows (restoring scroll depth). Consumed on first use.
let pendingRestoreCount = 0;

// --- Debounced mailbox count refresh (Slice 3) ---
let countRefreshTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleCountRefresh() {
	if (countRefreshTimer) return;
	countRefreshTimer = setTimeout(async () => {
		countRefreshTimer = null;
		await mail.loadMailboxesWithOptions({ silent: true });
	}, 200);
}

function saveToStorage(key: string, value: string | null) {
	if (!browser) return;
	try {
		if (value) {
			localStorage.setItem(key, value);
		} else {
			localStorage.removeItem(key);
		}
	} catch {
		/* quota exceeded */
	}
}

function readFromStorage(key: string): string | null {
	if (!browser) return null;
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

/** Persist the loaded row count of the active mailbox (for refresh depth restore). */
function saveLoadedCount(count: number) {
	saveToStorage(STORAGE_KEY_LOADED, count > EMAIL_PAGE_SIZE ? String(count) : null);
}

/** Read the persisted loaded row count, clamped to a sane range. */
function readLoadedCount(): number {
	const raw = readFromStorage(STORAGE_KEY_LOADED);
	const n = raw ? parseInt(raw, 10) : 0;
	if (!Number.isFinite(n) || n <= EMAIL_PAGE_SIZE) return 0;
	return Math.min(n, MAX_RESTORE_COUNT);
}

function normalizeMailboxRole(role?: string | null): string {
	return role?.trim().toLowerCase() ?? '';
}

function findMailboxByRole(role: string): Mailbox | undefined {
	const target = normalizeMailboxRole(role);
	return mailboxes.find((m) => normalizeMailboxRole(m.role) === target);
}

function isFromCurrentUser(email: Email): boolean {
	const userEmail = auth.user?.email;
	if (!userEmail || !email.from?.length) return false;
	return email.from.some((f) => f.email?.toLowerCase() === userEmail.toLowerCase());
}

function groupEmailsByThread(
	emailList: Email[],
	threadOverlays?: Map<string, Email[]>,
	knownCounts?: Record<string, number>
): ThreadGroup[] {
	const groups = new Map<string, Email[]>();
	for (const email of emailList) {
		const tid = email.threadId || email.id;
		const arr = groups.get(tid);
		if (arr) {
			arr.push(email);
		} else {
			groups.set(tid, [email]);
		}
	}

	// Merge loaded thread overlays for expanded/selected threads.
	if (threadOverlays && threadOverlays.size > 0) {
		for (const [tid, overlay] of threadOverlays) {
			if (!overlay.length || !groups.has(tid)) continue;
			const existing = groups.get(tid)!;
			const existingIds = new Set(existing.map((e) => e.id));
			for (const email of overlay) {
				if (!existingIds.has(email.id)) {
					existing.push(email);
				}
			}
		}
	}

	const result: ThreadGroup[] = [];
	for (const [threadId, threadEmails] of groups) {
		// Sort by date descending — latest first
		threadEmails.sort(
			(a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
		);

		// Pick the latest email from someone else for display; fall back to overall latest
		const latestReceived = threadEmails.find((e) => !isFromCurrentUser(e));
		const latestEmail = latestReceived ?? threadEmails[0];

		result.push({
			threadId,
			emails: threadEmails,
			latestEmail,
			messageCount: knownCounts?.[threadId] ?? threadEmails.length,
			hasUnread: threadEmails.some((e) => !e.keywords?.['$seen']),
			hasFlagged: threadEmails.some((e) => !!e.keywords?.['$flagged'])
		});
	}

	// Sort groups: flagged first, then by latest email date descending
	result.sort((a, b) => {
		if (a.hasFlagged !== b.hasFlagged) return a.hasFlagged ? -1 : 1;
		return (
			new Date(b.latestEmail.receivedAt).getTime() - new Date(a.latestEmail.receivedAt).getTime()
		);
	});
	return result;
}

function emailTimestamp(email: Email): number {
	const received = email.receivedAt ? new Date(email.receivedAt).getTime() : Number.NaN;
	if (Number.isFinite(received)) return received;
	const sent = email.sentAt ? new Date(email.sentAt).getTime() : Number.NaN;
	if (Number.isFinite(sent)) return sent;
	return 0;
}

function normalizeSubject(subject: string): string {
	return subject.replace(subjectPrefixRE, '').trim().toLowerCase();
}

// --- Reconnect full refresh (Slice 4) ---
async function fullRealtimeRefresh() {
	try {
		await mail.loadMailboxesWithOptions({ silent: true });
		if (selectedMailboxId) {
			await mail.loadEmailsWithOptions({ silent: true });
		}
		if (selectedThread?.thread?.id) {
			selectedThread = await mailApi.getThread(selectedThread.thread.id);
			setThreadOverlay(selectedThread.thread.id, selectedThread.emails);
		}
	} catch (err) {
		console.warn('Reconnect refresh failed:', err);
	}
}

// --- Per-event delta handlers (Slice 3) ---
function updateKeywordsInPlace(emailId: string, keywords: Record<string, boolean>) {
	const idx = emails.findIndex((e) => e.id === emailId);
	if (idx !== -1) {
		emails[idx] = { ...emails[idx], keywords };
	}
	if (selectedEmail?.id === emailId) {
		selectedEmail = { ...selectedEmail, keywords };
	}
	if (selectedThread) {
		const threadIdx = selectedThread.emails.findIndex((e) => e.id === emailId);
		if (threadIdx !== -1) {
			selectedThread = {
				...selectedThread,
				emails: selectedThread.emails.map((e) => (e.id === emailId ? { ...e, keywords } : e))
			};
		}
	}
}

/** Strip one or more emails from selectedThread so the overlay doesn't resurrect them. */
function stripFromSelectedThread(emailIds: Set<string>) {
	if (!selectedThread) return;
	const hadAny = selectedThread.emails.some((e) => emailIds.has(e.id));
	if (!hadAny) return;
	selectedThread = {
		...selectedThread,
		thread: {
			...selectedThread.thread,
			emailIds: selectedThread.thread.emailIds.filter((id) => !emailIds.has(id))
		},
		emails: selectedThread.emails.filter((e) => !emailIds.has(e.id))
	};
}

function stripFromExpandedThreadOverlays(emailIds: Set<string>) {
	if (expandedThreadOverlays.size === 0) return;
	let changed = false;
	const next = new Map<string, Email[]>();
	for (const [threadID, overlay] of expandedThreadOverlays) {
		const filtered = overlay.filter((e) => !emailIds.has(e.id));
		if (filtered.length !== overlay.length) changed = true;
		if (filtered.length > 0) {
			next.set(threadID, filtered);
		}
	}
	if (changed || next.size !== expandedThreadOverlays.size) {
		expandedThreadOverlays = next;
	}
}

function threadIDForEmail(email: Email): string {
	return email.threadId || email.id;
}

function setThreadOverlay(threadID: string, overlay: Email[]) {
	const next = new Map(expandedThreadOverlays);
	next.set(threadID, overlay);
	expandedThreadOverlays = next;
}

function clearThreadOverlay(threadID: string) {
	if (!expandedThreadOverlays.has(threadID)) return;
	const next = new Map(expandedThreadOverlays);
	next.delete(threadID);
	expandedThreadOverlays = next;
}

function pruneThreadOverlays(visibleThreadIDs: Set<string>) {
	if (expandedThreadOverlays.size === 0) return;
	let changed = false;
	const next = new Map<string, Email[]>();
	for (const [threadID, overlay] of expandedThreadOverlays) {
		if (visibleThreadIDs.has(threadID) || ui.isThreadExpanded(threadID)) {
			next.set(threadID, overlay);
		} else {
			changed = true;
		}
	}
	if (changed || next.size !== expandedThreadOverlays.size) {
		expandedThreadOverlays = next;
	}
}

/** Decrement threadCounts for emails about to be removed so chevron state stays accurate. */
function decrementThreadCounts(idsToRemove: Set<string>) {
	const deltas = new Map<string, number>();
	for (const email of emails) {
		if (idsToRemove.has(email.id)) {
			const tid = email.threadId || email.id;
			deltas.set(tid, (deltas.get(tid) || 0) + 1);
		}
	}
	if (deltas.size === 0) return;
	const next = { ...threadCounts };
	for (const [tid, count] of deltas) {
		if (tid in next) {
			next[tid] = Math.max(0, (next[tid] || 0) - count);
		}
	}
	threadCounts = next;
}

function removeEmailFromList(emailId: string) {
	decrementThreadCounts(new Set([emailId]));
	emails = emails.filter((e) => e.id !== emailId);
	stripFromSelectedThread(new Set([emailId]));
	stripFromExpandedThreadOverlays(new Set([emailId]));
	if (selectedEmail?.id === emailId) {
		selectedEmail = null;
		selectedThread = null;
		saveToStorage(STORAGE_KEY_EMAIL, null);
		saveToStorage(STORAGE_KEY_THREAD, null);
	}
}

function matchesSelectedMailbox(mailboxToken?: string): boolean {
	if (!selectedMailboxId || !mailboxToken) return false;
	const token = mailboxToken.trim().toLowerCase();
	if (!token) return false;
	if (selectedMailboxId.toLowerCase() === token) return true;

	const selectedMailbox = mailboxes.find((m) => m.id === selectedMailboxId);
	const role = normalizeMailboxRole(selectedMailbox?.role);
	return !!role && role === token;
}

async function fetchEmailWithRetry(emailID: string): Promise<Email | null> {
	// Stalwart webhook IDs are internal keys (contain '@') that JMAP cannot resolve.
	// Skip the fetch entirely and let the caller fall back to a full mailbox reload.
	if (emailID.includes('@')) return null;

	const maxAttempts = 4;
	for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
		try {
			return await mailApi.getEmail(emailID);
		} catch {
			if (attempt === maxAttempts - 1) return null;
			await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
		}
	}
	return null;
}

function isDuplicateDeltaEvent(eventID?: string): boolean {
	const id = eventID?.trim();
	if (!id) return false;
	const now = Date.now();

	// Opportunistic pruning so this map stays bounded under sustained traffic.
	if (handledDeltaEventIDs.size >= DELTA_EVENT_DEDUP_MAX) {
		for (const [seenID, ts] of handledDeltaEventIDs) {
			if (now - ts > DELTA_EVENT_DEDUP_WINDOW_MS) {
				handledDeltaEventIDs.delete(seenID);
			}
		}
		// If still full, drop oldest entries.
		while (handledDeltaEventIDs.size >= DELTA_EVENT_DEDUP_MAX) {
			const oldest = handledDeltaEventIDs.keys().next().value;
			if (!oldest) break;
			handledDeltaEventIDs.delete(oldest);
		}
	}

	const prev = handledDeltaEventIDs.get(id);
	if (prev && now - prev <= DELTA_EVENT_DEDUP_WINDOW_MS) {
		return true;
	}
	handledDeltaEventIDs.set(id, now);
	return false;
}

async function resyncInboxEventually() {
	if (inboxResyncInFlight) {
		inboxResyncPending = true;
		return;
	}
	inboxResyncInFlight = true;
	try {
		do {
			inboxResyncPending = false;
			// Delivery/indexing can lag websocket delivery by a few seconds.
			for (const delayMs of [0, 1000, 2500]) {
				if (delayMs > 0) {
					await new Promise((resolve) => setTimeout(resolve, delayMs));
				}
				await mail.loadEmailsWithOptions({ silent: true });
			}
		} while (inboxResyncPending);
	} finally {
		inboxResyncInFlight = false;
	}
}

async function reloadSelectedMailboxSilently(): Promise<void> {
	await mail.loadEmailsWithOptions({ silent: true });
}

async function reloadSelectedMailboxAndMaybeResync(selectedIsInbox: boolean): Promise<void> {
	await reloadSelectedMailboxSilently();
	if (selectedIsInbox) {
		void resyncInboxEventually();
	}
}

async function refreshOpenThreadSilently(): Promise<void> {
	if (!selectedThread?.thread?.id) return;
	try {
		selectedThread = await mailApi.getThread(selectedThread.thread.id);
	} catch {
		// Thread may no longer exist.
	}
}

/**
 * Every email of one account, newest first, for building that account's search index.
 * Small pages; failed pages are retried and skipped (paginate.ts), but a page for the wrong
 * account ends the build (mail-feed.ts).
 */
function fetchAllEmailsForIndex(account: string | null) {
	return mailIndexPages(account, mailApi.queryAllEmailsForIndex, (position, err) => {
		console.warn(`[search] skipped email page at position ${position} after retries:`, err);
	});
}

async function tryAddEmailToList(
	emailID: string,
	options?: { requireSelectedMailbox?: boolean }
): Promise<'added' | 'exists' | 'missing' | 'mailbox-mismatch'> {
	if (emails.some((e) => e.id === emailID)) return 'exists';
	const email = await fetchEmailWithRetry(emailID);
	if (!email) return 'missing';

	if (
		options?.requireSelectedMailbox &&
		selectedMailboxId &&
		!email.mailboxIds?.[selectedMailboxId]
	) {
		return 'mailbox-mismatch';
	}
	emails = [email, ...emails];
	return 'added';
}

/**
 * Whether a delta is about the mailbox currently on screen.
 *
 * The gateway sends a delta for every account the user can see — their own and each shared
 * mailbox they hold a grant on — and names the account in `accountId` (absent for their own).
 * The store only ever shows one at a time, and every call it makes to refresh is scoped to
 * that one, so a delta for another account would reload the wrong mailbox.
 */
function deltaTargetsActiveAccount(msg: MailDeltaMessage): boolean {
	return (msg.accountId ?? null) === mailApi.getMailAccount();
}

function enqueueDelta(msg: MailDeltaMessage) {
	if (!deltaTargetsActiveAccount(msg)) return;
	deltaQueue = deltaQueue
		.then(() => handleDelta(msg))
		.catch((err) => {
			console.warn('Mail delta handling failed:', err);
		});
}

async function handleDelta(msg: MailDeltaMessage) {
	if (isDuplicateDeltaEvent(msg.eventId)) {
		return;
	}

	const eventType = msg.eventType?.trim();
	const suppressCountRefresh =
		eventType === 'mail.sent' && Date.now() < suppressLocalSendCountRefreshUntil;
	if (!suppressCountRefresh) {
		scheduleCountRefresh();
	}

	const selectedMailbox = mailboxes.find((m) => m.id === selectedMailboxId);
	const selectedIsInbox = normalizeMailboxRole(selectedMailbox?.role) === 'inbox';
	if (!eventType) {
		if (selectedIsInbox) {
			await reloadSelectedMailboxAndMaybeResync(selectedIsInbox);
		}
		return;
	}

	switch (eventType) {
		case 'mail.delivered': {
			const hasMailboxToken = !!msg.mailboxId?.trim();
			const targetsCurrentMailbox = matchesSelectedMailbox(msg.mailboxId);

			// Some providers emit mailbox tokens that don't map 1:1 with UI mailbox IDs.
			// When Inbox is selected, still treat delivery as potentially relevant.
			if (msg.emailId && (targetsCurrentMailbox || selectedIsInbox || !hasMailboxToken)) {
				const outcome = await tryAddEmailToList(msg.emailId, {
					requireSelectedMailbox: selectedIsInbox
				});
				// Fallback when message indexing or mailbox assignment lags behind delta delivery.
				if (outcome === 'missing' || outcome === 'mailbox-mismatch') {
					await reloadSelectedMailboxAndMaybeResync(selectedIsInbox);
				}
			} else if (selectedIsInbox && (!hasMailboxToken || !msg.emailId)) {
				// Some delivery sources omit mailbox/email identifiers.
				// Keep inbox list in sync by refreshing when we cannot target precisely.
				await reloadSelectedMailboxAndMaybeResync(selectedIsInbox);
			}
			if (selectedIsInbox) {
				// Keep Inbox list eventually consistent under slower browser/network timing.
				void resyncInboxEventually();
			}
			await refreshOpenThreadSilently();
			// Index new email for client-side search (fetch with body for PGP decryption).
			// A Stalwart-internal id (contains '@') cannot be resolved over JMAP; skip the
			// request that would only fail.
			// The delta names its account; index into that account's index, read with that
			// account's keys. Skipped while the index is not built: the build includes it.
			if (msg.emailId && !msg.emailId.includes('@')) {
				const account = msg.accountId ?? null;
				const index = mailIndexName(account);
				if (searchOrch.hasMailIndex(index)) {
					try {
						const emailForIndex = await mailApi.getEmailInAccount(account, msg.emailId);
						// A shared mailbox's index leaves drafts out: they are not shared.
						if (emailForIndex && !(account && emailForIndex.keywords?.$draft)) {
							const entry = await emailToSearchEntry(emailForIndex, mailSourceFor(account));
							if (searchOrch.hasMailIndex(index)) searchOrch.indexMailEntries(index, [entry]);
						}
					} catch {
						/* indexing failure is non-critical */
					}
				}
			}
			break;
		}

		case 'mail.deleted': {
			if (msg.emailId) {
				removeEmailFromList(msg.emailId);
				searchOrch.removeMail(mailIndexName(msg.accountId ?? null), [msg.emailId]);
			}
			break;
		}

		case 'mail.moved': {
			if (msg.emailId) {
				const targetsCurrentMailbox = matchesSelectedMailbox(msg.mailboxId);
				const isInCurrentList = emails.some((e) => e.id === msg.emailId);
				if (isInCurrentList && !targetsCurrentMailbox) {
					// Email moved away from current mailbox
					removeEmailFromList(msg.emailId);
				} else if (!isInCurrentList && targetsCurrentMailbox) {
					// Email moved into current mailbox — fetch and add
					const outcome = await tryAddEmailToList(msg.emailId);
					if (outcome === 'missing') {
						await reloadSelectedMailboxAndMaybeResync(selectedIsInbox);
					}
				}
			}
			break;
		}

		case 'mail.updated': {
			if (msg.emailId && msg.keywords) {
				updateKeywordsInPlace(msg.emailId, msg.keywords);
			}
			if (selectedIsInbox) {
				if (!msg.emailId) {
					await reloadSelectedMailboxAndMaybeResync(selectedIsInbox);
				} else if (!emails.some((e) => e.id === msg.emailId)) {
					const outcome = await tryAddEmailToList(msg.emailId, {
						requireSelectedMailbox: true
					});
					if (outcome === 'missing' || outcome === 'mailbox-mismatch') {
						await reloadSelectedMailboxAndMaybeResync(selectedIsInbox);
					}
				}
			}
			break;
		}

		case 'mail.sent': {
			// If viewing Sent folder, reload list
			const sentMailbox = findMailboxByRole('sent');
			if (sentMailbox && selectedMailboxId === sentMailbox.id) {
				await reloadSelectedMailboxSilently();
			}
			break;
		}

		default:
			if (selectedIsInbox) {
				await reloadSelectedMailboxSilently();
			}
			break;
	}
}

/**
 * Page through a mailbox's collapsed-thread email list from position 0 until we
 * have at least `target` rows, stopping early on a short page. Mirrors the
 * search index pager's contract (see search/paginate.ts): JMAP Email/query is
 * NOT asked for calculateTotal here (`total` comes back 0 for the per-mailbox
 * query), so end-of-mailbox is detected by a page shorter than EMAIL_PAGE_SIZE,
 * never by `total`. Returns whether the server likely has more beyond what we
 * fetched (i.e. the last page came back full).
 */
async function fetchEmailPages(
	mailboxID: string,
	target: number
): Promise<{
	emails: Email[];
	threadCounts: Record<string, number>;
	total: number;
	hasMore: boolean;
}> {
	const acc: Email[] = [];
	const seen = new Set<string>();
	const counts: Record<string, number> = {};
	let total = 0;
	let position = 0;
	let lastPageFull = false;
	while (acc.length < target) {
		const result = await mailApi.queryEmails(mailboxID, position, EMAIL_PAGE_SIZE);
		total = result.total;
		Object.assign(counts, result.threadCounts ?? {});
		for (const e of result.emails) {
			if (seen.has(e.id)) continue;
			seen.add(e.id);
			acc.push(e);
		}
		const got = result.emails.length;
		position += got;
		lastPageFull = got === EMAIL_PAGE_SIZE;
		if (!lastPageFull) break; // short page → end of mailbox
	}
	return { emails: acc, threadCounts: counts, total, hasMore: lastPageFull };
}

export const mail = {
	get mailboxes() {
		return mailboxes;
	},
	get emails() {
		return emails;
	},
	get selectedMailboxId() {
		return selectedMailboxId;
	},
	get selectedEmail() {
		return selectedEmail;
	},
	get selectedThread() {
		return selectedThread;
	},
	get totalEmails() {
		return totalEmails;
	},
	get emailsLoading() {
		return emailsLoading;
	},
	/** True while a loadMoreEmails() page fetch is in flight (for the list footer spinner). */
	get loadingMore() {
		return loadingMore;
	},
	/** True when the current mailbox likely has more emails past what's loaded (drives infinite scroll). */
	get hasMoreEmails() {
		return hasMoreEmails;
	},
	get mailboxesLoading() {
		return mailboxesLoading;
	},
	get identities() {
		return identities;
	},
	get searchQuery() {
		return searchQuery;
	},
	get searchResults() {
		return searchResults;
	},
	get searchUnresolved() {
		return searchUnresolved;
	},
	get searchTotal() {
		return searchTotal;
	},
	get isSearching() {
		return isSearching;
	},
	get realtimeConnected() {
		return realtime.connected;
	},
	get threadViewCutoffTime() {
		return threadViewCutoffTime;
	},
	/** Set of email IDs loaded for the current mailbox (ground truth from GET /emails?mailboxId=X). */
	get currentMailboxEmailIds(): Set<string> {
		return new Set(emails.map((e) => e.id));
	},
	get threadedEmails(): ThreadGroup[] {
		const emailIds = new Set(emails.map((e) => e.id));
		const currentMailboxID = selectedMailboxId;
		const overlays = new Map<string, Email[]>();
		const filterOverlay = (overlay: Email[]) =>
			overlay.filter((e) => {
				// Prefer known list membership, but also include thread emails that are
				// explicitly in the current mailbox even when they fall outside page size.
				if (emailIds.has(e.id)) return true;
				if (!currentMailboxID) return false;
				return !!e.mailboxIds?.[currentMailboxID];
			});

		if (selectedThread?.emails?.length) {
			const selectedThreadID =
				selectedThread.thread?.id || threadIDForEmail(selectedThread.emails[0]);
			overlays.set(selectedThreadID, filterOverlay(selectedThread.emails));
		}
		for (const [threadID, overlay] of expandedThreadOverlays) {
			if (!ui.isThreadExpanded(threadID)) continue;
			overlays.set(threadID, filterOverlay(overlay));
		}
		return groupEmailsByThread(emails, overlays, threadCounts);
	},
	get threadedSearchResults(): ThreadGroup[] {
		return groupEmailsByThread(searchResults);
	},
	async loadMailboxes() {
		await this.loadMailboxesWithOptions();
	},

	/**
	 * Reload everything after the account picker switched mailboxes.
	 *
	 * A different account means different folder ids, different message ids and a different
	 * key to open them, so nothing here can be carried over — including the saved mailbox and
	 * scroll depth, which belong to the account the user just left. `accountsStore.select()`
	 * has already pointed the API at the new account by the time this runs.
	 */
	async switchAccount() {
		mailboxes = [];
		emails = [];
		selectedMailboxId = null;
		selectedEmail = null;
		selectedThread = null;
		totalEmails = 0;
		threadCounts = {};
		hasMoreEmails = false;
		expandedThreadOverlays = new Map();
		searchQuery = '';
		searchResults = [];
		searchTotal = 0;
		searchUnresolved = 0;
		draftThreadEmailIDs = new Map();
		draftSubjectEmailIDs = new Map();
		draftThreadIndexTotal = -1;
		pendingRestoreCount = 0;
		ui.clearThreadSelection();
		ui.clearExpandedThreads();
		saveToStorage(STORAGE_KEY_MAILBOX, null);
		saveToStorage(STORAGE_KEY_EMAIL, null);
		saveToStorage(STORAGE_KEY_THREAD, null);

		// Search follows the account at once: the box must not search the previous mailbox's
		// index while the new one loads. Its index builds in the background.
		searchOrch.setActiveMailIndex(mailIndexName(mailApi.getMailAccount()));
		void this.initSearchIndex().catch((e) => console.warn('[search] index init failed:', e));

		await this.loadMailboxes();
		await this.loadIdentities();
		if (selectedMailboxId) {
			await this.loadEmailsWithOptions({ targetCount: EMAIL_PAGE_SIZE });
		}
	},

	async loadMailboxesWithOptions(options?: { silent?: boolean }) {
		const silent = options?.silent ?? false;
		if (!silent) {
			mailboxesLoading = true;
		}
		try {
			mailboxes = await mailApi.getMailboxes();
			// Restore saved mailbox or auto-select inbox
			if (!selectedMailboxId) {
				const savedId = readFromStorage(STORAGE_KEY_MAILBOX);
				const savedMailbox = savedId ? mailboxes.find((m) => m.id === savedId) : null;
				if (savedMailbox) {
					selectedMailboxId = savedMailbox.id;
					// Restore the prior scroll depth on the next email load (refresh).
					pendingRestoreCount = readLoadedCount();
				} else {
					const inbox = findMailboxByRole('inbox');
					if (inbox) {
						selectedMailboxId = inbox.id;
					}
				}
			}
			const draftsMailbox = findMailboxByRole('drafts');
			const draftTotal = draftsMailbox?.totalEmails ?? 0;
			if (draftTotal === 0) {
				draftThreadEmailIDs = new Map();
				draftSubjectEmailIDs = new Map();
				draftThreadIndexTotal = 0;
			} else if (draftTotal !== draftThreadIndexTotal) {
				void this.refreshDraftThreadIndex();
			}
		} finally {
			if (!silent) {
				mailboxesLoading = false;
			}
		}
	},

	/** Handle an incoming mail.delta WebSocket message. Called by the shared realtime store. */
	handleWsDelta(msg: MailDeltaMessage) {
		enqueueDelta(msg);
	},

	async loadIdentities() {
		try {
			const result = await mailApi.getIdentities();
			identities = result ?? [];
		} catch (err) {
			console.warn('Failed to load identities:', err);
			identities = [];
		}
	},

	async selectMailbox(id: string) {
		selectedMailboxId = id;
		selectedEmail = null;
		selectedThread = null;
		expandedThreadOverlays = new Map();
		searchQuery = '';
		searchResults = [];
		ui.clearThreadSelection();
		ui.clearExpandedThreads();
		saveToStorage(STORAGE_KEY_MAILBOX, id);
		saveToStorage(STORAGE_KEY_EMAIL, null);
		saveToStorage(STORAGE_KEY_THREAD, null);
		// A mailbox switch resets scroll depth to a single page (don't carry over
		// the previous mailbox's loaded count, which still lingers in `emails`).
		await this.loadEmailsWithOptions({ targetCount: EMAIL_PAGE_SIZE });
	},

	async loadEmails() {
		await this.loadEmailsWithOptions();
	},

	async loadEmailsWithOptions(options?: { silent?: boolean; targetCount?: number }) {
		if (!selectedMailboxId) return;
		const mailboxID = selectedMailboxId;
		const loadSeq = ++emailsLoadSeq;
		const silent = options?.silent ?? false;
		// Pages to fetch: an explicit targetCount (e.g. a mailbox switch resets to
		// one page) wins; otherwise refetch at least as many rows as are currently
		// loaded so a silent reconcile (delete/mark-read/move/realtime delta)
		// preserves the user's infinite-scroll depth, and honour a pending restore
		// count from localStorage so a page refresh returns to the same depth.
		const target =
			options?.targetCount ?? Math.max(EMAIL_PAGE_SIZE, emails.length, pendingRestoreCount);
		pendingRestoreCount = 0;
		if (!silent) {
			emailsLoading = true;
		}
		try {
			const result = await fetchEmailPages(mailboxID, target);
			// Drop out-of-order/stale responses caused by overlapping refreshes in higher-latency envs.
			if (loadSeq !== emailsLoadSeq || selectedMailboxId !== mailboxID) {
				return;
			}
			emails = result.emails;
			totalEmails = result.total;
			threadCounts = result.threadCounts;
			hasMoreEmails = result.hasMore;
			loadingMore = false;
			saveLoadedCount(emails.length);
			const visibleThreadIDs = new Set(result.emails.map((e) => threadIDForEmail(e)));
			pruneThreadOverlays(visibleThreadIDs);
			const selectedMailbox = mailboxes.find((m) => m.id === selectedMailboxId);
			if (normalizeMailboxRole(selectedMailbox?.role) === 'drafts') {
				void this.refreshDraftThreadIndex();
			}
		} finally {
			if (!silent) {
				emailsLoading = false;
			}
		}
	},

	/**
	 * Append the next page of emails for the current mailbox (infinite scroll).
	 * No-ops during search (search has its own result set), while another load is
	 * in flight, or when the mailbox is fully loaded. Stale responses from a
	 * mailbox switch mid-fetch are dropped via the emailsLoadSeq guard.
	 */
	async loadMoreEmails() {
		if (!selectedMailboxId || searchQuery) return;
		if (loadingMore || emailsLoading || !hasMoreEmails) return;
		const mailboxID = selectedMailboxId;
		const loadSeq = emailsLoadSeq;
		const position = emails.length;
		loadingMore = true;
		try {
			const result = await mailApi.queryEmails(mailboxID, position, EMAIL_PAGE_SIZE);
			if (loadSeq !== emailsLoadSeq || selectedMailboxId !== mailboxID) {
				return;
			}
			const existing = new Set(emails.map((e) => e.id));
			const fresh = result.emails.filter((e) => !existing.has(e.id));
			emails = [...emails, ...fresh];
			threadCounts = { ...threadCounts, ...(result.threadCounts ?? {}) };
			// Short page (fewer than a full page returned) means we've hit the end.
			hasMoreEmails = result.emails.length === EMAIL_PAGE_SIZE;
			saveLoadedCount(emails.length);
		} finally {
			if (loadSeq === emailsLoadSeq) {
				loadingMore = false;
			}
		}
	},

	async ensureExpandedThreadOverlay(threadId: string): Promise<boolean> {
		const cached = expandedThreadOverlays.get(threadId);
		if (cached && cached.length > 0) return true;
		try {
			const threadResponse = await mailApi.getThread(threadId);
			if (!threadResponse.emails?.length) return false;
			setThreadOverlay(threadId, threadResponse.emails);
			return true;
		} catch (err) {
			console.warn('Failed to load expanded thread overlay:', err);
			return false;
		}
	},

	clearExpandedThreadOverlay(threadId: string) {
		clearThreadOverlay(threadId);
	},

	async refreshDraftThreadIndex() {
		const draftsMailbox = findMailboxByRole('drafts');
		if (!draftsMailbox) {
			draftThreadEmailIDs = new Map();
			draftSubjectEmailIDs = new Map();
			draftThreadIndexTotal = 0;
			return;
		}

		const next = new Map<string, Email>();
		const nextBySubject = new Map<string, Email>();
		let position = 0;
		let processed = 0;
		let total = draftsMailbox.totalEmails ?? 0;

		while (processed < DRAFT_INDEX_MAX_EMAILS) {
			const remaining = DRAFT_INDEX_MAX_EMAILS - processed;
			const limit = Math.min(DRAFT_INDEX_PAGE_SIZE, remaining);
			const page = await mailApi.queryEmails(draftsMailbox.id, position, limit);
			if (position === 0) {
				total = page.total;
			}
			if (page.emails.length === 0) {
				break;
			}

			for (const email of page.emails) {
				const threadID = email.threadId || email.id;
				const existing = next.get(threadID);
				if (!existing || emailTimestamp(email) > emailTimestamp(existing)) {
					next.set(threadID, email);
				}
				const key = normalizeSubject(email.subject ?? '');
				if (key) {
					const existingBySubject = nextBySubject.get(key);
					if (!existingBySubject || emailTimestamp(email) > emailTimestamp(existingBySubject)) {
						nextBySubject.set(key, email);
					}
				}
			}

			processed += page.emails.length;
			position += page.emails.length;
			if (page.emails.length < limit || position >= page.total) {
				break;
			}
		}

		const index = new Map<string, string>();
		for (const [threadID, email] of next) {
			index.set(threadID, email.id);
		}
		const subjectIndex = new Map<string, string>();
		for (const [subjectKey, email] of nextBySubject) {
			subjectIndex.set(subjectKey, email.id);
		}
		draftThreadEmailIDs = index;
		draftSubjectEmailIDs = subjectIndex;
		draftThreadIndexTotal = total;
	},

	hasDraftForThread(threadID: string, subject?: string): boolean {
		if (draftThreadEmailIDs.has(threadID)) return true;
		const key = normalizeSubject(subject ?? '');
		if (!key) return false;
		return draftSubjectEmailIDs.has(key);
	},

	getDraftEmailIDForThread(threadID: string, subject?: string): string | null {
		const byThread = draftThreadEmailIDs.get(threadID);
		if (byThread) return byThread;
		const key = normalizeSubject(subject ?? '');
		if (!key) return null;
		return draftSubjectEmailIDs.get(key) ?? null;
	},

	/** Switch to inbox, reload emails, and select the newest unread email. */
	async refreshAndSelectNewest() {
		const inbox = findMailboxByRole('inbox');
		if (inbox && selectedMailboxId !== inbox.id) {
			await this.selectMailbox(inbox.id);
		} else {
			await this.loadEmailsWithOptions({ silent: true });
		}
		const unread = emails.find((e) => e.keywords && !e.keywords['$seen']);
		const target = unread ?? emails[0];
		if (target) {
			await this.selectEmail(target.id);
		}
	},

	async selectEmail(id: string) {
		if (id.includes('@')) {
			throw new Error('Cannot select email by Stalwart internal ID');
		}
		threadViewCutoffTime = null;
		const email = await mailApi.getEmail(id);
		selectedEmail = email;
		saveToStorage(STORAGE_KEY_EMAIL, id);

		// If the email belongs to a different mailbox, switch to it so
		// closing search results leaves the user in the correct folder.
		if (email.mailboxIds && selectedMailboxId) {
			const emailMailboxIds = Object.keys(email.mailboxIds);
			if (emailMailboxIds.length > 0 && !email.mailboxIds[selectedMailboxId]) {
				selectedMailboxId = emailMailboxIds[0];
				saveToStorage(STORAGE_KEY_MAILBOX, selectedMailboxId);
				this.loadEmails();
			}
		}

		// Also load the thread
		if (email.threadId) {
			selectedThread = await mailApi.getThread(email.threadId);
			setThreadOverlay(email.threadId, selectedThread.emails);
			saveToStorage(STORAGE_KEY_THREAD, email.threadId);
		}

		// Mark unread emails as read and refresh counters
		void this.markThreadRead();
	},

	async selectThread(threadId: string) {
		threadViewCutoffTime = null;
		const threadResponse = await mailApi.getThread(threadId);
		selectedThread = threadResponse;
		setThreadOverlay(threadId, threadResponse.emails);
		saveToStorage(STORAGE_KEY_THREAD, threadId);
		// Select the latest email as the "active" one
		if (threadResponse.emails.length > 0) {
			const sorted = [...threadResponse.emails].sort(
				(a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
			);
			selectedEmail = sorted[0];
			saveToStorage(STORAGE_KEY_EMAIL, sorted[0].id);
		}

		// Mark unread emails as read and refresh counters
		void this.markThreadRead();
	},

	/** Select a specific email within a thread, loading the full thread and pointing selectedEmail at it.
	 *  Sets a cutoff so the viewer only shows emails up to (and including) the selected one. */
	async selectEmailInThread(emailId: string, threadId: string) {
		const threadResponse = await mailApi.getThread(threadId);
		selectedThread = threadResponse;
		setThreadOverlay(threadId, threadResponse.emails);
		saveToStorage(STORAGE_KEY_THREAD, threadId);

		const target = threadResponse.emails.find((e) => e.id === emailId);
		if (target) {
			selectedEmail = target;
			saveToStorage(STORAGE_KEY_EMAIL, emailId);
			// Set cutoff so viewer only shows emails up to this one
			const ts = target.receivedAt ? new Date(target.receivedAt).getTime() : 0;
			threadViewCutoffTime = ts > 0 ? ts : null;
		} else if (threadResponse.emails.length > 0) {
			// Fallback: select latest (no cutoff)
			const sorted = [...threadResponse.emails].sort(
				(a, b) => new Date(b.receivedAt).getTime() - new Date(a.receivedAt).getTime()
			);
			selectedEmail = sorted[0];
			saveToStorage(STORAGE_KEY_EMAIL, sorted[0].id);
			threadViewCutoffTime = null;
		}

		void this.markThreadRead();
	},

	/** Mark all unread emails in the selected thread as read and refresh mailbox counters. */
	async markThreadRead() {
		const thread = selectedThread;
		if (!thread) return;
		const currentMailboxID = selectedMailboxId;

		const unreadEmails = thread.emails.filter(
			(e) =>
				!e.keywords?.['$seen'] &&
				!e.keywords?.$draft &&
				(!currentMailboxID || !!e.mailboxIds?.[currentMailboxID])
		);
		if (unreadEmails.length === 0) return;

		await Promise.all(unreadEmails.map((e) => this.markRead(e.id, false)));
		// Update thread emails in-place so the list reflects read state immediately
		if (selectedThread) {
			selectedThread = {
				...selectedThread,
				emails: selectedThread.emails.map((e) =>
					unreadEmails.some((u) => u.id === e.id)
						? { ...e, keywords: { ...e.keywords, $seen: true } }
						: e
				)
			};
		}
		// Refresh sidebar unread counters
		void this.loadMailboxesWithOptions({ silent: true });
	},

	clearSelection() {
		selectedEmail = null;
		selectedThread = null;
		threadViewCutoffTime = null;
		saveToStorage(STORAGE_KEY_EMAIL, null);
		saveToStorage(STORAGE_KEY_THREAD, null);
	},

	async archiveEmail(id: string) {
		const archive = findMailboxByRole('archive');
		if (!archive) throw new Error('No archive mailbox found');
		await mailApi.updateEmail(id, { mailboxIds: { [archive.id]: true } });
		decrementThreadCounts(new Set([id]));
		emails = emails.filter((e) => e.id !== id);
		stripFromSelectedThread(new Set([id]));
		stripFromExpandedThreadOverlays(new Set([id]));
		if (selectedEmail?.id === id) {
			selectedEmail = null;
			selectedThread = null;
			// Forget it as the saved selection too, or a refresh would reopen the archived message.
			saveToStorage(STORAGE_KEY_EMAIL, null);
			saveToStorage(STORAGE_KEY_THREAD, null);
		}
	},

	async reportSpam(id: string) {
		const junk = findMailboxByRole('junk');
		if (!junk) throw new Error('No junk mailbox found');

		await mailApi.updateEmail(id, { mailboxIds: { [junk.id]: true } });

		// Refresh list + counters so the current mailbox view updates immediately.
		if (selectedMailboxId) {
			await this.loadEmailsWithOptions({ silent: true });
		}
		void this.loadMailboxesWithOptions({ silent: true });

		// If the currently opened email is the one moved to Junk, close the reader.
		stripFromSelectedThread(new Set([id]));
		stripFromExpandedThreadOverlays(new Set([id]));
		if (selectedEmail?.id === id) {
			selectedEmail = null;
			selectedThread = null;
			saveToStorage(STORAGE_KEY_EMAIL, null);
			saveToStorage(STORAGE_KEY_THREAD, null);
		}
	},

	async deleteEmail(id: string) {
		const trash = findMailboxByRole('trash');
		const drafts = findMailboxByRole('drafts');
		const email = emails.find((e) => e.id === id) ?? selectedEmail;
		const isInTrash = email && trash && email.mailboxIds[trash.id];
		const isInDrafts = email && drafts && email.mailboxIds[drafts.id];

		// Remember which mailbox the email lived in before deletion (for undo)
		const originalMailboxId = email
			? Object.keys(email.mailboxIds).find((k) => email.mailboxIds[k])
			: null;

		if (isInDrafts || isInTrash) {
			// Drafts and already-trashed emails are permanently destroyed (no undo)
			await mailApi.deleteEmail(id);
		} else if (trash) {
			// Move to trash — commit immediately, offer undo via reverse move
			await mailApi.updateEmail(id, { mailboxIds: { [trash.id]: true } });

			if (originalMailboxId && originalMailboxId !== trash.id) {
				toast.undo('Email moved to Trash', () => {
					mailApi
						.updateEmail(id, { mailboxIds: { [originalMailboxId]: true } })
						.then(() => {
							// Re-fetch to restore the email in the current list
							if (selectedMailboxId === originalMailboxId) {
								void mail.loadEmailsWithOptions({ silent: true });
							}
							void mail.loadMailboxesWithOptions({ silent: true });
						})
						.catch(() => toast.error('Undo failed'));
				});
			}
		} else {
			await mailApi.deleteEmail(id);
		}

		decrementThreadCounts(new Set([id]));
		emails = emails.filter((e) => e.id !== id);
		stripFromSelectedThread(new Set([id]));
		stripFromExpandedThreadOverlays(new Set([id]));
		if (selectedEmail?.id === id) {
			selectedEmail = null;
			selectedThread = null;
			saveToStorage(STORAGE_KEY_EMAIL, null);
			saveToStorage(STORAGE_KEY_THREAD, null);
		}
	},

	/** Permanently destroy an email without moving to trash. Used for draft discard. */
	async destroyEmail(id: string) {
		await mailApi.deleteEmail(id);
		decrementThreadCounts(new Set([id]));
		emails = emails.filter((e) => e.id !== id);
		stripFromSelectedThread(new Set([id]));
		stripFromExpandedThreadOverlays(new Set([id]));
		if (selectedEmail?.id === id) {
			selectedEmail = null;
			selectedThread = null;
			saveToStorage(STORAGE_KEY_EMAIL, null);
			saveToStorage(STORAGE_KEY_THREAD, null);
		}
	},

	async markRead(id: string, refreshCounters = true) {
		// Merge $seen into existing keywords to preserve $flagged and others
		const source =
			emails.find((e) => e.id === id) ??
			selectedThread?.emails.find((e) => e.id === id) ??
			(selectedEmail?.id === id ? selectedEmail : null);
		const kw = source ? { ...source.keywords, $seen: true } : { $seen: true };
		await mailApi.updateEmail(id, { keywords: kw });
		const idx = emails.findIndex((e) => e.id === id);
		if (idx !== -1) {
			emails[idx] = { ...emails[idx], keywords: { ...emails[idx].keywords, $seen: true } };
		}
		if (selectedEmail?.id === id) {
			selectedEmail = { ...selectedEmail, keywords: { ...selectedEmail.keywords, $seen: true } };
		}
		if (selectedThread) {
			selectedThread = {
				...selectedThread,
				emails: selectedThread.emails.map((e) =>
					e.id === id ? { ...e, keywords: { ...e.keywords, $seen: true } } : e
				)
			};
		}
		if (refreshCounters) {
			void this.loadMailboxesWithOptions({ silent: true });
		}
	},

	async markUnread(id: string, refreshCounters = true) {
		const source =
			emails.find((e) => e.id === id) ??
			selectedThread?.emails.find((e) => e.id === id) ??
			(selectedEmail?.id === id ? selectedEmail : null);
		if (!source) return;
		const kw = { ...source.keywords };
		delete kw.$seen;
		await mailApi.updateEmail(id, { keywords: kw });
		const idx = emails.findIndex((e) => e.id === id);
		if (idx !== -1) {
			emails[idx] = { ...emails[idx], keywords: kw };
		}
		if (selectedEmail?.id === id) {
			selectedEmail = { ...selectedEmail, keywords: kw };
		}
		if (selectedThread) {
			selectedThread = {
				...selectedThread,
				emails: selectedThread.emails.map((e) => (e.id === id ? { ...e, keywords: kw } : e))
			};
		}
		if (refreshCounters) {
			void this.loadMailboxesWithOptions({ silent: true });
		}
	},

	async toggleStar(id: string) {
		// Start from this message's own keywords. Falling back to the open message regardless of
		// its id would copy its $seen/$answered state onto a different message.
		const email =
			emails.find((e) => e.id === id) ??
			selectedThread?.emails.find((e) => e.id === id) ??
			(selectedEmail?.id === id ? selectedEmail : null);
		if (!email) return;
		const kw = { ...email.keywords };
		if (kw.$flagged) {
			delete kw.$flagged;
		} else {
			kw.$flagged = true;
		}
		await mailApi.updateEmail(id, { keywords: kw });
		const idx = emails.findIndex((e) => e.id === id);
		if (idx !== -1) {
			emails[idx] = { ...emails[idx], keywords: kw };
		}
		if (selectedEmail?.id === id) {
			selectedEmail = { ...selectedEmail, keywords: kw };
		}
		if (selectedThread) {
			selectedThread = {
				...selectedThread,
				emails: selectedThread.emails.map((e) => (e.id === id ? { ...e, keywords: kw } : e))
			};
		}
	},

	async saveDraft(req: CreateDraftRequest) {
		return mailApi.createDraft(req);
	},

	async sendEmail(req: SendEmailRequest) {
		return mailApi.sendEmail(req);
	},

	async sendUnified(req: SendUnifiedRequest) {
		return mailApi.sendUnified(req);
	},

	beginLocalSendCountRefreshSuppression(windowMs = LOCAL_SEND_COUNT_SUPPRESS_MS) {
		const now = Date.now();
		suppressLocalSendCountRefreshUntil = Math.max(
			suppressLocalSendCountRefreshUntil,
			now + Math.max(0, windowMs)
		);
	},

	async uploadAttachment(file: File): Promise<UploadAttachmentResponse> {
		return mailApi.uploadAttachment(file);
	},

	async search(query: string) {
		if (!query.trim()) return;
		searchQuery = query;
		isSearching = true;
		// The mailbox this search is about. A switch while it runs makes its results stale.
		const account = mailApi.getMailAccount();
		try {
			const hits = await searchOrch.search(mailIndexName(account), query);

			// Resolve hit IDs to Email objects — prefer local cache, fetch missing
			const emailMap = new Map(emails.map((e) => [e.id, e]));
			const resolved: Email[] = [];
			const missing: string[] = [];
			for (const hit of hits) {
				const cached = emailMap.get(hit.id);
				if (cached) {
					resolved.push(cached);
				} else {
					missing.push(hit.id);
				}
			}
			// Fetch emails not in local cache, from the account the index belongs to.
			if (missing.length > 0) {
				const fetched = await Promise.allSettled(
					missing.map((id) => mailApi.getEmailInAccount(account, id))
				);
				const gone: string[] = [];
				fetched.forEach((result, i) => {
					if (result.status === 'fulfilled') {
						resolved.push(result.value);
					} else if (result.reason instanceof APIError && result.reason.status === 404) {
						gone.push(missing[i]);
					}
				});
				// Deleted while nobody had the mailbox open: drop it from the index, and for a
				// shared mailbox record the deletion so no member finds it again.
				if (gone.length > 0) searchOrch.removeMail(mailIndexName(account), gone);
			}
			if (account !== mailApi.getMailAccount() || query !== searchQuery) return;
			searchResults = resolved;
			// The total is what the list shows; hits that did not resolve are reported apart.
			searchTotal = resolved.length;
			searchUnresolved = hits.length - resolved.length;
		} finally {
			isSearching = false;
		}
	},

	clearSearch() {
		searchQuery = '';
		searchResults = [];
		searchTotal = 0;
		searchUnresolved = 0;
	},

	/**
	 * Initialize the search index of the mailbox on screen. Call after the vault is ready and
	 * after every account switch. Each mailbox has its own index, built once per session; one
	 * that failed is tried again.
	 */
	async initSearchIndex() {
		const account = mailApi.getMailAccount();
		const index = mailIndexName(account);
		searchOrch.setActiveMailIndex(index);
		if (searchOrch.hasMailIndex(index) && !searchOrch.searchState.error) return;
		await searchOrch.initMailIndex(fetchAllEmailsForIndex(account), {
			index,
			source: mailSourceFor(account)
		});
	},

	/**
	 * Force a clean rebuild of the mail search index, discarding any stored
	 * snapshot. Used by the manual "Rebuild" action in settings to recover from
	 * a partial/stale index without bumping SCHEMA_VERSION.
	 */
	async rebuildSearchIndex() {
		if (searchOrch.searchState.indexing) return;
		const account = mailApi.getMailAccount();
		await searchOrch.rebuildMailIndex(fetchAllEmailsForIndex(account), {
			index: mailIndexName(account),
			source: mailSourceFor(account)
		});
	},

	/** Total email count of the mailbox on screen (server-side), for index stats. */
	async getMailboxEmailCount(): Promise<number> {
		const { total } = await mailApi.getEmailIndexCount(mailApi.getMailAccount());
		return total;
	},

	/** Expose search state for UI (progress bar, etc.) */
	get searchIndexState() {
		return searchOrch.searchState;
	},

	/** Tear down search index (call on logout). */
	destroySearchIndex() {
		searchOrch.destroy();
	},

	/** Get all locally-loaded email IDs for the given thread IDs in the current mailbox. */
	getEmailIdsForThreads(threadIds: string[]): string[] {
		const threadSet = new Set(threadIds);
		const emailIds = new Set(emails.map((e) => e.id));
		const overlay = selectedThread?.emails;
		const filteredOverlay = overlay ? overlay.filter((e) => emailIds.has(e.id)) : overlay;
		const overlays = new Map<string, Email[]>();
		if (filteredOverlay && filteredOverlay.length > 0) {
			overlays.set(threadIDForEmail(filteredOverlay[0]), filteredOverlay);
		}
		const groups = groupEmailsByThread(emails, overlays);
		const ids: string[] = [];
		for (const g of groups) {
			if (!threadSet.has(g.threadId)) continue;
			for (const email of g.emails) {
				if (emailIds.has(email.id)) {
					ids.push(email.id);
				}
			}
		}
		return ids;
	},

	/** Resolve all email IDs for each selected thread in the current mailbox. */
	async getAllEmailIdsForThreads(threadIds: string[]): Promise<string[]> {
		if (threadIds.length === 0) return [];

		const wanted = new Set(threadIds);
		const ids = new Set<string>();
		const currentMb = selectedMailboxId;

		function addIfInMailbox(email: Email) {
			if (!currentMb || email.mailboxIds[currentMb]) {
				ids.add(email.id);
			}
		}

		await Promise.all(
			[...wanted].map(async (threadId) => {
				// Always fetch the full thread — local data may be incomplete due to query limits.
				try {
					const thread = await mailApi.getThread(threadId);
					if (thread.emails?.length) {
						for (const email of thread.emails) addIfInMailbox(email);
						return;
					}
				} catch {
					// Fallback to local data.
				}

				// Fallback: use locally loaded emails for this thread.
				const fbEmailIds = new Set(emails.map((e) => e.id));
				const fbOverlay = selectedThread?.emails;
				const fbFiltered = fbOverlay ? fbOverlay.filter((e) => fbEmailIds.has(e.id)) : fbOverlay;
				const overlays = new Map<string, Email[]>();
				if (fbFiltered && fbFiltered.length > 0) {
					overlays.set(threadIDForEmail(fbFiltered[0]), fbFiltered);
				}
				const groups = groupEmailsByThread(emails, overlays);
				const group = groups.find((g) => g.threadId === threadId);
				if (group) {
					for (const email of group.emails) {
						if (fbEmailIds.has(email.id)) ids.add(email.id);
					}
				}
			})
		);

		return [...ids];
	},

	async getEmailSource(id: string): Promise<EmailSourceResponse> {
		return mailApi.getEmailSource(id);
	},

	async bulkDeleteThreads(threadIds: string[]) {
		if (threadIds.length === 0) return;
		const sourceMailboxID = selectedMailboxId;
		if (!sourceMailboxID) throw new Error('No mailbox selected');

		const result = await mailApi.batchDeleteThreads({ threadIds, mailboxId: sourceMailboxID });
		const movedToTrash = result.movedToTrash ?? [];
		const destroyed = result.destroyed ?? [];
		const failedCount = Object.keys(result.failed ?? {}).length;

		if (movedToTrash.length > 0) {
			toast.undo(
				`${movedToTrash.length} email${movedToTrash.length > 1 ? 's' : ''} moved to Trash`,
				() => {
					mailApi
						.batchMoveEmails({ emailIds: movedToTrash, mailboxId: sourceMailboxID })
						.then(() => {
							if (selectedMailboxId) {
								void mail.loadEmailsWithOptions({ silent: true });
							}
							void mail.loadMailboxesWithOptions({ silent: true });
						})
						.catch(() => toast.error('Undo failed'));
				}
			);
		}

		const allIds = new Set([...destroyed, ...movedToTrash]);
		decrementThreadCounts(allIds);
		emails = emails.filter((e) => !allIds.has(e.id));
		stripFromSelectedThread(allIds);
		stripFromExpandedThreadOverlays(allIds);
		if (selectedEmail && allIds.has(selectedEmail.id)) {
			selectedEmail = null;
			selectedThread = null;
			saveToStorage(STORAGE_KEY_EMAIL, null);
			saveToStorage(STORAGE_KEY_THREAD, null);
		}
		void this.loadMailboxesWithOptions({ silent: true });

		if (failedCount > 0) {
			if (selectedMailboxId) {
				void this.loadEmailsWithOptions({ silent: true });
			}
			throw new Error(`Failed to delete ${failedCount} email${failedCount > 1 ? 's' : ''}`);
		}
	},

	async bulkMarkReadThreads(threadIds: string[]) {
		if (threadIds.length === 0) return;
		const sourceMailboxID = selectedMailboxId;
		if (!sourceMailboxID) throw new Error('No mailbox selected');

		const result = await mailApi.batchMarkReadThreads({ threadIds, mailboxId: sourceMailboxID });
		const idSet = new Set(result.updated ?? []);
		emails = emails.map((e) =>
			idSet.has(e.id) ? { ...e, keywords: { ...e.keywords, $seen: true } } : e
		);
		void this.loadMailboxesWithOptions({ silent: true });

		const failedCount = Object.keys(result.failed ?? {}).length;
		if (failedCount > 0) {
			if (selectedMailboxId) {
				void this.loadEmailsWithOptions({ silent: true });
			}
			throw new Error(`Failed to mark read for ${failedCount} email${failedCount > 1 ? 's' : ''}`);
		}
	},

	async bulkMarkUnreadThreads(threadIds: string[]) {
		if (threadIds.length === 0) return;
		const sourceMailboxID = selectedMailboxId;
		if (!sourceMailboxID) throw new Error('No mailbox selected');

		const result = await mailApi.batchMarkUnreadThreads({ threadIds, mailboxId: sourceMailboxID });
		const idSet = new Set(result.updated ?? []);
		emails = emails.map((e) => {
			if (!idSet.has(e.id)) return e;
			const kw = { ...e.keywords };
			delete kw.$seen;
			return { ...e, keywords: kw };
		});
		void this.loadMailboxesWithOptions({ silent: true });

		const failedCount = Object.keys(result.failed ?? {}).length;
		if (failedCount > 0) {
			if (selectedMailboxId) {
				void this.loadEmailsWithOptions({ silent: true });
			}
			throw new Error(
				`Failed to mark unread for ${failedCount} email${failedCount > 1 ? 's' : ''}`
			);
		}
	},

	async bulkMoveThreads(threadIds: string[], targetMailboxId: string) {
		if (threadIds.length === 0) return;
		const sourceMailboxID = selectedMailboxId;
		if (!sourceMailboxID) throw new Error('No mailbox selected');

		const result = await mailApi.batchMoveThreads({
			threadIds,
			mailboxId: sourceMailboxID,
			targetMailboxId
		});
		const idSet = new Set(result.updated ?? []);
		decrementThreadCounts(idSet);
		emails = emails.filter((e) => !idSet.has(e.id));
		stripFromSelectedThread(idSet);
		stripFromExpandedThreadOverlays(idSet);
		if (selectedEmail && idSet.has(selectedEmail.id)) {
			selectedEmail = null;
			selectedThread = null;
			saveToStorage(STORAGE_KEY_EMAIL, null);
			saveToStorage(STORAGE_KEY_THREAD, null);
		}
		void this.loadMailboxesWithOptions({ silent: true });

		const failedCount = Object.keys(result.failed ?? {}).length;
		if (failedCount > 0) {
			if (selectedMailboxId) {
				void this.loadEmailsWithOptions({ silent: true });
			}
			throw new Error(`Failed to move ${failedCount} email${failedCount > 1 ? 's' : ''}`);
		}
	},

	async bulkDelete(emailIds: string[]) {
		if (emailIds.length === 0) return;

		// Remember original mailbox IDs for undo for messages moved to trash.
		const originalMailboxIds = new Map<string, string>();
		for (const id of emailIds) {
			const email = emails.find((e) => e.id === id);
			if (email) {
				const origMb = Object.keys(email.mailboxIds).find((k) => email.mailboxIds[k]);
				if (origMb) originalMailboxIds.set(id, origMb);
			}
		}

		const result = await mailApi.batchDeleteEmails({ emailIds });
		const movedToTrash = result.movedToTrash ?? [];
		const destroyed = result.destroyed ?? [];
		const failedCount = Object.keys(result.failed ?? {}).length;

		if (movedToTrash.length > 0) {
			const undoGroups = new Map<string, string[]>();
			for (const id of movedToTrash) {
				const originalMailboxId = originalMailboxIds.get(id);
				if (!originalMailboxId) continue;
				const group = undoGroups.get(originalMailboxId);
				if (group) {
					group.push(id);
				} else {
					undoGroups.set(originalMailboxId, [id]);
				}
			}

			if (undoGroups.size > 0) {
				toast.undo(
					`${movedToTrash.length} email${movedToTrash.length > 1 ? 's' : ''} moved to Trash`,
					() => {
						Promise.all(
							[...undoGroups].map(([mailboxId, ids]) =>
								mailApi.batchMoveEmails({ emailIds: ids, mailboxId })
							)
						)
							.then(() => {
								if (selectedMailboxId) {
									void mail.loadEmailsWithOptions({ silent: true });
								}
								void mail.loadMailboxesWithOptions({ silent: true });
							})
							.catch(() => toast.error('Undo failed'));
					}
				);
			}
		}

		const allIds = new Set([...destroyed, ...movedToTrash]);
		decrementThreadCounts(allIds);
		emails = emails.filter((e) => !allIds.has(e.id));
		stripFromSelectedThread(allIds);
		stripFromExpandedThreadOverlays(allIds);
		if (selectedEmail && allIds.has(selectedEmail.id)) {
			selectedEmail = null;
			selectedThread = null;
			saveToStorage(STORAGE_KEY_EMAIL, null);
			saveToStorage(STORAGE_KEY_THREAD, null);
		}
		void this.loadMailboxesWithOptions({ silent: true });

		if (failedCount > 0) {
			if (selectedMailboxId) {
				void this.loadEmailsWithOptions({ silent: true });
			}
			throw new Error(`Failed to delete ${failedCount} email${failedCount > 1 ? 's' : ''}`);
		}
	},

	async bulkMarkRead(emailIds: string[]) {
		if (emailIds.length === 0) return;
		const result = await mailApi.batchMarkReadEmails({ emailIds });
		const idSet = new Set(result.updated ?? []);
		emails = emails.map((e) =>
			idSet.has(e.id) ? { ...e, keywords: { ...e.keywords, $seen: true } } : e
		);
		void this.loadMailboxesWithOptions({ silent: true });

		const failedCount = Object.keys(result.failed ?? {}).length;
		if (failedCount > 0) {
			if (selectedMailboxId) {
				void this.loadEmailsWithOptions({ silent: true });
			}
			throw new Error(`Failed to mark read for ${failedCount} email${failedCount > 1 ? 's' : ''}`);
		}
	},

	async bulkMarkUnread(emailIds: string[]) {
		if (emailIds.length === 0) return;
		const result = await mailApi.batchMarkUnreadEmails({ emailIds });
		const idSet = new Set(result.updated ?? []);
		emails = emails.map((e) => {
			if (!idSet.has(e.id)) return e;
			const kw = { ...e.keywords };
			delete kw.$seen;
			return { ...e, keywords: kw };
		});
		void this.loadMailboxesWithOptions({ silent: true });

		const failedCount = Object.keys(result.failed ?? {}).length;
		if (failedCount > 0) {
			if (selectedMailboxId) {
				void this.loadEmailsWithOptions({ silent: true });
			}
			throw new Error(
				`Failed to mark unread for ${failedCount} email${failedCount > 1 ? 's' : ''}`
			);
		}
	},

	async bulkToggleStar(emailIds: string[], star: boolean) {
		if (emailIds.length === 0) return;
		await Promise.all(
			emailIds.map((id) => {
				const email = emails.find((e) => e.id === id);
				if (!email) return Promise.resolve();
				const kw = { ...email.keywords };
				if (star) {
					kw.$flagged = true;
				} else {
					delete kw.$flagged;
				}
				return mailApi.updateEmail(id, { keywords: kw });
			})
		);
		const idSet = new Set(emailIds);
		emails = emails.map((e) => {
			if (!idSet.has(e.id)) return e;
			const kw = { ...e.keywords };
			if (star) {
				kw.$flagged = true;
			} else {
				delete kw.$flagged;
			}
			return { ...e, keywords: kw };
		});
	},

	async bulkMove(emailIds: string[], targetMailboxId: string) {
		if (emailIds.length === 0) return;
		const result = await mailApi.batchMoveEmails({ emailIds, mailboxId: targetMailboxId });
		const idSet = new Set(result.updated ?? []);
		decrementThreadCounts(idSet);
		emails = emails.filter((e) => !idSet.has(e.id));
		stripFromSelectedThread(idSet);
		stripFromExpandedThreadOverlays(idSet);
		if (selectedEmail && idSet.has(selectedEmail.id)) {
			selectedEmail = null;
			selectedThread = null;
			saveToStorage(STORAGE_KEY_EMAIL, null);
			saveToStorage(STORAGE_KEY_THREAD, null);
		}
		void this.loadMailboxesWithOptions({ silent: true });

		const failedCount = Object.keys(result.failed ?? {}).length;
		if (failedCount > 0) {
			if (selectedMailboxId) {
				void this.loadEmailsWithOptions({ silent: true });
			}
			throw new Error(`Failed to move ${failedCount} email${failedCount > 1 ? 's' : ''}`);
		}
	},

	async createFolder(name: string, parentId?: string | null) {
		const result = await mailApi.createMailbox({ name, parentId: parentId ?? null });
		await this.loadMailboxes();
		return result;
	},

	async renameFolder(id: string, name: string) {
		await mailApi.updateMailbox(id, { name });
		await this.loadMailboxes();
	},

	async moveFolder(id: string, parentId?: string | null) {
		await mailApi.updateMailbox(id, { parentId: parentId ?? null });
		await this.loadMailboxes();
	},

	/** Restore previously selected email/thread from localStorage after initial load. */
	async restoreSelection() {
		const savedThreadId = readFromStorage(STORAGE_KEY_THREAD);
		const savedEmailId = readFromStorage(STORAGE_KEY_EMAIL);

		if (savedThreadId) {
			try {
				await this.selectThread(savedThreadId);
				return;
			} catch {
				// Thread no longer exists — clear and try email
				saveToStorage(STORAGE_KEY_THREAD, null);
			}
		}

		if (savedEmailId) {
			try {
				await this.selectEmail(savedEmailId);
				return;
			} catch {
				// Email no longer exists — clear
				saveToStorage(STORAGE_KEY_EMAIL, null);
			}
		}
	},

	async deleteFolder(id: string) {
		await mailApi.deleteMailbox(id);
		// If the deleted folder was selected, switch to inbox
		if (selectedMailboxId === id) {
			const inbox = findMailboxByRole('inbox');
			if (inbox) {
				await this.selectMailbox(inbox.id);
			} else {
				selectedMailboxId = null;
			}
		}
		await this.loadMailboxes();
		await this.loadEmails();
	}
};

// Register reconnect handler so mail data refreshes after a WebSocket reconnection.
realtime.onReconnect(() => fullRealtimeRefresh());

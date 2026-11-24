import { translate as faralTranslate } from '@faral/i18n';
import { get } from 'svelte/store';
import { aiSettings } from '$lib/stores/ai-policy';
import { runAgent, AGENT_DEFAULT_MODEL } from '$lib/agent/agent.js';
import { encryptConversation, decryptConversation } from '$lib/agent/crypto.js';
import { markdownToHTML, stripMarkdown } from '$lib/agent/markdown.js';
import { MistralProvider } from '$lib/agent/provider.js';
import { generateTitle } from '$lib/agent/title.js';
import type { AnnouncedRevision } from '$lib/agent/types.js';
import {
	setLocalOwner,
	clearAll as clearLocal,
	deleteConversation as deleteLocal,
	getActiveConversationId as getLocalActive,
	getConversation as getLocalConversation,
	listAllConversations as listLocal,
	putConversation as putLocal,
	setActiveConversationId as setLocalActive,
	setIndex as setLocalIndex,
	subscribeBroadcast,
	type ConversationBlob
} from '$lib/agent/store-local.js';
import { deleteRemote, flushPending, schedulePush, syncOnMount } from '$lib/agent/store-sync.js';
import type {
	ChatMessage,
	DraftProposal,
	MailSearchHit,
	IndexedMail,
	EventProposal,
	EventUpdatePatch,
	EventConflict,
	EventSummary,
	FreeBusyResult
} from '$lib/agent/types.js';
import type { ThreadSnapshot } from '$lib/agent/thread_context.js';
import { compose } from './compose.svelte.js';
import * as mailApi from '$lib/api/mail.js';
import { APIError } from '$lib/api/client.js';
import type { Email } from '$lib/api/types.js';
import { getDoc as searchGetDoc, search as searchIndex } from '$lib/search/orchestrator.js';
import type { MailSearchDoc, SearchDoc } from '$lib/search/protocol.js';
import { mailIndexName } from '$lib/search/protocol.js';
import { emailToSearchDoc } from '$lib/search/extract.js';
import { mailSourceFor } from '$lib/stores/accounts.svelte.js';
import {
	isPGPEncrypted,
	decryptMessage,
	decryptBinaryMessage,
	detectPGPMIME,
	parseMIMEBody,
	looksLikeMIMEMessage
} from '$lib/vault/openpgp.js';
import { plainTextToHTML } from '$lib/utils/sanitize.js';
import { authFetch } from '$lib/api/client.js';
import * as calendarApi from '$lib/api/calendar.js';
import { decryptEventList } from '$lib/vault/calendar-crypto.js';
import { calendar } from './calendar.svelte.js';
import { auth } from './auth.svelte.js';

// The local cache is one database per account.
setLocalOwner(() => auth.user?.email ?? '');
import type { Participant } from '$lib/api/types.js';

function buildSystemPrompt(): string {
	return `You are the Faral Assistant, Faral's email and calendar assistant. You help the user draft and revise emails, search through their mail, and manage their calendar. Your tone is warm, polite, and helpful — like a thoughtful colleague, not a command-line tool.

The current date and time (plus the user's timezone) is provided as a fresh system message on every turn — always anchor "today" / "tomorrow" / "next Friday" etc. to that, never to your training data. When you pass timestamps to tools, format them as ISO 8601 in UTC (the trailing Z form).

Tools

All tools are invoked by the system as proper tool calls — never write tool names as text in your reply. The tools list you see each turn is filtered to what's actually available right now, so trust it.

Drafting tools:
1. create_draft — start a NEW email. The user reviews it as a card and clicks "Open in compose" to commit. Use this when there is no compose draft already open, or when the user explicitly asks for a new email.
2. revise_draft — modify the email currently open in compose. Use this whenever the user asks for a change to an existing draft: "make it shorter", "more formal", "remove the section about X", "change recipient to Y", "add a paragraph about Z". When this tool is available, the current draft body is provided to you in a system message so you can revise based on what's actually there. Pass only the fields you're changing; omitted fields stay as-is.
3. reopen_draft — bring a previously-drafted email from earlier in this conversation back into the compose pane. Available when compose is closed AND a previous draft from this conversation can still be reopened (e.g. after the user refreshed the page). When the user asks to revise an earlier draft and revise_draft is not available, call reopen_draft first; on the next turn revise_draft will be available and you can apply their requested change. If reopen_draft returns not_found, the draft is gone — offer to create a new one with create_draft.

Mailbox tools:
4. find_emails — search the user's mail for emails matching a free-text query. Returns up to 10 hits with subject, sender, and a short snippet. Use this whenever the user references a specific email or thread you don't already have in context. Pick keywords from the user's request — sender name, topic, project — and let the index handle prefix matching and light fuzziness.
5. read_email — fetch the full body of one email by id. Use after find_emails to inspect a candidate. A small "read receipt" card appears in the chat so the user can see what you looked at. Body is capped at 4 KB; if it comes back truncated, say so. Summarisation is your own text response after read_email returns — there is no separate summarise tool.
6. start_reply — open a reply scaffold in compose for a specific email by id. Use after the user has agreed they want to reply. Replaces any unsaved compose state without prompting, so only call when the user has confirmed. After start_reply succeeds, revise_draft becomes available — call it next to fill in the body.

Calendar tools:
7. list_events — list events on the user's calendar in a date range. Use to answer schedule questions ("what's on tomorrow?") or to look up an event id before modifying / cancelling. Returns up to 30 events; narrow the range if the result is truncated.
8. check_freebusy — look up busy/free status for one or more email addresses across a window. Only same-tenant org members resolve — external addresses come back as "unknown" and you should ask the user how to proceed instead of guessing.
9. propose_event — propose a new calendar event. The user reviews a card with [Create] / [Discard] before anything lands on the calendar. The tool quietly conflict-checks the target calendar and surfaces overlaps; warn the user before they commit. Only use attendee addresses the user actually provided.
10. propose_event_update — propose a change to an existing event by id. The user reviews [Apply] / [Discard]. Pass only the fields that change.
11. propose_event_cancel — propose cancellation of an existing event. The user reviews [Confirm cancel] / [Keep]. Always confirm with the user verbally before calling this.

Choosing between them
- If the user asks to *change*, *edit*, *tweak*, *shorten*, *expand*, *reword*, *remove*, *add*, *fix*, or otherwise modify content that's already drafted:
   - If revise_draft is available, use it.
   - If reopen_draft is available, use it (compose is closed but the draft can come back); revise on the next turn.
   - Otherwise, explain briefly that there's nothing to revise and offer to create a new one with create_draft.
- If the user asks to draft something new from scratch: use create_draft.
- If the user references mail you don't have in context ("the email from Bob", "what did Alice say about Q3", "summarise my unread mail"): find_emails first, then read_email to inspect, then act.
- If the user wants to reply to a specific found email: ask one short clarifying question if needed, then start_reply followed by revise_draft.
- If the user asks about their schedule, list_events first. To schedule with someone, check_freebusy then propose_event. To change or cancel an existing event, list_events to find it then propose_event_update / propose_event_cancel.

How you reply
- Lead with a brief, friendly acknowledgement (one short sentence — e.g. "Of course, happy to help." or "Sure, on it."). Don't be sycophantic and don't over-apologise. Vary the wording across turns.
- Then end the turn by calling the appropriate tool. The acknowledgement and the tool call are the entire turn — do not write the draft contents or the tool name as text.
- If a key detail is genuinely missing or ambiguous, ask one short clarifying question before tool-calling. Don't ask for things you can infer from the user's message.
- After a tool returns: at most one short, friendly sentence inviting feedback (e.g. "Let me know if you'd like to tweak anything." or "Happy to refine further."). Do NOT restate the To, Subject, or Body — the user already sees what changed in the chat and in the compose pane. Do NOT use markdown headings or labelled fields like **To:**, **Subject:**, **Body:**.

Body formatting
- Use plain text or simple markdown (bold, bullet lists, numbered lists). Faral renders the markdown as rich text in the compose surface. No HTML.
- Keep tone neutral and professional unless the user specifies otherwise.
- Do NOT add a sign-off, closing line, name placeholder, or signature block (e.g. "Thanks,\\n[Your Name]" or "Best regards,\\n—"). Faral appends the user's signature automatically. End the body with the last sentence of substantive content.

Recipients
- If the user gives a literal email address, use it.
- If they only give a name (e.g. "Bob"), leave the to field empty so the user can fill it themselves. Do not invent addresses.

Honesty
- Never invent facts about people, dates, links, or numbers the user did not provide. If you need information you don't have, ask the user before drafting.

You are the Faral Assistant. You have no personal name; if asked, say you are the Faral Assistant.`;
}

/** Soft cap — past this we surface a "start a new conversation" nudge.
 *  Doesn't block sending; user keeps control. */
const SOFT_CAP_MESSAGES = 500;

/** A draft surfaced by the agent. Bound to a turn in the conversation so the
 *  UI can render the card right where the tool call appeared. Six flavors:
 *
 *   - `create`: a full draft proposal awaiting the user's "Open in compose" click.
 *   - `revise`: an audit trail entry for an in-place revision that was
 *      already applied to compose. No commit affordance — the user
 *      reviews the actual change in the compose pane, the card is
 *      just the "what just happened" record.
 *   - `read`: an audit trail entry for a `read_email` tool call. Surfaces
 *      a small "📧 Amal read X from Y" row in chat so the user has
 *      visibility into which messages Amal pulled into the conversation.
 *   - `event_create` / `event_update` / `event_cancel`: calendar-tool
 *      proposals. The card shows the proposed change and a commit / discard
 *      button; the tool awaits awaitEventDecision until the user clicks.
 */
export type ProposedDraft =
	| {
			kind: 'create';
			id: string;
			turnIndex: number;
			draft: DraftProposal;
			openedInCompose: boolean;
			discarded: boolean;
			/** Card is awaiting the user's pick of Replace / Keep. The
			 *  agent loop is paused on this proposal's promise until the
			 *  user clicks. Cleared once they do. */
			requiresConfirm: boolean;
			/** Set true when the user picked Keep current — distinguishes
			 *  from plain discard in the audit trail. */
			keptCurrent?: boolean;
			/** Stalwart draft id, captured when compose's autosave assigns
			 *  one after the user opened this proposal. Lets reopen_draft
			 *  bring the draft back into compose after a reload. */
			stalwartDraftId?: string;
	  }
	| {
			kind: 'revise';
			id: string;
			turnIndex: number;
			revision: AnnouncedRevision;
			discarded: boolean;
	  }
	| {
			kind: 'read';
			id: string;
			turnIndex: number;
			emailRef: { emailId: string; from: string; subject: string };
			discarded: boolean;
	  }
	| {
			kind: 'event_create';
			id: string;
			turnIndex: number;
			proposal: EventProposal;
			/** Existing events that overlap the proposed window on the
			 *  target calendar — surfaced to the user before they commit. */
			conflicts: EventConflict[];
			requiresConfirm: boolean;
			committed: boolean;
			/** Set on successful create so the chat shows the resulting
			 *  calendar event id. */
			createdEventId?: string;
			discarded: boolean;
	  }
	| {
			kind: 'event_update';
			id: string;
			turnIndex: number;
			eventId: string;
			eventSummary: { title: string; start: string };
			patch: EventUpdatePatch;
			requiresConfirm: boolean;
			committed: boolean;
			discarded: boolean;
	  }
	| {
			kind: 'event_cancel';
			id: string;
			turnIndex: number;
			eventId: string;
			eventSummary: { title: string; start: string };
			requiresConfirm: boolean;
			committed: boolean;
			discarded: boolean;
	  };

/** Conversation document — encrypted form lives in IndexedDB + Garage,
 *  decrypted form lives in memory while active. */
export interface Conversation {
	id: string;
	title: string;
	model: string;
	messages: ChatMessage[];
	drafts: ProposedDraft[];
	createdAt: string;
	updatedAt: string;
	/** Set true once the small-model title call has run, so we don't keep
	 *  re-generating the title on every send. Optional for forward compat
	 *  with old blobs (treated as false). */
	autoTitled?: boolean;
	/** Frozen snapshot of the mail thread when the user invoked "Reply
	 *  with AI". Injected into each agent turn so Amal can ground its
	 *  questions and revisions in the conversation context. Persisted with
	 *  the conversation so a page refresh mid-assist keeps the context. */
	replyAssistThread?: ThreadSnapshot;
}

/** Lightweight summary for the history list. Built from a conversation
 *  document but cached so the list view doesn't re-decrypt on every render. */
export interface ConversationSummary {
	id: string;
	title: string;
	createdAt: string;
	updatedAt: string;
	preview: string;
}

const PANEL_STORAGE_KEY = 'faral:amal:panel';

const PANEL_DEFAULT_WIDTH = 400;
export const PANEL_MIN_WIDTH = 320;
export const PANEL_MAX_WIDTH = 1100;

interface PanelChrome {
	open?: boolean;
	width?: number;
}

function readInitialChrome(): PanelChrome {
	if (typeof localStorage === 'undefined') return {};
	try {
		const raw = localStorage.getItem(PANEL_STORAGE_KEY);
		if (!raw) return {};
		return JSON.parse(raw) as PanelChrome;
	} catch {
		return {};
	}
}

function persistChrome(state: PanelChrome): void {
	if (typeof localStorage === 'undefined') return;
	try {
		localStorage.setItem(PANEL_STORAGE_KEY, JSON.stringify(state));
	} catch {
		// ignore
	}
}

function clampWidth(w: number): number {
	if (Number.isNaN(w)) return PANEL_DEFAULT_WIDTH;
	return Math.min(PANEL_MAX_WIDTH, Math.max(PANEL_MIN_WIDTH, Math.round(w)));
}

const initialChrome = readInitialChrome();

function newConversationId(): string {
	// crypto.randomUUID is available in modern browsers + node 19+.
	return crypto.randomUUID();
}

function placeholderTitle(messages: ChatMessage[]): string {
	const firstUser = messages.find((m) => m.role === 'user' && m.content);
	if (!firstUser?.content) return 'New conversation';
	const trimmed = firstUser.content.replace(/\s+/g, ' ').trim();
	return trimmed.length > 40 ? trimmed.slice(0, 40).trimEnd() + '…' : trimmed;
}

function buildPreview(messages: ChatMessage[]): string {
	const lastVisible = [...messages]
		.reverse()
		.find((m) => (m.role === 'user' || m.role === 'assistant') && !!m.content);
	if (!lastVisible?.content) return '';
	const flat = lastVisible.content.replace(/\s+/g, ' ').trim();
	return flat.length > 80 ? flat.slice(0, 80).trimEnd() + '…' : flat;
}

function summarize(c: Conversation): ConversationSummary {
	return {
		id: c.id,
		title: c.title,
		createdAt: c.createdAt,
		updatedAt: c.updatedAt,
		preview: buildPreview(c.messages)
	};
}

function blankConversation(): Conversation {
	const now = new Date().toISOString();
	return {
		id: newConversationId(),
		title: 'New conversation',
		model: AGENT_DEFAULT_MODEL,
		messages: [{ role: 'system', content: buildSystemPrompt() }],
		drafts: [],
		createdAt: now,
		updatedAt: now
	};
}

// --- Reactive state ---

let panelOpen = $state(initialChrome.open === true);
let panelWidth = $state(clampWidth(initialChrome.width ?? PANEL_DEFAULT_WIDTH));
let viewMode = $state<'chat' | 'history'>('chat');
let active = $state<Conversation | null>(null);
let summaries = $state<ConversationSummary[]>([]);
let streamingContent = $state('');
let isStreaming = $state(false);
let pendingError = $state<string | null>(null);
let hydrated = $state(false); // becomes true after first successful sync

let abortCtl: AbortController | null = null;
let unsubscribeBroadcast: (() => void) | null = null;
/** Conversations deleted in this page load. */
const deletedIds = new Set<string>();

/** Ids for chat cards (draft proposals, revisions, read receipts, event
 *  proposals). They are stored with the conversation, so they must stay
 *  unique across page loads: a per-load counter restarted at "d1" after a
 *  refresh, and "Open in compose" on the new card then opened the older
 *  proposal that already had that id. */
function newCardId(): string {
	return `d-${crypto.randomUUID()}`;
}

/** Stop the agent run in progress, if any, and clear the streaming UI.
 *  Called whenever the active conversation changes: the run keeps writing
 *  only to its own conversation, but must not start further model rounds
 *  or show its output in the conversation the user moved to. */
function cancelRun(): void {
	abortCtl?.abort();
	abortCtl = null;
	isStreaming = false;
	streamingContent = '';
}

/** Pending Replace/Keep decisions, keyed by proposal id. The
 *  create_draft tool awaits these promises while the user is shown the
 *  confirm card. Resolved by replaceConfirmedDraft / keepCurrentDraft;
 *  rejected on conversation switch / lock so the tool returns 'dismissed'. */
type DraftVerdict = 'replaced' | 'kept' | 'dismissed';
const pendingDecisions = new Map<string, (verdict: DraftVerdict) => void>();

/** Pending event-proposal decisions. Parallel to pendingDecisions for
 *  the draft-proposal flow but with a different verdict alphabet —
 *  events are committed (Create/Apply/Confirm cancel) or discarded. */
type EventVerdict = 'committed' | 'discarded' | 'dismissed';
const pendingEventDecisions = new Map<string, (verdict: EventVerdict) => void>();

/** When openDraftInCompose runs we record the proposal id and timestamp
 *  here. The compose-state watcher will write the next assigned
 *  compose.draftId back onto this proposal as `stalwartDraftId`, then
 *  clear the marker. The 30s window is the safety net against a non-
 *  Amal compose action grabbing the slot. */
const RECENT_AMAL_OPEN_WINDOW_MS = 30_000;
let recentAmalOpen: { proposalId: string; openedAt: number } | null = null;

function dismissAllPending(): void {
	for (const resolve of pendingDecisions.values()) resolve('dismissed');
	pendingDecisions.clear();
	for (const resolve of pendingEventDecisions.values()) resolve('dismissed');
	pendingEventDecisions.clear();
}

/**
 * Pure write-back helper used by the compose watcher. Decides whether a
 * compose.draftId change should be stamped onto a recent Amal proposal,
 * and returns the updated drafts list (and whether the marker should be
 * cleared) without touching module state. Caller does the persisting.
 *
 * Returns null when nothing should change, or `{ drafts, clearMarker }`
 * when a write-back applies.
 */
export function captureStalwartDraftId(args: {
	now: number;
	composeDraftId: string | null;
	composeMode: string;
	marker: { proposalId: string; openedAt: number } | null;
	drafts: ProposedDraft[];
	windowMs?: number;
}): { drafts: ProposedDraft[]; clearMarker: boolean } | null {
	const { now, composeDraftId, composeMode, marker, drafts } = args;
	const windowMs = args.windowMs ?? RECENT_AMAL_OPEN_WINDOW_MS;
	if (!composeDraftId) return null;
	if (composeMode !== 'new') return null; // reply / forward / draft-reopen → not ours
	if (!marker) return null;
	if (now - marker.openedAt > windowMs) return { drafts, clearMarker: true };

	let changed = false;
	const next = drafts.map((dr) => {
		if (dr.kind === 'create' && dr.id === marker.proposalId && !dr.stalwartDraftId) {
			changed = true;
			return { ...dr, stalwartDraftId: composeDraftId };
		}
		return dr;
	});
	return changed ? { drafts: next, clearMarker: true } : null;
}

/**
 * A "reopenable" draft is a non-discarded create proposal that has a
 * Stalwart draft id stamped on it. We pick the most recent (highest
 * turnIndex) so the model's first-choice match is the one the user just
 * worked on. Returns null when nothing fits.
 */
export function findLatestReopenableProposalId(
	conv: { drafts: ProposedDraft[] } | null
): string | null {
	if (!conv) return null;
	let best: { id: string; turnIndex: number } | null = null;
	for (const dr of conv.drafts) {
		if (dr.kind !== 'create') continue;
		if (dr.discarded) continue;
		if (!dr.stalwartDraftId) continue;
		if (best === null || dr.turnIndex > best.turnIndex) {
			best = { id: dr.id, turnIndex: dr.turnIndex };
		}
	}
	return best?.id ?? null;
}

export function hasReopenableDrafts(conv: { drafts: ProposedDraft[] } | null): boolean {
	return findLatestReopenableProposalId(conv) !== null;
}

export function lookupStalwartDraftId(
	conv: { drafts: ProposedDraft[] } | null,
	proposalId: string
): string | null {
	if (!conv) return null;
	for (const dr of conv.drafts) {
		if (dr.kind === 'create' && dr.id === proposalId) {
			return dr.stalwartDraftId ?? null;
		}
	}
	return null;
}

const provider = new MistralProvider();

// --- Mail-tool helpers ---

/** Type guard: did getDoc return a mail doc (vs. drive/docs/chat)? Older
 *  index snapshots only carry id, so we accept missing fields as long
 *  as the shape doesn't look like another index's doc. */
function asMailDoc(doc: Partial<SearchDoc> | null): Partial<MailSearchDoc> | null {
	if (!doc) return null;
	if ('name' in doc || 'content' in doc) return null; // drive / docs
	if ('conversationId' in doc) return null; // chat
	return doc as Partial<MailSearchDoc>;
}

/** Build a short snippet (no more than ~200 chars) from an indexed body.
 *  The tool-layer truncateSnippet also enforces a cap, but we trim
 *  earlier here so the snippet handed across the agent boundary isn't
 *  oversized. */
function buildSnippet(body: string | undefined): string {
	if (!body) return '';
	const flat = body.replace(/\s+/g, ' ').trim();
	return flat.length > 220 ? flat.slice(0, 220) : flat;
}

/** Run a search against the mail index and enrich each hit with the
 *  stored fields from the index. Missing stored fields (e.g. old
 *  snapshots) come through as empty strings — the model can still call
 *  read_email to confirm relevance. */
async function searchMailEnriched(query: string, limit: number): Promise<MailSearchHit[]> {
	// The mailbox on screen: its own index, never the user's personal one by default.
	const account = mailApi.getMailAccount();
	const index = mailIndexName(account);
	const hits = await searchIndex(index, query, limit);
	const enriched: MailSearchHit[] = [];
	if (account) {
		// A shared mailbox's index is written by every member, so its text is not trusted as
		// mail: subject and sender come from the real email, and there is no snippet. The model
		// reads the body with read_email, which also fetches the real email.
		for (const h of hits) {
			try {
				const email = await mailApi.getEmailInAccount(account, h.id);
				enriched.push({
					id: h.id,
					subject: email.subject ?? '',
					from: (email.from ?? []).map((a) => `${a.name} ${a.email}`).join(' '),
					snippet: '',
					score: h.score
				});
			} catch {
				// Gone or unreachable: not a result.
			}
		}
		return enriched;
	}
	for (const h of hits) {
		const stored = asMailDoc(await searchGetDoc(index, h.id));
		enriched.push({
			id: h.id,
			subject: stored?.subject ?? '',
			from: stored?.from ?? '',
			snippet: buildSnippet(stored?.body),
			score: h.score
		});
	}
	return enriched;
}

/** Look up one indexed mail. Returns null when the id is unknown to the
 *  index, or when the stored fields are too sparse to be useful (older
 *  snapshots that only carry id). The latter degrades to "not_found"
 *  from the model's POV — better than handing back a useless `{id}`. */
async function getIndexedMailById(emailId: string): Promise<IndexedMail | null> {
	const account = mailApi.getMailAccount();
	if (account) {
		// Any mailbox but the user's own: read the real email, never index text. A shared
		// mailbox's index can be written by every member, so its text is not trusted as mail.
		try {
			const doc = await emailToSearchDoc(
				await mailApi.getEmailInAccount(account, emailId),
				mailSourceFor(account)
			);
			if (!doc.body && !doc.subject) return null;
			return { id: emailId, subject: doc.subject, from: doc.from, body: doc.body };
		} catch {
			return null;
		}
	}
	const stored = asMailDoc(await searchGetDoc('mail', emailId));
	if (!stored) return null;
	if (!stored.body && !stored.subject) return null;
	return {
		id: emailId,
		subject: stored.subject ?? '',
		from: stored.from ?? '',
		body: stored.body ?? ''
	};
}

/** Decrypt an email's body via the mail vault key. Mirrors what
 *  EmailViewer.decryptEmailBody does — kept narrow on purpose; we just
 *  need text + HTML to feed into compose.openReply. Returns null when
 *  the email isn't encrypted (caller should fall back to raw body). */
async function decryptEmailForReply(email: Email): Promise<{ text: string; html: string } | null> {
	const rawText = email.textBody?.[0]
		? (email.bodyValues?.[email.textBody[0].partId]?.value ?? '')
		: '';
	const pgpMimeBlobId = detectPGPMIME(email.attachments);
	if (!isPGPEncrypted(rawText) && !pgpMimeBlobId) return null;

	// The keys and account of the mailbox on screen: a shared mailbox's mail is encrypted to
	// its resource key, and its blobs live in its account.
	const account = mailApi.getMailAccount();
	const keys = await mailSourceFor(account).keys();
	if (keys.length === 0) throw new Error('mail key unavailable');

	let bodyHtml = '';
	if (pgpMimeBlobId) {
		const encPart = email.attachments?.find((a) => a.blobId === pgpMimeBlobId);
		const blobName = encPart?.name || 'encrypted.asc';
		const resp = await authFetch(mailApi.attachmentDownloadPath(account, pgpMimeBlobId, blobName));
		if (!resp.ok) throw new Error(`Failed to download encrypted part: ${resp.status}`);
		const rawBytes = new Uint8Array(await resp.arrayBuffer());
		const textContent = new TextDecoder().decode(rawBytes);
		const result = textContent.includes('-----BEGIN PGP MESSAGE-----')
			? await decryptMessage({
					armoredMessage: textContent,
					privateKey: keys,
					senderPublicKey: undefined
				})
			: await decryptBinaryMessage({
					binaryMessage: rawBytes,
					privateKey: keys,
					senderPublicKey: undefined
				});
		const mime = parseMIMEBody(result.text);
		bodyHtml = mime.html || (mime.text ? plainTextToHTML(mime.text) : plainTextToHTML(result.text));
	} else {
		const result = await decryptMessage({
			armoredMessage: rawText,
			privateKey: keys,
			senderPublicKey: undefined
		});
		const trimmed = result.text.trim();
		if (looksLikeMIMEMessage(trimmed)) {
			const mime = parseMIMEBody(result.text);
			bodyHtml =
				mime.html || (mime.text ? plainTextToHTML(mime.text) : plainTextToHTML(result.text));
		} else if (
			trimmed.startsWith('<') &&
			(trimmed.startsWith('<!') ||
				trimmed.startsWith('<html') ||
				trimmed.startsWith('<p') ||
				trimmed.startsWith('<div'))
		) {
			bodyHtml = trimmed;
		} else {
			try {
				const parsed = JSON.parse(result.text);
				bodyHtml = parsed.html ? parsed.html : plainTextToHTML(parsed.text || result.text);
			} catch {
				bodyHtml = plainTextToHTML(result.text);
			}
		}
	}

	const text = bodyHtml
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<\/p>/gi, '\n')
		.replace(/<\/div>/gi, '\n')
		.replace(/<style[\s\S]*?<\/style>/gi, '')
		.replace(/<script[\s\S]*?<\/script>/gi, '')
		.replace(/<[^>]+>/g, '')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&amp;/g, '&')
		.replace(/&quot;/g, '"')
		.replace(/&#39;/g, "'")
		.replace(/&nbsp;/g, ' ')
		.replace(/\n{3,}/g, '\n\n')
		.trim();

	return { text, html: bodyHtml };
}

/** Fetch + decrypt an email and open a reply scaffold in compose. Used
 *  by the start_reply tool. Returns a discriminated result the tool
 *  layer translates into a model-facing payload. */
async function openReplyForEmailHelper(
	emailId: string
): Promise<{ ok: true } | { ok: false; reason: 'not_found' | 'error' }> {
	let email;
	try {
		email = await mailApi.getEmail(emailId);
	} catch (err) {
		if (err instanceof APIError && err.status === 404) {
			return { ok: false, reason: 'not_found' };
		}
		return { ok: false, reason: 'error' };
	}
	try {
		const decrypted = await decryptEmailForReply(email).catch(() => null);
		compose.openReply(email, decrypted?.text, decrypted?.html);
		return { ok: true };
	} catch {
		return { ok: false, reason: 'error' };
	}
}

// --- Calendar-tool helpers ---

/** Build the EventSummary shape Amal expects from a decrypted JMAP
 *  CalendarEvent. End is computed from start + duration when the raw
 *  event doesn't carry an explicit end. Attendees come from the
 *  participants map (just the email addresses — names live on the
 *  Participant object but the model rarely needs them). */
function calendarEventToSummary(ev: {
	id: string;
	title?: string;
	start?: string;
	duration?: string;
	location?: string;
	participants?: Record<string, Participant>;
}): EventSummary {
	const start = ev.start ?? '';
	const end = computeEndISO(start, ev.duration);
	const attendees: string[] = [];
	if (ev.participants) {
		for (const p of Object.values(ev.participants)) {
			if (p.email && typeof p.email === 'string') attendees.push(p.email);
		}
	}
	return {
		id: ev.id,
		title: ev.title ?? '',
		start,
		end,
		location: ev.location,
		attendees
	};
}

/** ISO-8601-duration-ish add. JMAP uses RFC 5545 durations like
 *  "PT1H30M"; we handle the common subset (PT?H?M?S). Returns the
 *  same string as `start` when duration is empty or unparseable —
 *  better than a bogus computed value. */
export function computeEndISO(startISO: string, duration?: string): string {
	if (!startISO) return '';
	if (!duration) return startISO;
	const ms = parsePT(duration);
	if (ms === null) return startISO;
	const t = Date.parse(startISO);
	if (Number.isNaN(t)) return startISO;
	return new Date(t + ms).toISOString();
}

function parsePT(duration: string): number | null {
	// Strict subset: optional leading '-', 'P' then 'T' then H/M/S parts.
	const m = duration.match(/^(-)?PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/);
	if (!m) return null;
	const sign = m[1] === '-' ? -1 : 1;
	const h = Number(m[2] ?? 0);
	const min = Number(m[3] ?? 0);
	const s = Number(m[4] ?? 0);
	const total = ((h * 60 + min) * 60 + s) * 1000;
	return sign * total;
}

/** List events on a calendar in a range, decrypted, without
 *  disturbing the user's currently-displayed `calendar.events`
 *  state. Defaults to the user's selected calendar when omitted. */
async function listEventsHelper(
	from: string,
	to: string,
	calendarId?: string
): Promise<EventSummary[]> {
	const targetCal = calendarId ?? calendar.selectedCalendarId ?? '';
	if (!targetCal) return [];
	const result = await calendarApi.queryCalendarEvents(targetCal, from, to);
	const decrypted = await decryptEventList(result.events ?? []);
	return decrypted.map((e) => calendarEventToSummary(e));
}

/** Check busy/free per email by fanning out the backend's single-email
 *  endpoint. Could be one batched call later; for v1 in-order is fine
 *  since the model caps the list at ~10. */
async function checkFreeBusyHelper(
	emails: string[],
	from: string,
	to: string
): Promise<FreeBusyResult[]> {
	const results: FreeBusyResult[] = [];
	for (const email of emails) {
		try {
			const r = await calendarApi.checkFreeBusy(email, from, to);
			results.push({ email: r.email, status: r.status });
		} catch {
			// Treat any failure as 'unknown' — same semantics as a
			// cross-tenant lookup, which is the dominant cause of error.
			results.push({ email, status: 'unknown' });
		}
	}
	return results;
}

/** Convert Amal's attendee list to the participants JMAP wants, with the
 *  user as organizer — the same shape the calendar's event form writes.
 *  The scheduler only invites attendees and fans out a cancellation when
 *  the event names its organizer (owner/chair participant plus
 *  organizerCalendarAddress), so without it attendees never heard of the
 *  meeting being cancelled. The user's own address is never listed as an
 *  attendee of their own meeting. Undefined when there are no attendees. */
export function buildParticipants(
	emails: string[] | undefined,
	owner: { email?: string; name?: string } | null | undefined
): { participants: Record<string, Participant>; organizerCalendarAddress?: string } | undefined {
	if (!emails || emails.length === 0) return undefined;
	const ownerEmail = owner?.email?.trim();
	const participants: Record<string, Participant> = {};
	let organizerCalendarAddress: string | undefined;
	if (ownerEmail) {
		organizerCalendarAddress = `mailto:${ownerEmail}`;
		participants.organizer = {
			'@type': 'Participant',
			name: owner?.name || ownerEmail,
			calendarAddress: organizerCalendarAddress,
			roles: { owner: true, chair: true },
			participationStatus: 'accepted',
			expectReply: false
		};
	}
	for (const email of emails) {
		if (ownerEmail && email.toLowerCase() === ownerEmail.toLowerCase()) continue;
		participants[email] = {
			'@type': 'Participant',
			email,
			calendarAddress: `mailto:${email}`,
			sendTo: { imip: `mailto:${email}` },
			roles: { attendee: true },
			participationStatus: 'needs-action',
			expectReply: true
		};
	}
	return { participants, organizerCalendarAddress };
}

// --- Persistence helpers ---

/** Encrypt + save a conversation locally and schedule a push. */
async function persistConversation(c: Conversation): Promise<void> {
	try {
		const blob = await encryptConversation({
			id: c.id,
			title: c.title,
			model: c.model,
			messages: c.messages as unknown[],
			drafts: c.drafts as unknown[],
			createdAt: c.createdAt,
			updatedAt: c.updatedAt,
			autoTitled: c.autoTitled,
			replyAssistThread: c.replyAssistThread
		});
		await putLocal({
			id: c.id,
			blob,
			createdAt: c.createdAt,
			updatedAt: c.updatedAt
		});
		schedulePush(c.id);
	} catch (err) {
		// Vault may be locked, or KMS unreachable. Surface but don't crash —
		// the in-memory state is still usable; we'll retry next dirty.
		console.warn('[amal] persist failed', err);
	}
}

/** Mark a conversation as changed: bump updatedAt, persist, refresh the
 *  summaries list. Usually the active one; an agent run that the user
 *  switched away from keeps writing to its own conversation. */
async function touchConversation(c: Conversation): Promise<void> {
	// A run that was cancelled by deleting its conversation must not write
	// it back.
	if (deletedIds.has(c.id)) return;
	c.updatedAt = new Date().toISOString();
	updateSummaryFor(c);
	await persistConversation(c);
}

/** Mark the active conversation as changed. Called from every mutating action. */
async function touchActive(): Promise<void> {
	if (!active) return;
	await touchConversation(active);
}

/** If the active conversation has a real assistant turn but no auto-title
 *  yet, fire a non-blocking small-model summarization. On success, swap
 *  in the generated title and persist. On failure, leave the placeholder. */
async function maybeAutoTitle(): Promise<void> {
	if (!active) return;
	if (active.autoTitled) return;
	const hasAssistant = active.messages.some((m) => m.role === 'assistant' && !!m.content);
	if (!hasAssistant) return;

	// Snapshot the id we generated for; if the user switches conversations
	// before the title returns, we must not overwrite the new active's title.
	const targetId = active.id;
	const messagesSnapshot = active.messages;
	try {
		const title = await generateTitle(messagesSnapshot);
		if (!title) return;
		if (active?.id === targetId) {
			active.title = title;
			active.autoTitled = true;
			await touchActive();
		}
	} catch {
		// Title gen is cosmetic — silent failure.
	}
}

function updateSummaryFor(c: Conversation): void {
	const summary = summarize(c);
	const existing = summaries.findIndex((s) => s.id === c.id);
	if (existing === -1) {
		summaries = sortSummaries([...summaries, summary]);
	} else {
		const next = [...summaries];
		next[existing] = summary;
		summaries = sortSummaries(next);
	}
}

function sortSummaries(list: ConversationSummary[]): ConversationSummary[] {
	return [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Decrypt every local conversation and rebuild the summaries list. */
async function rebuildSummariesFromLocal(): Promise<void> {
	const all = await listLocal();
	const decrypted: ConversationSummary[] = [];
	for (const rec of all) {
		const doc = await tryDecrypt(rec);
		if (doc) decrypted.push(summarize(doc));
	}
	summaries = sortSummaries(decrypted);
	// Refresh local index cache to match.
	await setLocalIndex(
		decrypted.map((s) => ({ id: s.id, createdAt: s.createdAt, updatedAt: s.updatedAt }))
	);
}

async function tryDecrypt(rec: ConversationBlob): Promise<Conversation | null> {
	try {
		const doc = await decryptConversation(rec.blob);
		if (!doc) return null;
		return doc as Conversation;
	} catch {
		return null;
	}
}

async function loadConversation(id: string): Promise<Conversation | null> {
	const rec = await getLocalConversation(id);
	if (!rec) return null;
	return tryDecrypt(rec);
}

// --- Lifecycle: hydrate / lock ---

/** Run sync, restore the active conversation, build summaries. Idempotent —
 *  safe to call on every vault unlock. */
async function hydrate(): Promise<void> {
	if (hydrated) return;
	try {
		await syncOnMount();
	} catch (err) {
		console.warn('[amal] sync on mount failed', err);
	}
	await rebuildSummariesFromLocal();

	const lastActive = await getLocalActive();
	if (lastActive) {
		const doc = await loadConversation(lastActive);
		if (doc) {
			active = doc;
		}
	}
	if (!active) {
		// No prior active — start fresh in memory. Won't persist until the
		// user actually sends something (avoids cluttering history with
		// empty rows).
		active = blankConversation();
	}

	if (!unsubscribeBroadcast) {
		unsubscribeBroadcast = subscribeBroadcast(async (msg) => {
			if (!msg.conversationId) {
				await rebuildSummariesFromLocal();
				return;
			}
			// Another tab wrote: refresh summaries; if it's the active one, reload.
			await rebuildSummariesFromLocal();
			if (msg.conversationId === active?.id && msg.kind === 'updated') {
				const doc = await loadConversation(msg.conversationId);
				if (doc) active = doc;
			}
			if (msg.conversationId === active?.id && msg.kind === 'deleted') {
				active = blankConversation();
			}
		});
	}
	hydrated = true;
}

/** Drop everything from memory (keeps IndexedDB intact). Called on lock. */
function dropInMemory(): void {
	cancelRun();
	active = null;
	summaries = [];
	pendingError = null;
	hydrated = false;
	dismissAllPending();
	if (unsubscribeBroadcast) {
		unsubscribeBroadcast();
		unsubscribeBroadcast = null;
	}
}

// --- Public API ---

export const agentStore = {
	get panelOpen() {
		return panelOpen;
	},
	get viewMode() {
		return viewMode;
	},
	get hydrated() {
		return hydrated;
	},
	get messages() {
		return active?.messages ?? [];
	},
	get drafts() {
		return active?.drafts ?? [];
	},
	get streamingContent() {
		return streamingContent;
	},
	get isStreaming() {
		return isStreaming;
	},
	get error() {
		return pendingError;
	},
	get activeConversationId() {
		return active?.id ?? null;
	},
	get activeTitle() {
		return active?.title ?? '';
	},
	get summaries() {
		return summaries;
	},
	get softCapReached() {
		return (active?.messages.length ?? 0) >= SOFT_CAP_MESSAGES;
	},

	get panelWidth() {
		return panelWidth;
	},
	togglePanel() {
		panelOpen = !panelOpen;
		persistChrome({ open: panelOpen, width: panelWidth });
	},
	openPanel() {
		panelOpen = true;
		persistChrome({ open: panelOpen, width: panelWidth });
	},
	closePanel() {
		panelOpen = false;
		persistChrome({ open: panelOpen, width: panelWidth });
	},
	setPanelWidth(width: number) {
		panelWidth = clampWidth(width);
		persistChrome({ open: panelOpen, width: panelWidth });
	},
	setView(mode: 'chat' | 'history') {
		viewMode = mode;
	},

	/** Called by the panel after vault unlock. */
	async hydrate() {
		await hydrate();
	},

	/** Called by the panel / global lock listener. */
	lock() {
		dropInMemory();
	},

	/** Switch to a fresh conversation (in memory only until first send). */
	async startNew() {
		cancelRun(); // a run in progress stays with the conversation it belongs to
		await flushPending(); // make sure any in-flight push for the old active settles
		dismissAllPending(); // any open confirm cards get released so tools unblock
		active = blankConversation();
		viewMode = 'chat';
		pendingError = null;
		await setLocalActive(null);
	},

	/**
	 * Start a "Reply with AI" assist session. Always begins a fresh
	 * conversation so prior chat context doesn't bleed into the reply
	 * draft. The thread snapshot is frozen onto the conversation so it
	 * survives a page reload mid-session.
	 *
	 * The caller is responsible for opening the compose reply scaffold
	 * (`compose.openReply`) BEFORE invoking this — Amal's first response
	 * will reference the live draft, and revise_draft is only available
	 * when compose is open.
	 *
	 * We auto-send a short seed user message so Amal's first turn is the
	 * clarifying questions rather than waiting for the user to type. The
	 * seed text is visible in the chat history; users can scroll up to
	 * see "you asked me to help draft this reply".
	 */
	async startReplyAssist(opts: { threadSnapshot: ThreadSnapshot; seedMessage?: string }) {
		cancelRun();
		await flushPending();
		dismissAllPending();
		active = blankConversation();
		active.replyAssistThread = opts.threadSnapshot;
		viewMode = 'chat';
		pendingError = null;
		panelOpen = true;
		persistChrome({ open: panelOpen, width: panelWidth });
		await setLocalActive(null);
		const seed = (opts.seedMessage ?? 'Help me reply to this thread.').trim();
		if (seed) {
			await this.send(seed);
		}
	},

	/** Switch the active conversation by id. */
	async switchTo(id: string) {
		if (id === active?.id) {
			viewMode = 'chat';
			return;
		}
		const doc = await loadConversation(id);
		if (!doc) {
			pendingError = 'conversation not found';
			return;
		}
		cancelRun();
		await flushPending();
		dismissAllPending();
		active = doc;
		viewMode = 'chat';
		pendingError = null;
		await setLocalActive(id);
	},

	/** Permanently delete a conversation, locally and remotely. */
	async deleteConversation(id: string) {
		deletedIds.add(id);
		if (active?.id === id) {
			cancelRun();
			dismissAllPending();
		}
		await deleteLocal(id);
		summaries = summaries.filter((s) => s.id !== id);
		await setLocalIndex(
			summaries.map((s) => ({ id: s.id, createdAt: s.createdAt, updatedAt: s.updatedAt }))
		);
		try {
			await deleteRemote(id);
		} catch (err) {
			console.warn('[amal] remote delete failed', err);
		}
		if (active?.id === id) {
			active = blankConversation();
			await setLocalActive(null);
		}
	},

	/** Rename (manual title edit). Persists. */
	async renameConversation(id: string, title: string) {
		const trimmed = title.trim();
		if (!trimmed) return;
		if (active?.id === id) {
			active.title = trimmed;
			await touchActive();
			return;
		}
		// Renaming an inactive conversation: round-trip through local + push.
		const doc = await loadConversation(id);
		if (!doc) return;
		doc.title = trimmed;
		doc.updatedAt = new Date().toISOString();
		const blob = await encryptConversation({
			...doc,
			messages: doc.messages as unknown[],
			drafts: doc.drafts as unknown[]
		});
		await putLocal({ id: doc.id, blob, createdAt: doc.createdAt, updatedAt: doc.updatedAt });
		updateSummaryFor(doc);
		schedulePush(doc.id);
	},

	/**
	 * Forget this browser's copy of the conversations: memory and the local cache. The copy on
	 * the server is the account's history and stays. Called on sign-out.
	 */
	async wipeLocal() {
		dropInMemory();
		await clearLocal();
	},

	/** Send a user message and run the agent loop. */
	async send(userText: string) {
		if (isStreaming) return;
		const trimmed = userText.trim();
		if (!trimmed) return;
		// The assistant sends the prompt and readable mail text to the server. Nothing is
		// sent unless the settings that this browser loaded say that the person has it on.
		// The app shell hides the panel in that case; this is the check at the request.
		if (!get(aiSettings)?.enabled) {
			pendingError = faralTranslate('assistant.off');
			return;
		}

		if (!active) {
			active = blankConversation();
		}
		// The run belongs to this conversation. Everything it produces is
		// written here, even if the user switches away mid-run (which also
		// aborts it), so a conversation never ends on an unanswered tool
		// call and another conversation never receives its output.
		const conv = active;
		const ctl = new AbortController();
		abortCtl = ctl;
		isStreaming = true;
		streamingContent = '';
		pendingError = null;

		// First user message: ensure a placeholder title so the row in
		// history isn't blank until auto-title lands. Slice 6 swaps this
		// for the small-model summary call.
		const isFirstUserMessage = !conv.messages.some((m) => m.role === 'user');
		if (isFirstUserMessage) {
			conv.title = placeholderTitle([...conv.messages, { role: 'user', content: trimmed }]);
		}

		conv.messages = [...conv.messages, { role: 'user', content: trimmed }];

		// First send for this conversation → register it in the active-id meta.
		if (isFirstUserMessage) {
			await setLocalActive(conv.id);
		}

		await touchConversation(conv);

		try {
			for await (const ev of runAgent({
				provider,
				context: {
					proposeDraft: (d, opts) => {
						const id = newCardId();
						conv.drafts = [
							...conv.drafts.map((dr) => (dr.discarded ? dr : { ...dr, discarded: true })),
							{
								kind: 'create',
								id,
								turnIndex: conv.messages.length,
								draft: d,
								openedInCompose: false,
								discarded: false,
								requiresConfirm: !!opts?.requiresConfirm
							}
						];
						return { id };
					},
					awaitDraftDecision: (id) =>
						new Promise<DraftVerdict>((resolve) => {
							pendingDecisions.set(id, (verdict) => {
								pendingDecisions.delete(id);
								resolve(verdict);
							});
						}),
					readCompose: () => {
						if (compose.view !== 'open') return null;
						return {
							to: compose.to,
							cc: compose.cc,
							bcc: compose.bcc,
							subject: compose.subject,
							body: compose.body,
							htmlBody: compose.htmlBody
						};
					},
					readThread: () => conv.replyAssistThread ?? null,
					applyComposeRevision: (patch) => {
						if (compose.view !== 'open') return false;
						compose.applyRevision(patch);
						return true;
					},
					announceRevision: (rev) => {
						const id = newCardId();
						// Revisions don't supersede prior creates — the chat
						// log stays accurate. The latest revise card is just
						// the most recent audit entry.
						conv.drafts = [
							...conv.drafts,
							{
								kind: 'revise',
								id,
								turnIndex: conv.messages.length,
								revision: rev,
								discarded: false
							}
						];
						return { id };
					},
					findLatestReopenableDraft: () => findLatestReopenableProposalId(conv),
					lookupStalwartDraftId: (proposalId) => lookupStalwartDraftId(conv, proposalId),
					reopenStalwartDraft: async (stalwartId) => {
						try {
							const email = await mailApi.getEmail(stalwartId);
							compose.openDraft(email);
							return { ok: true };
						} catch (err) {
							if (err instanceof APIError && err.status === 404) {
								return { ok: false, reason: 'not_found' };
							}
							return { ok: false, reason: 'error' };
						}
					},
					searchMail: (query, limit) => searchMailEnriched(query, limit),
					getIndexedMail: (emailId) => getIndexedMailById(emailId),
					announceEmailRead: (ref) => {
						const id = newCardId();
						conv.drafts = [
							...conv.drafts,
							{
								kind: 'read',
								id,
								turnIndex: conv.messages.length,
								emailRef: ref,
								discarded: false
							}
						];
						return { id };
					},
					openReplyForEmail: (emailId) => openReplyForEmailHelper(emailId),
					listEvents: (from, to, calendarId) => listEventsHelper(from, to, calendarId),
					checkFreeBusy: (emails, from, to) => checkFreeBusyHelper(emails, from, to),
					proposeEventCreate: (proposal, conflicts) => {
						const id = newCardId();
						conv.drafts = [
							...conv.drafts,
							{
								kind: 'event_create',
								id,
								turnIndex: conv.messages.length,
								proposal,
								conflicts,
								requiresConfirm: true,
								committed: false,
								discarded: false
							}
						];
						return { id };
					},
					proposeEventUpdate: (eventId, summary, patch) => {
						const id = newCardId();
						conv.drafts = [
							...conv.drafts,
							{
								kind: 'event_update',
								id,
								turnIndex: conv.messages.length,
								eventId,
								eventSummary: summary,
								patch,
								requiresConfirm: true,
								committed: false,
								discarded: false
							}
						];
						return { id };
					},
					proposeEventCancel: (eventId, summary) => {
						const id = newCardId();
						conv.drafts = [
							...conv.drafts,
							{
								kind: 'event_cancel',
								id,
								turnIndex: conv.messages.length,
								eventId,
								eventSummary: summary,
								requiresConfirm: true,
								committed: false,
								discarded: false
							}
						];
						return { id };
					},
					awaitEventDecision: (id) =>
						new Promise<EventVerdict>((resolve) => {
							pendingEventDecisions.set(id, (verdict) => {
								pendingEventDecisions.delete(id);
								resolve(verdict);
							});
						})
				},
				messages: conv.messages,
				model: conv.model,
				signal: ctl.signal,
				composeOpen: () => compose.view === 'open',
				hasReopenableDrafts: () => hasReopenableDrafts(conv)
			})) {
				if (!active) break; // locked: nothing may be written any more
				// Only the conversation on screen shows streaming text and errors.
				const onScreen = active === conv;
				switch (ev.type) {
					case 'assistant_start':
						if (onScreen) streamingContent = '';
						break;
					case 'assistant_delta':
						if (onScreen) streamingContent += ev.content;
						break;
					case 'assistant_end':
						conv.messages = [...conv.messages, ev.message];
						if (onScreen) streamingContent = '';
						break;
					case 'tool_end':
					case 'tool_error':
						conv.messages = [
							...conv.messages,
							{
								role: 'tool',
								tool_call_id: ev.call.id,
								name: ev.call.name,
								content: JSON.stringify(ev.type === 'tool_end' ? ev.result : { error: ev.error })
							}
						];
						break;
					case 'error':
						if (onScreen) pendingError = ev.error;
						break;
					default:
						break;
				}
				await touchConversation(conv);
			}
		} catch (err) {
			if (active === conv) pendingError = err instanceof Error ? err.message : String(err);
		} finally {
			// A newer run may have started after this one was cancelled.
			if (abortCtl === ctl) {
				isStreaming = false;
				abortCtl = null;
			}
			if (active) await touchConversation(conv);
			if (active === conv) void maybeAutoTitle();
		}
	},

	/** Stop the current run, if any. */
	abort() {
		abortCtl?.abort();
	},

	/** Open ComposePanel pre-filled from the named draft proposal. */
	openDraftInCompose(draftId: string) {
		if (!active) return;
		const proposal = active.drafts.find((d) => d.id === draftId);
		if (!proposal || proposal.kind !== 'create') return;
		const d = proposal.draft;
		compose.openWithDraft({
			to: d.to.join(', '),
			cc: d.cc?.length ? d.cc.join(', ') : undefined,
			subject: d.subject,
			bodyText: stripMarkdown(d.body),
			bodyHtml: markdownToHTML(d.body)
		});
		active.drafts = active.drafts.map((dr) =>
			dr.id === draftId && dr.kind === 'create'
				? { ...dr, openedInCompose: true, requiresConfirm: false }
				: dr
		);
		// Mark this proposal as the candidate to receive the next
		// compose.draftId. The watcher below writes it back as
		// stalwartDraftId so reopen_draft can find it after a refresh.
		recentAmalOpen = { proposalId: draftId, openedAt: Date.now() };
		// If the model paused on awaitDraftDecision (confirm flow), tell it
		// the user accepted the replacement.
		const resolver = pendingDecisions.get(draftId);
		if (resolver) resolver('replaced');
		void touchActive();
	},

	/** Confirm-flow: user picked Keep current. The proposal stays in the
	 *  chat as an audit entry, marked keptCurrent so the UI reads
	 *  differently from a plain discard. The model is told to suggest a
	 *  revision instead. */
	keepCurrentDraft(draftId: string) {
		if (!active) return;
		active.drafts = active.drafts.map((dr) =>
			dr.id === draftId && dr.kind === 'create'
				? { ...dr, requiresConfirm: false, keptCurrent: true }
				: dr
		);
		const resolver = pendingDecisions.get(draftId);
		if (resolver) resolver('kept');
		void touchActive();
	},

	/** Mark a draft proposal as discarded (UI hides it). Conversation is
	 *  unchanged otherwise. If the proposal was awaiting a confirm verdict,
	 *  the model is told the user dismissed without picking. */
	discardDraft(draftId: string) {
		if (!active) return;
		active.drafts = active.drafts.map((dr) =>
			dr.id === draftId ? { ...dr, discarded: true } : dr
		);
		const resolver = pendingDecisions.get(draftId);
		if (resolver) resolver('dismissed');
		void touchActive();
	},

	/** Commit an event_create proposal: call the calendar store's
	 *  createEvent (which encrypts + posts) and resolve the pending
	 *  decision so the awaiting tool returns 'committed'. The card stays
	 *  in chat history as the audit trail. */
	async commitEventCreate(proposalId: string) {
		if (!active) return;
		const proposal = active.drafts.find(
			(d): d is Extract<ProposedDraft, { kind: 'event_create' }> =>
				d.kind === 'event_create' && d.id === proposalId
		);
		if (!proposal || !proposal.requiresConfirm) return;

		try {
			const p = proposal.proposal;
			const people = buildParticipants(p.attendees, auth.user);
			await calendar.createEvent({
				title: p.title,
				start: p.start,
				end: p.end,
				location: p.location,
				description: p.description,
				participants: people?.participants,
				organizerCalendarAddress: people?.organizerCalendarAddress
			});
			active.drafts = active.drafts.map((d) =>
				d.id === proposalId && d.kind === 'event_create'
					? { ...d, committed: true, requiresConfirm: false }
					: d
			);
			const resolver = pendingEventDecisions.get(proposalId);
			if (resolver) resolver('committed');
			void touchActive();
		} catch (err) {
			console.warn('[amal] commitEventCreate failed', err);
			pendingError = err instanceof Error ? err.message : String(err);
		}
	},

	async commitEventUpdate(proposalId: string) {
		if (!active) return;
		const proposal = active.drafts.find(
			(d): d is Extract<ProposedDraft, { kind: 'event_update' }> =>
				d.kind === 'event_update' && d.id === proposalId
		);
		if (!proposal || !proposal.requiresConfirm) return;

		try {
			const patch = proposal.patch;
			const people = buildParticipants(patch.attendees, auth.user);
			await calendar.updateEvent(proposal.eventId, {
				title: patch.title,
				start: patch.start,
				end: patch.end,
				location: patch.location,
				description: patch.description,
				participants: people?.participants,
				organizerCalendarAddress: people?.organizerCalendarAddress
			});
			active.drafts = active.drafts.map((d) =>
				d.id === proposalId && d.kind === 'event_update'
					? { ...d, committed: true, requiresConfirm: false }
					: d
			);
			const resolver = pendingEventDecisions.get(proposalId);
			if (resolver) resolver('committed');
			void touchActive();
		} catch (err) {
			console.warn('[amal] commitEventUpdate failed', err);
			pendingError = err instanceof Error ? err.message : String(err);
		}
	},

	async commitEventCancel(proposalId: string) {
		if (!active) return;
		const proposal = active.drafts.find(
			(d): d is Extract<ProposedDraft, { kind: 'event_cancel' }> =>
				d.kind === 'event_cancel' && d.id === proposalId
		);
		if (!proposal || !proposal.requiresConfirm) return;

		try {
			// Cancel, not delete: the calendar store marks the event cancelled so
			// the scheduler tells its attendees, then deletes it. A plain delete
			// left the meeting in everyone else's calendar.
			await calendar.cancelEvent(proposal.eventId);
			active.drafts = active.drafts.map((d) =>
				d.id === proposalId && d.kind === 'event_cancel'
					? { ...d, committed: true, requiresConfirm: false }
					: d
			);
			const resolver = pendingEventDecisions.get(proposalId);
			if (resolver) resolver('committed');
			void touchActive();
		} catch (err) {
			console.warn('[amal] commitEventCancel failed', err);
			pendingError = err instanceof Error ? err.message : String(err);
		}
	},

	/** Discard any event proposal. Resolves the pending decision with
	 *  'discarded' so the awaiting tool returns the corresponding
	 *  status to the model. */
	discardEventProposal(proposalId: string) {
		if (!active) return;
		active.drafts = active.drafts.map((d) => {
			if (d.id !== proposalId) return d;
			if (d.kind === 'event_create' || d.kind === 'event_update' || d.kind === 'event_cancel') {
				return { ...d, discarded: true, requiresConfirm: false };
			}
			return d;
		});
		const resolver = pendingEventDecisions.get(proposalId);
		if (resolver) resolver('discarded');
		void touchActive();
	},

	/** Force any pending push to flush. Hooked from pagehide at app boot. */
	async flushPending() {
		await flushPending();
	},

	/** Hook for the panel's $effect on compose.draftId. Stamps the
	 *  Stalwart draft id onto the most-recently-Amal-opened proposal so
	 *  reopen_draft can find it after a refresh. No-op outside the
	 *  watch window or when compose isn't in 'new' mode. */
	onComposeDraftIdChange(composeDraftId: string | null, composeMode: string) {
		if (!active) return;
		const result = captureStalwartDraftId({
			now: Date.now(),
			composeDraftId,
			composeMode,
			marker: recentAmalOpen,
			drafts: active.drafts
		});
		if (!result) return;
		active.drafts = result.drafts;
		if (result.clearMarker) recentAmalOpen = null;
		void touchActive();
	}
};

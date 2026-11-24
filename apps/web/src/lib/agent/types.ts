// Shared types for the agent layer. The wire shapes mirror Mistral's
// chat-completion API (which is OpenAI-compatible, so swapping providers
// later is a matter of writing a new LLMProvider).

import type { ThreadSnapshot } from './thread_context.js';

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolCall {
	id: string;
	name: string;
	/** Arguments are emitted as a JSON string by the model. Parse before use. */
	arguments: string;
}

export interface ChatMessage {
	role: ChatRole;
	content?: string;
	tool_calls?: ToolCall[];
	/** Set on `role: 'tool'` messages — links the result to the call site. */
	tool_call_id?: string;
	/** Set on `role: 'tool'` messages — the tool's name (some models want this). */
	name?: string;
}

/** Wire shape Mistral / OpenAI-compatible APIs expect for each tool entry:
 *  the bare definition wrapped under a `function` key with a discriminator. */
export interface WireToolEntry {
	type: 'function';
	function: ToolDefinition;
}

export interface ChatRequest {
	model: string;
	messages: ChatMessage[];
	tools?: WireToolEntry[];
	tool_choice?: 'auto' | 'none' | 'any';
	stream?: boolean;
	temperature?: number;
	max_tokens?: number;
}

/** Streaming delta — the per-chunk shape Mistral emits over SSE. */
export interface ChatChunk {
	delta: {
		role?: ChatRole;
		content?: string;
		tool_calls?: Array<{
			index: number;
			id?: string;
			function?: { name?: string; arguments?: string };
		}>;
	};
	finish_reason?: 'stop' | 'tool_calls' | 'length' | string;
}

// --- Tool layer ---

/** JSON Schema fragment describing a tool's parameters. Sent verbatim to the
 *  model, validated client-side as a defensive measure. */
export type JSONSchema = Record<string, unknown>;

export interface ToolDefinition {
	name: string;
	description: string;
	parameters: JSONSchema;
}

/**
 * AgentContext is what tools receive at execute time. Kept narrow on
 * purpose: extend only when a real tool genuinely needs another handle.
 * Carrying too much state through here makes the registry a god-object.
 */
export interface AgentContext {
	/** Add a draft proposal to the active conversation; the chat UI renders it.
	 *  Set `requiresConfirm` when there's an existing non-empty compose draft
	 *  the new proposal would replace — UI then renders Replace / Keep
	 *  buttons and the proposing tool awaits awaitDraftDecision(id). */
	proposeDraft(draft: DraftProposal, opts?: { requiresConfirm?: boolean }): { id: string };

	/** Block until the user resolves a confirm-required proposal — picks
	 *  Replace current draft, Keep current, or otherwise dismisses (panel
	 *  closed, conversation switched). Resolves with a verdict the tool
	 *  encodes in its return value to the model. */
	awaitDraftDecision(id: string): Promise<'replaced' | 'kept' | 'dismissed'>;

	/** Read the current open-compose state. Returns null when compose is
	 *  closed or empty — callers like revise_draft branch on this. */
	readCompose(): ComposeSnapshot | null;

	/** Read the active reply-assist thread snapshot. Returns null when the
	 *  user did not start the conversation from a "Reply with AI" button.
	 *  Frozen at session start — does not update if the thread grows. */
	readThread?(): ThreadSnapshot | null;

	/** Search the client-side encrypted mail index for emails matching a
	 *  free-text query. Used by Amal's find_emails tool. Returns hits
	 *  enriched with subject/from/snippet from the index's stored fields
	 *  — missing fields come back as empty strings (older index snapshots
	 *  may not carry them yet). */
	searchMail?(query: string, limit: number): Promise<MailSearchHit[]>;

	/** Look up a single indexed email by id. Returns null when the id is
	 *  not in the index. Used by read_email. */
	getIndexedMail?(emailId: string): Promise<IndexedMail | null>;

	/** Push a read-receipt audit card into the chat (used by read_email so
	 *  the user can see which messages Amal pulled in). */
	announceEmailRead?(ref: { emailId: string; from: string; subject: string }): { id: string };

	/** Resolve an email by id and open a reply scaffold in compose,
	 *  decrypting via the vault as needed. Used by start_reply. Returns
	 *  not_found when the email can't be fetched. */
	openReplyForEmail?(
		emailId: string
	): Promise<{ ok: true } | { ok: false; reason: 'not_found' | 'error' }>;

	// --- Calendar tools ---

	/** List events in a date range from the user's calendars. Returns
	 *  decrypted summaries (title/start/end/location/attendees). When
	 *  calendarId is omitted, defaults to the user's selected calendar. */
	listEvents?(from: string, to: string, calendarId?: string): Promise<EventSummary[]>;

	/** Check the busy/free status of one or more email addresses across a
	 *  time window. Backend can only see same-tenant org members; external
	 *  addresses come back with status 'unknown' so the model knows to ask. */
	checkFreeBusy?(emails: string[], from: string, to: string): Promise<FreeBusyResult[]>;

	/** Push an event-create proposal card into the chat. Returns the
	 *  proposal id; the tool awaits awaitEventDecision(id) for the user's
	 *  click. Conflicts (overlapping events on the target calendar) are
	 *  passed in so the card can render a warning row. */
	proposeEventCreate?(proposal: EventProposal, conflicts: EventConflict[]): { id: string };

	/** Push an event-update proposal card into the chat. The summary is
	 *  what to display ("Re-schedule <title>"); the patch describes the
	 *  fields that change. */
	proposeEventUpdate?(
		eventId: string,
		summary: { title: string; start: string },
		patch: EventUpdatePatch
	): { id: string };

	/** Push an event-cancel proposal card into the chat. */
	proposeEventCancel?(eventId: string, summary: { title: string; start: string }): { id: string };

	/** Block until the user clicks Commit / Discard on an event proposal.
	 *  Resolves with 'dismissed' if the conversation switches / panel
	 *  closes without a verdict. */
	awaitEventDecision?(proposalId: string): Promise<'committed' | 'discarded' | 'dismissed'>;

	/** Apply a partial update to the open compose. No-op + returns false if
	 *  compose isn't open (the caller / model should handle the error). */
	applyComposeRevision(patch: ComposeRevisionPatch): boolean;

	/** Surface a revision card in the chat. Like proposeDraft but rendered
	 *  with lighter visual weight — it's an audit trail, not a commit point. */
	announceRevision(rev: AnnouncedRevision): { id: string };

	/** Returns the proposal id of the most recent non-discarded create
	 *  proposal in the active conversation that carries a Stalwart draft id,
	 *  or null when none. Drives `reopen_draft` when called without an
	 *  explicit ref. */
	findLatestReopenableDraft(): string | null;

	/** Resolve a proposal id back to its Stalwart draft id, or null when
	 *  the proposal doesn't exist / hasn't been opened in compose yet. */
	lookupStalwartDraftId(proposalId: string): string | null;

	/** Fetch a Stalwart draft and load it into the compose pane. `not_found`
	 *  signals the draft is gone (sent / trashed / expired) so the model
	 *  can offer a fresh draft; `error` is transient. */
	reopenStalwartDraft(
		stalwartId: string
	): Promise<{ ok: true } | { ok: false; reason: 'not_found' | 'error' }>;
}

/** A find_emails hit returned to the model. Subject/from/snippet are
 *  best-effort: older index snapshots (built before the storeFields was
 *  widened) only carry `id`, in which case these come back as empty
 *  strings. The model can still call read_email to fetch full content. */
export interface MailSearchHit {
	id: string;
	subject: string;
	from: string;
	snippet: string;
	score: number;
}

/** A read_email payload — the indexed plaintext of an email. Body may be
 *  truncated upstream of this type; callers should treat it as the
 *  authoritative readable form for the model. */
export interface IndexedMail {
	id: string;
	subject: string;
	from: string;
	body: string;
}

// --- Calendar tool payloads ---

/** Shape Amal hands to propose_event. ISO 8601 timestamps; the system
 *  prompt includes the user's local timezone so the model can resolve
 *  natural language ("tomorrow 2pm") into a concrete instant. */
export interface EventProposal {
	title: string;
	start: string;
	end: string;
	location?: string;
	description?: string;
	attendees?: string[];
	/** Defaults to the user's selected calendar when omitted. */
	calendarId?: string;
}

/** Partial form for propose_event_update. Anything left undefined
 *  stays as-is on the existing event. */
export interface EventUpdatePatch {
	title?: string;
	start?: string;
	end?: string;
	location?: string;
	description?: string;
	attendees?: string[];
}

/** A single overlap returned from the conflict check propose_event
 *  runs against the target calendar. */
export interface EventConflict {
	id: string;
	title: string;
	start: string;
	end: string;
}

/** Compact event shape returned by list_events. Keeps the payload to
 *  the model lean — full details require a follow-up list_events with
 *  a tighter range. */
export interface EventSummary {
	id: string;
	title: string;
	start: string;
	end: string;
	location?: string;
	attendees: string[];
}

/** A single result row from check_freebusy. 'unknown' covers
 *  cross-tenant addresses the backend can't see. */
export interface FreeBusyResult {
	email: string;
	status: 'free' | 'busy' | 'unknown';
}

export interface DraftProposal {
	to: string[];
	cc?: string[];
	subject: string;
	body: string;
}

/** A snapshot of the live compose pane handed to tools. Plain shapes (no
 *  Svelte runes) so the tool implementation can serialize / inspect freely. */
export interface ComposeSnapshot {
	to: string;
	cc: string;
	bcc: string;
	subject: string;
	body: string;
	htmlBody: string;
}

/** Partial-update form. Anything left undefined stays as-is on compose. */
export interface ComposeRevisionPatch {
	to?: string;
	cc?: string;
	bcc?: string;
	subject?: string;
	bodyText?: string;
	bodyHtml?: string;
}

/** What the chat shows for a `revise_draft` outcome. Only the fields the
 *  model actually touched should appear here — the card is the audit
 *  trail, so an empty list means "nothing changed". */
export interface AnnouncedRevision {
	changedTo?: string[];
	changedCc?: string[];
	changedBcc?: string[];
	changedSubject?: string;
	changedBody?: string;
	bodyModification?: 'replace' | 'append' | 'prepend';
}

export interface Tool<TArgs = unknown, TResult = unknown> {
	def: ToolDefinition;
	/** Validate args (throw on bad shape) and execute. Result is JSON-stringified
	 *  and sent back to the model as a `role: 'tool'` message. */
	execute(args: TArgs, ctx: AgentContext): Promise<TResult>;
}

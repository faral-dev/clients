import type { AttachmentInput, Email, EmailAddress } from '$lib/api/types.js';
import { mail } from '$lib/stores/mail.svelte.js';
import { inlineEmailCSS } from '$lib/utils/email-css.js';

/** Detect PGP/MIME encrypted attachment and return its blobId */
function detectPGPMIMEAttachment(email: Email): string | null {
	const atts = email.attachments;
	if (!atts || atts.length < 1) return null;
	const hasVersion = atts.some(
		(a: any) =>
			a.type === 'application/pgp-encrypted' || (a.size && a.size <= 20 && a.type === 'text/plain')
	);
	const encPart = atts.find((a: any) => a.type === 'application/octet-stream' && a.blobId);
	if (hasVersion && encPart?.blobId) return encPart.blobId;
	const ascPart = atts.find((a: any) => a.name?.endsWith('.asc') && a.blobId);
	return ascPart?.blobId ?? null;
}

export type ComposeMode = 'new' | 'reply' | 'replyAll' | 'forward' | 'draft';
export type ComposeView = 'open' | 'closed';

let mode = $state<ComposeMode>('new');
let view = $state<ComposeView>('closed');
// Bump on every full open*/openWithDraft so subscribers (notably the
// ComposePanel editor's iframe innerHTML) can re-sync when external code
// repopulates the fields. Internal field-by-field edits don't bump it.
let revision = $state(0);
let to = $state('');
let cc = $state('');
let bcc = $state('');
let subject = $state('');
let body = $state('');
let htmlBody = $state(''); // HTML body for forwarding — preserves formatting
// True when the window was opened from a message that arrived end-to-end encrypted, so its
// quoted text was private in transit. Sending it to a recipient without a key then needs a
// confirmation. A message that arrived unencrypted and was only stored encrypted does not
// count: its text already travelled in the clear, and nearly all mail is of that kind.
let quotesEncrypted = $state(false);

/**
 * Whether a reply or forward quotes mail that was private in transit. The caller says how the
 * message arrived when it knows (`arrivedEncrypted`). When it does not, any message that had
 * to be decrypted counts, which is the careful answer.
 */
function quotesEncryptedMail(
	decryptedBody?: string,
	decryptedHtml?: string,
	arrivedEncrypted?: boolean
): boolean {
	if (!(decryptedBody || decryptedHtml)) return false;
	return arrivedEncrypted ?? true;
}
let encryptedDraftBody = $state(''); // Raw PGP armor — kept out of body so TipTap never sees it
let draftId = $state<string | null>(null);
let attachments = $state<AttachmentInput[]>([]);
let inReplyTo = $state<string[]>([]);
let references = $state<string[]>([]);
let parentEmailId = $state<string | null>(null);
let sending = $state(false);
let saving = $state(false);
let dirty = $state(false);
let lastSavedAt = $state<Date | null>(null);

let autoSaveTimer: ReturnType<typeof setInterval> | null = null;
let pendingForwardAtts = $state<
	Array<{ name: string; type: string; size: number; data: Uint8Array }>
>([]);

// In-memory raw attachment data — NOT reactive ($state), avoids serialization
// of large binary blobs. Keyed by blobId (which points to encrypted blob on server).
const rawAttachmentData = new Map<string, Uint8Array>();

function startAutoSave() {
	stopAutoSave();
	autoSaveTimer = setInterval(() => {
		if (dirty && view !== 'closed') {
			window.dispatchEvent(new CustomEvent('compose-autosave'));
		}
	}, 10000);
}

function stopAutoSave() {
	if (autoSaveTimer) {
		clearInterval(autoSaveTimer);
		autoSaveTimer = null;
	}
}

function reset() {
	to = '';
	cc = '';
	bcc = '';
	subject = '';
	body = '';
	htmlBody = '';
	encryptedDraftBody = '';
	quotesEncrypted = false;
	draftId = null;
	attachments = [];
	rawAttachmentData.clear();
	pendingForwardAtts = [];
	inReplyTo = [];
	references = [];
	parentEmailId = null;
	sending = false;
	saving = false;
	dirty = false;
	lastSavedAt = null;
	stopAutoSave();
	// Signal subscribers (notably ComposePanel's editor) to re-read the
	// freshly-populated fields. Bumping after the wipe means any subscriber
	// that watches `revision` and reads compose.* sees the new values, not
	// the stale ones.
	revision++;
}

function formatAddresses(addrs: EmailAddress[]): string {
	return addrs.map((a) => (a.name ? `${a.name} <${a.email}>` : a.email)).join(', ');
}

function buildOriginalMessageBlock(email: Email, decryptedBody?: string): string {
	const from = formatAddresses(email.from ?? []);
	const toStr = formatAddresses(email.to ?? []);
	const date = new Date(email.receivedAt).toLocaleString();
	const originalText = decryptedBody?.trim() || getEmailText(email).trim();
	return `-----Original Message-----\nFrom: ${from}\nSent: ${date}\nTo: ${toStr}\nSubject: ${email.subject || '(no subject)'}\n\n${originalText}`;
}

function buildReplyBody(email: Email, decryptedBody?: string): string {
	return `\n\n${buildOriginalMessageBlock(email, decryptedBody)}`;
}

function buildForwardBody(email: Email, decryptedBody?: string): string {
	return `\n\n${buildOriginalMessageBlock(email, decryptedBody)}`;
}

function stripHTMLEnvelope(html: string): string {
	// Extract <style> tags from <head> before removing it — email layout depends on them.
	const headMatch = html.match(/<head[\s\S]*?<\/head>/i);
	let headStyles = '';
	if (headMatch) {
		const styleMatches = headMatch[0].match(/<style[\s\S]*?<\/style>/gi);
		if (styleMatches) headStyles = styleMatches.join('\n');
	}

	const stripped = html
		.replace(/<!DOCTYPE[^>]*>/gi, '')
		.replace(/<html[^>]*>/gi, '')
		.replace(/<\/html>/gi, '')
		.replace(/<head[\s\S]*?<\/head>/gi, '')
		.replace(/<body[^>]*>/gi, '')
		.replace(/<\/body>/gi, '')
		.trim();

	// Prepend extracted styles so CSS rules still apply
	return headStyles ? headStyles + '\n' + stripped : stripped;
}

/** Escape text for use as HTML content. */
function escapeHTML(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;');
}

function buildMessageHeaderHTML(email: Email, label: string): string {
	// Names, addresses and the subject are text chosen by the sender. Escape them so that
	// "Alice <alice@example.com>" stays visible and a subject cannot put markup (a tracking
	// image, a disguised link) into the quote that the reply carries.
	const from = escapeHTML(formatAddresses(email.from ?? []));
	const toStr = escapeHTML(formatAddresses(email.to ?? []));
	const date = escapeHTML(new Date(email.receivedAt).toLocaleString());
	const subj = escapeHTML(email.subject || '(no subject)');
	return (
		`<p style="font-size: 12px; color: #666; margin: 0 0 12px 0;"><b>${label}</b><br>` +
		`<b>From:</b> ${from}<br>` +
		`<b>Date:</b> ${date}<br>` +
		`<b>To:</b> ${toStr}<br>` +
		`<b>Subject:</b> ${subj}</p>`
	);
}

function buildForwardHTML(email: Email, decryptedHtml: string): string {
	// Inline CSS first so class-based widths survive sanitization/contenteditable
	const inlined = inlineEmailCSS(decryptedHtml);
	const cleanHtml = stripHTMLEnvelope(inlined);
	return (
		`<br><br>` +
		`<div style="padding-top: 12px; margin-top: 8px;">` +
		buildMessageHeaderHTML(email, '---------- Forwarded message ----------') +
		`</div>${cleanHtml}`
	);
}

function buildReplyHTML(email: Email, decryptedHtml: string): string {
	const inlined = inlineEmailCSS(decryptedHtml);
	const cleanHtml = stripHTMLEnvelope(inlined);
	return (
		`<br><br>` +
		`<div style="border-top: 1px solid #ccc; padding-top: 12px; margin-top: 8px;">` +
		buildMessageHeaderHTML(email, '-----Original Message-----') +
		`</div>${cleanHtml}`
	);
}

function getEmailHTML(email: Email): string {
	if (!email.bodyValues) return '';
	if (email.htmlBody?.length) {
		const partId = email.htmlBody[0].partId;
		return email.bodyValues[partId]?.value ?? '';
	}
	return '';
}

/**
 * Strip a trailing RFC 3676 signature block from a plain-text draft body.
 * `getBodyPayload` writes drafts as `<body>\n\n-- \n<signature>`, so reopening
 * a draft would otherwise pull the signature into `compose.body`. The editor
 * renders the signature in its own `[data-zone="signature"]` zone — keeping
 * it out of `compose.body` makes draft mode behave like new-mode and stops
 * Amal's `revise_draft` from overwriting the signature.
 */
export function stripTrailingSignature(text: string): string {
	if (!text) return text;
	const idx = text.lastIndexOf('\n-- \n');
	if (idx < 0) return text;
	return text.slice(0, idx).replace(/\n+$/, '');
}

function getEmailText(email: Email): string {
	if (!email.bodyValues) return '';

	// For PGP/MIME: the encrypted content is in attachments, not body.
	// Return a placeholder — the compose panel will decrypt asynchronously.
	const pgpMimeBlobId = detectPGPMIMEAttachment(email);
	if (pgpMimeBlobId) {
		return `[PGPMIME:${pgpMimeBlobId}]`;
	}

	// For inline PGP: return the PGP block for async decryption.
	if (email.textBody?.length) {
		const partId = email.textBody[0].partId;
		const text = email.bodyValues[partId]?.value ?? '';
		if (text.includes('-----BEGIN PGP MESSAGE-----')) {
			return text;
		}
		// Some servers expose HTML-ish content via textBody; normalize it to plain text.
		if (/<\/?[a-z][\s\S]*>/i.test(text)) {
			return htmlToText(text);
		}
		return text;
	}
	if (email.htmlBody?.length) {
		const partId = email.htmlBody[0].partId;
		const html = email.bodyValues[partId]?.value ?? '';
		if (html.includes('-----BEGIN PGP MESSAGE-----')) {
			return html;
		}
		return htmlToText(html);
	}
	return '';
}

function htmlToText(html: string): string {
	// Preserve readable structure from HTML content for reply/forward context blocks.
	const withBreaks = html
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<\/p>/gi, '\n')
		.replace(/<\/div>/gi, '\n')
		.replace(/<\/li>/gi, '\n')
		.replace(/<li[^>]*>/gi, '- ')
		.replace(/<\/h[1-6]>/gi, '\n')
		.replace(/<blockquote[^>]*>/gi, '\n')
		.replace(/<\/blockquote>/gi, '\n');

	const stripped = withBreaks
		.replace(/<style[\s\S]*?<\/style>/gi, '')
		.replace(/<script[\s\S]*?<\/script>/gi, '')
		.replace(/<[^>]+>/g, '');

	return decodeEntities(stripped)
		.replace(/\r/g, '')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

const subjectPrefixRE = /^(\s*(re|fwd?|aw|sv|vs)\s*:\s*)+/i;

function normalizeSubject(subj: string, replyMode: 'reply' | 'forward'): string {
	const stripped = subj.replace(subjectPrefixRE, '').trim();
	return replyMode === 'forward' ? `Fwd: ${stripped}` : `Re: ${stripped}`;
}

function decodeEntities(text: string): string {
	return text
		.replace(/&nbsp;/gi, ' ')
		.replace(/&amp;/gi, '&')
		.replace(/&lt;/gi, '<')
		.replace(/&gt;/gi, '>')
		.replace(/&quot;/gi, '"')
		.replace(/&#39;/gi, "'");
}

export const compose = {
	get mode() {
		return mode;
	},
	get view() {
		return view;
	},
	get revision() {
		return revision;
	},
	get to() {
		return to;
	},
	set to(v: string) {
		to = v;
		dirty = true;
	},
	get cc() {
		return cc;
	},
	set cc(v: string) {
		cc = v;
		dirty = true;
	},
	get bcc() {
		return bcc;
	},
	set bcc(v: string) {
		bcc = v;
		dirty = true;
	},
	get subject() {
		return subject;
	},
	set subject(v: string) {
		subject = v;
		dirty = true;
	},
	get body() {
		return body;
	},
	set body(v: string) {
		body = v;
		dirty = true;
	},
	get htmlBody() {
		return htmlBody;
	},
	get quotesEncrypted() {
		return quotesEncrypted;
	},
	get encryptedDraftBody() {
		return encryptedDraftBody;
	},
	set encryptedDraftBody(v: string) {
		encryptedDraftBody = v;
	},
	get draftId() {
		return draftId;
	},
	set draftId(v: string | null) {
		draftId = v;
	},
	get attachments() {
		return attachments;
	},
	set attachments(v: AttachmentInput[]) {
		attachments = v;
		dirty = true;
	},
	addAttachment(v: AttachmentInput) {
		attachments = [...attachments, v];
		dirty = true;
	},
	removeAttachment(blobId: string) {
		attachments = attachments.filter((a) => a.blobId !== blobId);
		rawAttachmentData.delete(blobId);
		dirty = true;
	},
	storeRawData(blobId: string, data: Uint8Array) {
		rawAttachmentData.set(blobId, data);
	},
	getRawData(blobId: string): Uint8Array | undefined {
		return rawAttachmentData.get(blobId);
	},
	clearAttachments() {
		attachments = [];
		rawAttachmentData.clear();
		dirty = true;
	},
	consumePendingForwardAttachments(): Array<{
		name: string;
		type: string;
		size: number;
		data: Uint8Array;
	}> {
		const atts = pendingForwardAtts;
		pendingForwardAtts = [];
		return atts;
	},
	get inReplyTo() {
		return inReplyTo;
	},
	get references() {
		return references;
	},
	get parentEmailId() {
		return parentEmailId;
	},
	get sending() {
		return sending;
	},
	set sending(v: boolean) {
		sending = v;
	},
	get saving() {
		return saving;
	},
	set saving(v: boolean) {
		saving = v;
	},
	get dirty() {
		return dirty;
	},
	set dirty(v: boolean) {
		dirty = v;
	},
	get lastSavedAt() {
		return lastSavedAt;
	},
	set lastSavedAt(v: Date | null) {
		lastSavedAt = v;
	},

	openNew() {
		reset();
		mode = 'new';
		view = 'open';
		startAutoSave();
	},

	/**
	 * Open compose pre-filled from an externally-built draft (e.g. the AI
	 * assistant's `create_draft` proposal). Supplying both `bodyText` and
	 * `bodyHtml` keeps the rich/plain pair in sync; if only `bodyText` is
	 * supplied, htmlBody falls back to a paragraphified version of the
	 * plain text so TipTap renders something reasonable.
	 */
	openWithDraft(input: {
		to?: string;
		cc?: string;
		bcc?: string;
		subject?: string;
		bodyText?: string;
		bodyHtml?: string;
	}) {
		reset();
		mode = 'new';
		if (input.to) to = input.to;
		if (input.cc) cc = input.cc;
		if (input.bcc) bcc = input.bcc;
		if (input.subject) subject = input.subject;
		if (input.bodyText) body = input.bodyText;
		if (input.bodyHtml) htmlBody = input.bodyHtml;
		dirty = !!(
			input.to ||
			input.cc ||
			input.bcc ||
			input.subject ||
			input.bodyText ||
			input.bodyHtml
		);
		view = 'open';
		startAutoSave();
	},

	/**
	 * Apply a partial revision to the open compose without resetting any
	 * field the caller didn't touch. Bumps `revision` so ComposePanel's
	 * editor re-syncs from the freshly-mutated state. Used by Amal's
	 * `revise_draft` tool — propose-then-commit isn't appropriate for
	 * revisions because compose is already "the proposal".
	 */
	applyRevision(input: {
		to?: string;
		cc?: string;
		bcc?: string;
		subject?: string;
		bodyText?: string;
		bodyHtml?: string;
	}) {
		if (input.to !== undefined) to = input.to;
		if (input.cc !== undefined) cc = input.cc;
		if (input.bcc !== undefined) bcc = input.bcc;
		if (input.subject !== undefined) subject = input.subject;
		if (input.bodyText !== undefined) body = input.bodyText;
		if (input.bodyHtml !== undefined) htmlBody = input.bodyHtml;
		dirty = true;
		revision++;
	},

	openReply(
		email: Email,
		decryptedBody?: string,
		decryptedHtml?: string,
		arrivedEncrypted?: boolean
	) {
		reset();
		mode = 'reply';
		quotesEncrypted = quotesEncryptedMail(decryptedBody, decryptedHtml, arrivedEncrypted);
		const replyTo = email.from?.[0];
		if (replyTo) {
			to = replyTo.name ? `${replyTo.name} <${replyTo.email}>` : replyTo.email;
		}
		subject = normalizeSubject(email.subject, 'reply');

		const htmlContent = decryptedHtml || getEmailHTML(email);
		if (htmlContent) {
			htmlBody = buildReplyHTML(email, htmlContent);
			body = buildReplyBody(email, decryptedBody);
		} else {
			body = buildReplyBody(email, decryptedBody);
		}

		if (email.id) {
			parentEmailId = email.id;
			inReplyTo = [email.id];
			references = [email.id];
		}
		view = 'open';
		startAutoSave();
	},

	openReplyAll(
		email: Email,
		currentUserEmail: string,
		decryptedBody?: string,
		decryptedHtml?: string,
		arrivedEncrypted?: boolean
	) {
		reset();
		mode = 'replyAll';
		quotesEncrypted = quotesEncryptedMail(decryptedBody, decryptedHtml, arrivedEncrypted);
		const replyTo = email.from?.[0];
		if (replyTo) {
			to = replyTo.name ? `${replyTo.name} <${replyTo.email}>` : replyTo.email;
		}
		// Add all other To and CC recipients except current user and sender
		const self = currentUserEmail.toLowerCase();
		const sender = replyTo?.email?.toLowerCase() ?? '';
		const others = [...(email.to ?? []), ...(email.cc ?? [])]
			.filter((a) => a.email.toLowerCase() !== self && a.email.toLowerCase() !== sender)
			.map((a) => (a.name ? `${a.name} <${a.email}>` : a.email));
		if (others.length > 0) {
			cc = others.join(', ');
		}
		subject = normalizeSubject(email.subject, 'reply');

		const htmlContent = decryptedHtml || getEmailHTML(email);
		if (htmlContent) {
			htmlBody = buildReplyHTML(email, htmlContent);
			body = buildReplyBody(email, decryptedBody);
		} else {
			body = buildReplyBody(email, decryptedBody);
		}

		if (email.id) {
			parentEmailId = email.id;
			inReplyTo = [email.id];
			references = [email.id];
		}
		view = 'open';
		startAutoSave();
	},

	openForward(
		email: Email,
		decryptedBody?: string,
		decryptedHtml?: string,
		forwardAttachments?: Array<{ name: string; type: string; size: number; data: Uint8Array }>,
		arrivedEncrypted?: boolean
	) {
		reset();
		mode = 'forward';
		quotesEncrypted = quotesEncryptedMail(decryptedBody, decryptedHtml, arrivedEncrypted);
		subject = normalizeSubject(email.subject, 'forward');

		// Prefer HTML for forwarding (preserves formatting, images, layout)
		const htmlContent = decryptedHtml || getEmailHTML(email);
		if (htmlContent) {
			htmlBody = buildForwardHTML(email, htmlContent);
			body = buildForwardBody(email, decryptedBody);
		} else {
			body = buildForwardBody(email, decryptedBody);
		}

		if (forwardAttachments?.length) {
			pendingForwardAtts = forwardAttachments;
		}

		view = 'open';
		startAutoSave();
	},

	openDraft(email: Email) {
		reset();
		mode = 'draft';
		to = formatAddresses(email.to ?? []);
		cc = formatAddresses(email.cc ?? []);
		subject = email.subject ?? '';
		const rawBody = getEmailText(email);
		// If encrypted, store separately so TipTap never sees the PGP armor
		if (rawBody.includes('-----BEGIN PGP MESSAGE-----')) {
			body = '';
			encryptedDraftBody = rawBody;
		} else {
			body = stripTrailingSignature(rawBody);
			encryptedDraftBody = '';
		}
		draftId = email.id;
		attachments = (email.attachments ?? [])
			.filter((part) => !!part.blobId)
			.map((part) => ({
				blobId: part.blobId!,
				name: part.name || 'attachment',
				size: part.size || 0,
				contentType: part.type || 'application/octet-stream'
			}));
		inReplyTo = email.inReplyTo ?? [];
		references = email.references ?? [];
		parentEmailId = email.inReplyTo?.[email.inReplyTo.length - 1] ?? null;
		view = 'open';
		startAutoSave();
	},

	get isOpen() {
		return view === 'open';
	},

	/** Close compose and clear the entire right panel. */
	close() {
		const wasDraft = mode === 'draft';
		view = 'closed';
		stopAutoSave();
		mail.clearSelection();
		if (wasDraft) {
			void mail.refreshDraftThreadIndex();
		}
	},

	/** Dismiss compose without clearing mail selection (used when navigating to another email). */
	dismiss() {
		const wasDraft = mode === 'draft';
		view = 'closed';
		stopAutoSave();
		if (wasDraft) {
			void mail.refreshDraftThreadIndex();
		}
	}
};

/**
 * Message bodies in the message viewer: which body part to render, which parts are not real
 * attachments, where the quoted history starts, the plain text handed to replies and to the
 * assistant, and the source shown when the server cannot give the raw message.
 *
 * Nothing here sanitizes. HTML that is rendered goes through sanitizeMessageHTML first.
 */
import { detectQuoteBoundary } from '@faral/core/sanitize';
import type { Email, EmailSourceResponse } from '$lib/api/types.js';
import { formatAddresses } from './mail-format.js';

/** The value of the message's first text/plain part, or ''. */
export function textBodyValue(email: Email): string {
	if (!email?.bodyValues || !email.textBody?.length) return '';
	const partId = email.textBody[0].partId;
	return email.bodyValues[partId]?.value ?? '';
}

/** The value of the message's first text/html part, or ''. */
export function htmlBodyValue(email: Email): string {
	if (!email?.bodyValues || !email.htmlBody?.length) return '';
	const partId = email.htmlBody[0].partId;
	return email.bodyValues[partId]?.value ?? '';
}

/**
 * Whether to render the text part instead of the HTML part. Some servers generate a bare HTML
 * part for a text message, in which its line breaks collapse; when the HTML has no structure,
 * or only repeats a multi-line text part word for word, the text part reads better.
 */
export function shouldPreferTextBody(textValue: string, htmlValue: string): boolean {
	if (!textValue) return false;
	if (!htmlValue) return true;

	const hasStructuralTags = /<(br|p|div|li|blockquote|pre|table|tr|td|ul|ol|hr|h[1-6])\b/i.test(
		htmlValue
	);
	if (!hasStructuralTags) return true;

	const htmlAsText = htmlValue
		.replace(/<style[\s\S]*?<\/style>/gi, '')
		.replace(/<script[\s\S]*?<\/script>/gi, '')
		.replace(/<[^>]+>/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	const plainAsText = textValue.replace(/\s+/g, ' ').trim();

	return /[\r\n]/.test(textValue) && htmlAsText === plainAsText;
}

/** MIME types that are cryptographic signature or envelope parts, not real attachments. */
const SIGNATURE_TYPES = new Set([
	'application/pgp-signature',
	'application/pgp-encrypted',
	'application/pkcs7-signature',
	'application/x-pkcs7-signature'
]);

const SIGNATURE_NAMES = new Set(['smime.p7s', 'signature.asc']);

/**
 * Whether a MIME part is a signature, a PGP/MIME envelope or version part, or a tiny unnamed
 * structural part: something the attachment list leaves out.
 */
export function isSignaturePart(a: { type?: string; name?: string; size?: number }): boolean {
	if (SIGNATURE_TYPES.has(a.type ?? '')) return true;
	if (SIGNATURE_NAMES.has((a.name ?? '').toLowerCase())) return true;
	if (a.type === 'application/octet-stream' && a.name?.endsWith('.asc')) return true;
	if (a.size !== undefined && a.size <= 20 && !a.name) return true;
	return false;
}

/** When the message arrived, else when it was sent, in epoch milliseconds; 0 when neither is known. */
export function emailTimestamp(email: Email): number {
	const received = email.receivedAt ? new Date(email.receivedAt).getTime() : Number.NaN;
	if (Number.isFinite(received)) return received;
	const sent = email.sentAt ? new Date(email.sentAt).getTime() : Number.NaN;
	if (Number.isFinite(sent)) return sent;
	return 0;
}

export interface ProcessedBody {
	main: string;
	quoted: string;
}

/** The body split where the quoted history starts; `quoted` is '' when there is none. */
export function processBody(body: string): ProcessedBody {
	const boundary = detectQuoteBoundary(body);
	if (boundary !== null) {
		return { main: body.substring(0, boundary), quoted: body.substring(boundary) };
	}
	return { main: body, quoted: '' };
}

/**
 * The plain text of a body for the assistant: block ends become line breaks, list items get a
 * "- " bullet, tags are dropped and common entities decoded.
 */
export function htmlToPlainText(html: string): string {
	return html
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<\/p>/gi, '\n')
		.replace(/<\/div>/gi, '\n')
		.replace(/<\/li>/gi, '\n')
		.replace(/<li[^>]*>/gi, '- ')
		.replace(/<\/h[1-6]>/gi, '\n')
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
}

/**
 * The plain text of a decrypted body for a reply or forward, or undefined when it has none.
 * It is htmlToPlainText without the `&nbsp;` step: a non-breaking space stays as the entity.
 */
export function replyTextFromHTML(html: string): string | undefined {
	return (
		html
			.replace(/<br\s*\/?>/gi, '\n')
			.replace(/<\/p>/gi, '\n')
			.replace(/<\/div>/gi, '\n')
			.replace(/<\/li>/gi, '\n')
			.replace(/<li[^>]*>/gi, '- ')
			.replace(/<\/h[1-6]>/gi, '\n')
			.replace(/<style[\s\S]*?<\/style>/gi, '')
			.replace(/<script[\s\S]*?<\/script>/gi, '')
			.replace(/<[^>]+>/g, '')
			.replace(/&lt;/g, '<')
			.replace(/&gt;/g, '>')
			.replace(/&amp;/g, '&')
			.replace(/&quot;/g, '"')
			.replace(/&#39;/g, "'")
			.replace(/\n{3,}/g, '\n\n')
			.trim() || undefined
	);
}

/** HTML as text for the reconstructed source: tags become spaces, block ends line breaks. */
function sourceHTMLToText(html: string): string {
	return html
		.replace(/<style[\s\S]*?<\/style>/gi, '')
		.replace(/<script[\s\S]*?<\/script>/gi, '')
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
		.replace(/<[^>]+>/g, ' ')
		.replace(/&nbsp;/g, ' ')
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&amp;/g, '&')
		.replace(/\r/g, '')
		.replace(/[ \t]+\n/g, '\n')
		.replace(/\n{3,}/g, '\n\n')
		.trim();
}

function bodyTextForSource(email: Email): string {
	const textPartId = email.textBody?.[0]?.partId;
	if (textPartId && email.bodyValues?.[textPartId]?.value) {
		return email.bodyValues[textPartId].value;
	}
	const htmlPartId = email.htmlBody?.[0]?.partId;
	if (htmlPartId && email.bodyValues?.[htmlPartId]?.value) {
		return sourceHTMLToText(email.bodyValues[htmlPartId].value);
	}
	return '';
}

/**
 * A message source rebuilt from what the client holds, for when the server cannot return the
 * raw message: the main headers that have a value, a blank line, and the body as plain text,
 * with CRLF line ends.
 */
export function buildSyntheticSource(email: Email): EmailSourceResponse {
	const headers = [] as { name: string; value: string }[];
	const push = (name: string, value: string | undefined) => {
		const v = (value ?? '').trim();
		if (v) headers.push({ name, value: v });
	};

	push('From', formatAddresses(email.from));
	push('To', formatAddresses(email.to));
	push('Cc', formatAddresses(email.cc));
	push('Subject', email.subject ?? '');
	push('Date', email.receivedAt ? new Date(email.receivedAt).toUTCString() : '');
	push('Message-ID', email.messageId?.[0] ?? '');
	push('In-Reply-To', email.inReplyTo?.join(' ') ?? '');
	push('References', email.references?.join(' ') ?? '');
	push('MIME-Version', '1.0');
	push('Content-Type', 'text/plain; charset=UTF-8');

	const body = bodyTextForSource(email);
	const source =
		`${headers.map((h) => `${h.name}: ${h.value}`).join('\r\n')}\r\n\r\n${body}`.trimEnd() + '\r\n';

	return {
		emailId: email.id,
		blobId: email.blobId ?? '',
		contentType: 'message/rfc822',
		headers,
		source
	};
}

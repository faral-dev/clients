/**
 * The print document for a conversation: one article per message under a heading with the
 * subject, a light print stylesheet, and a footer with the print time and page numbers.
 *
 * Every header value, attachment name and the subject are escaped here. Message bodies are
 * passed in as HTML that the viewer has already sanitized and stripped of remote content.
 */
import { escapeHTML } from '$lib/links/doc-render.js';
import { formatFileSize } from './mail-format.js';

export interface PrintMessage {
	from: string;
	to: string;
	cc: string;
	date: string;
	/** The sanitized body HTML, as printed. */
	bodyHTML: string;
	/** The body's length as text, which decides whether the message may break across pages. */
	bodyTextLength: number;
	attachments: { name: string; size: number }[];
}

/** A message this short is kept on one page. */
const SHORT_MESSAGE_CHARS = 420;

/** One message as an article: its header lines, its body, and its attachment list. */
export function printMessageHTML(msg: PrintMessage): string {
	const messageClass =
		msg.bodyTextLength <= SHORT_MESSAGE_CHARS ? 'message message-short' : 'message';
	const attachmentsHTML = msg.attachments.length
		? `
						<div class="attachments">
							<strong>Attachments:</strong>
							<ul>
								${msg.attachments.map((a) => `<li>${escapeHTML(a.name)}${a.size ? ` (${escapeHTML(formatFileSize(a.size))})` : ''}</li>`).join('')}
							</ul>
						</div>
					`
		: '';

	return `
					<article class="${messageClass}">
						<header class="meta">
							<div class="meta-row">
								<span class="label">From:</span>
								<span>${escapeHTML(msg.from)}</span>
								<span class="sep">·</span>
								<span class="label">Date:</span>
								<span>${escapeHTML(msg.date)}</span>
							</div>
							<div class="meta-row"><span class="label">To:</span> <span>${escapeHTML(msg.to)}</span></div>
							${msg.cc ? `<div class="meta-row"><span class="label">Cc:</span> <span>${escapeHTML(msg.cc)}</span></div>` : ''}
						</header>
						<section class="body">
							${msg.bodyHTML}
						</section>
						${attachmentsHTML}
					</article>
				`;
}

const PRINT_CSS = [
	':root { color-scheme: light; }',
	'* { box-sizing: border-box; }',
	'body { margin:0; padding:0 0 16mm 0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif; color:#111827; background:#fff; line-height:1.45; }',
	'.thread-head { margin:0 0 10px 0; }',
	'h1 { margin:0; font-size:18pt; line-height:1.2; font-weight:700; color:#111827; }',
	'.sub { margin-top:2px; color:#6b7280; font-size:10pt; }',
	'.messages { margin-top:8px; }',
	'.message { border-bottom:1px solid #e5e7eb; padding:10px 0; break-inside:auto; page-break-inside:auto; }',
	'.message-short { break-inside:avoid; page-break-inside:avoid; }',
	'.meta { margin-bottom:6px; }',
	'.meta-row { margin:1px 0; color:#6b7280; font-size:9.5pt; line-height:1.35; }',
	'.label { display:inline-block; min-width:40px; font-weight:600; color:#4b5563; }',
	'.sep { margin:0 8px; color:#9ca3af; }',
	'.body { color:#111827; font-size:11pt; line-height:1.5; word-break:break-word; overflow-wrap:anywhere; }',
	'.body img,.body video,.body iframe { display:none !important; }',
	'.body blockquote { margin:8px 0; padding-left:8px; border-left:2px solid #d1d5db; color:#6b7280; font-size:9pt; }',
	'.quoted { margin-top:8px; color:#6b7280; font-size:9pt; border-left:2px solid #e5e7eb; padding-left:8px; }',
	'.attachments { margin-top:8px; color:#4b5563; font-size:9.5pt; }',
	'.attachments ul { margin:4px 0 0 16px; padding:0; }',
	'.print-footer { display:none; }',
	'@page { size:auto; margin:12mm 14mm 18mm 14mm; }',
	'@media print {',
	'  body { padding:0 0 12mm 0; }',
	'  .print-footer {',
	'    display:block;',
	'    position:fixed;',
	'    left:0;',
	'    right:0;',
	'    bottom:0;',
	'    height:10mm;',
	'    font-size:8.5pt;',
	'    color:#9ca3af;',
	'    text-align:center;',
	'  }',
	'  .print-footer .meta {',
	'    position:absolute;',
	'    left:14mm;',
	'    bottom:2.5mm;',
	'  }',
	'  .print-footer .pages::after {',
	'    content:"Page " counter(page) " of " counter(pages);',
	'  }',
	'}'
].join('\n');

/**
 * The whole print document: the subject as title and heading, the message count, the
 * messages' articles (`messagesHTML`), and a footer naming when it was printed.
 */
export function printDocumentHTML(opts: {
	subject: string;
	messageCount: number;
	printedAt: string;
	messagesHTML: string;
	/** The Content-Security-Policy of the document: the one of the message frame. */
	policy: string;
}): string {
	const messageCountLabel = `${opts.messageCount} ${opts.messageCount === 1 ? 'message' : 'messages'}`;
	const docParts = [
		'<!doctype html><html><head><meta charset="utf-8"/>',
		// The print window is not a sandboxed frame. With this policy it runs no script and
		// loads nothing that the reader did not allow, whatever is in a message.
		'<meta http-equiv="Content-Security-Policy" content="' + escapeHTML(opts.policy) + '"/>',
		'<title>' + escapeHTML(opts.subject) + ' - Faral Mail<' + '/title>',
		'<' + 'style>' + PRINT_CSS + '<' + '/style>',
		'<' + '/head><' + 'body>',
		'<header class="thread-head">',
		'  <h1>' + escapeHTML(opts.subject) + '</h1>',
		'  <div class="sub">' + escapeHTML(messageCountLabel) + '</div>',
		'</header>',
		'<main class="messages">' + opts.messagesHTML + '</main>',
		'<footer class="print-footer">',
		'  <span class="meta">Printed from Faral Mail · ' + escapeHTML(opts.printedAt) + '</span>',
		'  <span class="pages"></span>',
		'</footer>',
		'<' + '/body><' + '/html>'
	];
	return docParts.join('\n');
}

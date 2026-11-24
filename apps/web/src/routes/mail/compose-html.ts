/**
 * Conversions between the compose editor's HTML and the plain text of a message body.
 *
 * These are string transforms, not sanitizers: HTML that comes from anywhere but the user's
 * typing goes through sanitizeEditorHTML ($lib/utils/compose-editor) first.
 */

/** Escapes text for HTML element content. Quotes stay as they are. */
function escapeHTML(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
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

/**
 * Plain text as editor HTML: one `<div>` per line, escaped, and `<div><br></div>` for an
 * empty line, so the editor keeps every line break. Any line-ending style is accepted.
 */
export function textToHTML(text: string): string {
	if (!text) return '<div><br></div>';
	const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
	return normalized
		.split('\n')
		.map((line) => (line ? `<div>${escapeHTML(line)}</div>` : '<div><br></div>'))
		.join('');
}

/**
 * The plain text of editor or message HTML: block ends and `<br>` become line breaks, list
 * items get a "- " bullet, style and script blocks are dropped, common entities are decoded,
 * and runs of blank lines collapse to one.
 */
export function htmlToText(html: string): string {
	if (!html) return '';
	const withBreaks = html
		.replace(/<br\s*\/?>/gi, '\n')
		.replace(/<\/p>/gi, '\n')
		.replace(/<\/div>/gi, '\n')
		.replace(/<\/li>/gi, '\n')
		.replace(/<li[^>]*>/gi, '- ')
		.replace(/<\/h[1-6]>/gi, '\n')
		.replace(/<blockquote[^>]*>/gi, '\n')
		.replace(/<\/blockquote>/gi, '\n')
		.replace(/<\/tr>/gi, '\n')
		.replace(/<\/table>/gi, '\n');

	const stripped = withBreaks
		.replace(new RegExp('<style[\\s\\S]*?</sty' + 'le>', 'gi'), '')
		.replace(new RegExp('<script[\\s\\S]*?</scr' + 'ipt>', 'gi'), '')
		.replace(/<[^>]+>/g, '');

	return decodeEntities(stripped)
		.replace(/\u00A0/g, ' ')
		.replace(/\r/g, '')
		.replace(/\n{3,}/g, '\n\n')
		.trimEnd();
}

/** Editor HTML with its outer whitespace trimmed and empty blocks kept open with a `<br>`. */
export function normalizeHTML(html: string): string {
	if (!html) return '<p><br></p>';
	const stripped = html
		.replace(/^\s+|\s+$/g, '')
		.replace(/<div><\/div>/gi, '<div><br></div>')
		.replace(/<p><\/p>/gi, '<p><br></p>')
		.trim();
	return stripped || '<p><br></p>';
}

/**
 * The HTML body to send: the fragment in a `<div dir="ltr">`, as Gmail does, since an
 * `<html><body>` wrapper can reset widths in mail clients. A full document is left as it is.
 */
export function wrapHTMLDocument(htmlFragment: string): string {
	const trimmed = htmlFragment.trim();
	if (!trimmed) return '<div dir="ltr"></div>';
	const lower = trimmed.toLowerCase();
	if (lower.includes('<html') && lower.includes('<body')) return trimmed;
	return `<div dir="ltr">${trimmed}</div>`;
}

/**
 * The editor's content: the compose zone, the signature zone, and the quoted original when
 * there is one. The `data-zone` markers let the panel find each part again.
 */
export function buildEditorHTML(composeHtml: string, sigHtml: string, quotedHtml: string): string {
	return (
		`<div data-zone="compose">${composeHtml}</div>` +
		`<div data-zone="signature" style="margin-top:12px;font-size:13px;">${sigHtml}</div>` +
		(quotedHtml
			? `<div data-zone="quoted" style="margin-top:16px;color:var(--color-text-secondary);">${quotedHtml}</div>`
			: '')
	);
}

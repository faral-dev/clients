// Plain-text mail rendering and quote detection, shared by the apps.
//
// There is deliberately no HTML sanitizer here. Untrusted mail HTML goes through DOMPurify
// (apps/web/src/lib/utils/sanitize.ts) or a sandboxed iframe with a CSP, never through regexes.

// Detect Outlook-style "-----Original Message-----" or "---------- Forwarded message ----------" separators
const ORIGINAL_MSG_RE = /^-{3,}\s*Original Message\s*-{3,}$/i;
const FORWARDED_MSG_RE = /^-{3,}\s*Forwarded message\s*-{3,}$/i;
const ON_WROTE_RE = /^On .+ wrote:$/;

function isQuoteSeparator(line: string): boolean {
	const trimmed = line.trim();
	return (
		ORIGINAL_MSG_RE.test(trimmed) || FORWARDED_MSG_RE.test(trimmed) || ON_WROTE_RE.test(trimmed)
	);
}

export function plainTextToHTML(text: string): string {
	const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
	const lines = normalized.split('\n');
	const result: string[] = [];
	let i = 0;

	while (i < lines.length) {
		const line = lines[i];
		const quoteDepth = getQuoteDepth(line);

		if (quoteDepth > 0) {
			// Collect consecutive quoted lines at same or deeper depth
			const quotedBlock = collectQuotedBlock(lines, i);
			result.push(buildBlockquote(quotedBlock.lines, quotedBlock.minDepth));
			i = quotedBlock.endIndex;
		} else if (isQuoteSeparator(line)) {
			// Everything from this separator onward is quoted — wrap in blockquote
			const remaining = lines.slice(i).join('\n');
			const innerHTML = escapeHTML(remaining)
				.split('\n')
				.map((l) => (l.trim() === '' ? '<br>' : `<p style="margin:0 0 0.25em 0">${l}</p>`))
				.join('');
			result.push(
				`<blockquote style="border-left:2px solid var(--color-border-primary);margin:8px 0;padding:4px 0 4px 12px;color:var(--color-text-secondary)">${innerHTML}</blockquote>`
			);
			break; // consumed all remaining lines
		} else {
			const escaped = escapeHTML(line);
			if (escaped.trim() === '') {
				result.push('<br>');
			} else {
				result.push(`<p style="margin:0 0 0.25em 0">${escaped}</p>`);
			}
			i++;
		}
	}

	return result.join('');
}

function getQuoteDepth(line: string): number {
	let depth = 0;
	let pos = 0;
	while (pos < line.length) {
		if (line[pos] === '>') {
			depth++;
			pos++;
			if (line[pos] === ' ') pos++; // skip optional space after >
		} else if (line[pos] === ' ') {
			pos++; // skip leading whitespace
		} else {
			break;
		}
	}
	return depth;
}

function stripQuotePrefix(line: string, depth: number): string {
	let stripped = line;
	for (let d = 0; d < depth; d++) {
		stripped = stripped.replace(/^\s*>\s?/, '');
	}
	return stripped;
}

interface QuotedBlock {
	lines: { text: string; depth: number }[];
	minDepth: number;
	endIndex: number;
}

function collectQuotedBlock(lines: string[], startIndex: number): QuotedBlock {
	const block: { text: string; depth: number }[] = [];
	let minDepth = Infinity;
	let i = startIndex;

	while (i < lines.length) {
		const depth = getQuoteDepth(lines[i]);
		if (depth === 0 && lines[i].trim() !== '') break;
		// Allow empty lines within quoted blocks
		if (depth === 0 && lines[i].trim() === '') {
			// Peek ahead — if next non-empty line is also quoted, include this blank line
			let nextQuoted = false;
			for (let j = i + 1; j < lines.length && j < i + 3; j++) {
				if (getQuoteDepth(lines[j]) > 0) {
					nextQuoted = true;
					break;
				}
				if (lines[j].trim() !== '') break;
			}
			if (!nextQuoted) break;
			block.push({ text: '', depth: 1 });
			i++;
			continue;
		}
		if (depth < minDepth) minDepth = depth;
		block.push({ text: lines[i], depth });
		i++;
	}

	return { lines: block, minDepth: minDepth === Infinity ? 1 : minDepth, endIndex: i };
}

function buildBlockquote(lines: { text: string; depth: number }[], baseDepth: number): string {
	const innerLines: string[] = [];

	for (const { text, depth } of lines) {
		const stripped = stripQuotePrefix(text, baseDepth);
		const remaining = depth - baseDepth;

		if (remaining > 0) {
			// Re-add remaining > prefixes for nested processing
			const prefix = '> '.repeat(remaining);
			innerLines.push(prefix + stripped);
		} else {
			innerLines.push(stripped);
		}
	}

	// Recursively process inner content
	const innerHTML = plainTextToHTML(innerLines.join('\n'));

	return `<blockquote style="border-left:2px solid var(--color-border-primary);margin:8px 0;padding:4px 0 4px 12px;color:var(--color-text-secondary)">${innerHTML}</blockquote>`;
}

function escapeHTML(text: string): string {
	return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// --- Quote boundary detection for HTML email bodies ---

// Priority-ordered patterns for detecting where quoted content starts in HTML bodies.
const OUTLOOK_DIV_RE = /<div[^>]*(?:class=["'][^"']*divRplyFwdMsg|id=["']divRplyFwdMsg)/i;
const GMAIL_QUOTE_RE = /<div[^>]*class=["'][^"']*gmail_quote/i;
const THUNDERBIRD_RE = /<div[^>]*class=["'][^"']*moz-cite-prefix/i;
const BLOCKQUOTE_RE = /<blockquote/i;
const HTML_SEPARATOR_RE =
	/(?:<br\s*\/?\s*>\s*)*(?:<(?:p|div)[^>]*>\s*)?-{3,}\s*(?:Original\s+Message|Forwarded\s+message)\s*-{3,}/i;
// Gmail-style "On {date}, {name} wrote:"
const ATTRIBUTION_RE = /<(?:p|div)[^>]*>[^<]*On\s.+wrote:\s*<\/(?:p|div)>/i;
// Apple Mail style "{date}, {name} <{email}>:"
const APPLE_ATTRIBUTION_RE = /<(?:p|div)[^>]*>[^<]*\d{1,2}\s\w+\s\d{4}.*?<[^>]+>:\s*<\/(?:p|div)>/i;

/**
 * Detect where quoted content starts in an HTML email body.
 * Returns the character index where the quoted block begins, or null if no quote found.
 *
 * If the email contains inline replies (substantial content after the quoted block ends),
 * returns null to show the full body unsplit.
 */
export function detectQuoteBoundary(html: string): number | null {
	// Try patterns in priority order
	const patterns: RegExp[] = [
		OUTLOOK_DIV_RE,
		GMAIL_QUOTE_RE,
		THUNDERBIRD_RE,
		BLOCKQUOTE_RE,
		HTML_SEPARATOR_RE,
		ATTRIBUTION_RE,
		APPLE_ATTRIBUTION_RE
	];

	let boundary: number | null = null;

	for (const pattern of patterns) {
		const match = html.match(pattern);
		if (match && match.index !== undefined && match.index > 0) {
			boundary = match.index;
			break;
		}
	}

	if (boundary === null) return null;

	// Inline reply guard: check if there's substantial non-tag content after the quoted block
	const afterQuote = html.substring(boundary);
	// Find the end of the quoted block (closing tag matching the opening)
	let closeIndex = -1;

	if (BLOCKQUOTE_RE.test(afterQuote)) {
		// Find matching </blockquote>
		closeIndex = findClosingTag(afterQuote, 'blockquote');
	} else if (
		OUTLOOK_DIV_RE.test(afterQuote) ||
		GMAIL_QUOTE_RE.test(afterQuote) ||
		THUNDERBIRD_RE.test(afterQuote)
	) {
		// Find the closing </div> for the quote div
		closeIndex = findClosingTag(afterQuote, 'div');
	}

	if (closeIndex > 0) {
		const remaining = afterQuote.substring(closeIndex);
		const textContent = remaining.replace(/<[^>]+>/g, '').trim();
		if (textContent.length > 50) {
			// Substantial content after quote — inline reply, don't split
			return null;
		}
	}

	return boundary;
}

/**
 * Find the closing tag index for a given tag name, accounting for nesting.
 */
function findClosingTag(html: string, tagName: string): number {
	const openRE = new RegExp(`<${tagName}[\\s>]`, 'gi');
	let depth = 0;

	// We know the first tag opens it
	const firstOpen = html.match(openRE);
	if (!firstOpen) return -1;

	const allTags = new RegExp(`</?${tagName}[\\s>/]`, 'gi');
	let match: RegExpExecArray | null;

	while ((match = allTags.exec(html)) !== null) {
		if (match[0].startsWith('</')) {
			depth--;
			if (depth === 0) {
				// Find end of this closing tag
				const closeEnd = html.indexOf('>', match.index) + 1;
				return closeEnd;
			}
		} else {
			depth++;
		}
	}

	return -1;
}

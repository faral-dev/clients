import { marked } from 'marked';
import { sanitizeHTML } from '$lib/utils/sanitize.js';

/**
 * Render a markdown string to HTML. Used for two surfaces:
 *   - The assistant's chat bubbles in AgentPanel.
 *   - The body of a draft proposal that gets pushed into the rich-text
 *     compose surface.
 *
 * `gfm: true` enables fenced code, tables, autolinks, etc. `breaks: true`
 * promotes single newlines to <br> so plain-text email-style line breaks
 * survive the round-trip.
 *
 * `marked` passes raw HTML in the input straight through, and the assistant's text can echo
 * content from mail it read. The result is rendered with {@html} on the app's own origin, where
 * the keys are, so it is sanitized: no script, handler, form or `javascript:` link, and no
 * `<style>` block that could restyle the app. No image is fetched either: a mail can tell the
 * model to answer with an image whose address holds text from the mailbox, and the browser
 * would deliver it.
 */
export function markdownToHTML(text: string): string {
	const html = marked.parse(text, { gfm: true, breaks: true, async: false });
	return sanitizeHTML(typeof html === 'string' ? html : '', {
		styles: 'none',
		remoteImages: false
	});
}

/**
 * Best-effort markdown stripping for plaintext-only surfaces (e.g. the
 * text/plain MIME part of an email). Removes the markers that obviously
 * don't belong in plain text. Numbered list numbers are preserved.
 */
export function stripMarkdown(text: string): string {
	return text
		.replace(/(\*\*|__)(.*?)\1/g, '$2') // **bold** / __bold__
		.replace(/(\*|_)(.*?)\1/g, '$2') // *italic* / _italic_
		.replace(/`([^`]+)`/g, '$1') // `code`
		.replace(/^#{1,6}\s+/gm, '') // # heading
		.replace(/^\s*[-*+]\s+/gm, '') // - bullet
		.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)'); // [text](url)
}

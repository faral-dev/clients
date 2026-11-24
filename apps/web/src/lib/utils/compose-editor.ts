/**
 * The compose editor's document, and the quoted original it shows on reply and forward.
 *
 * The editor is an iframe on the app's origin. A reply quotes the original's HTML into it, so
 * without a policy every remote image in the original loads the moment the reader clicks Reply,
 * and the sender learns the message was read even when the reader never allowed images. The
 * editor document therefore carries the same image policy as the message frame: nothing remote
 * loads. The quote keeps its original `src`s, so the recipient of the reply still sees them.
 */
import { imageCSP } from './remote-content.js';
import { sanitizeHTML } from './sanitize.js';

/** The editor document: its CSS, and a policy that blocks every remote fetch. */
export function editorDocument(css: string): string {
	return (
		'<!doctype html><html><head><meta charset="utf-8">' +
		`<meta http-equiv="Content-Security-Policy" content="${imageCSP(false)}">` +
		`<style>${css}</style></head><body contenteditable="true"></body></html>`
	);
}

/**
 * The editor document's CSS for the light or the dark theme: body text, headings, lists,
 * quotes, the signature and quoted zones, and the image resize handles. The iframe does not
 * inherit the app's theme variables, so the colours are written out.
 */
export function editorCSS(isDark: boolean): string {
	const textColor = isDark ? '#e8eaf0' : '#111827';
	const textSecondary = isDark ? '#9ca3b0' : '#6b7280';
	const borderColor = isDark ? '#374151' : '#e5e7eb';
	const accentColor = '#4A7BF7';
	return `
			html { overflow: hidden; }
			body {
				margin: 0; padding: 8px 10px;
				color: ${textColor}; background: transparent;
				font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
				font-size: 14px; line-height: 1.55;
				word-wrap: break-word; overflow-wrap: break-word;
			}
			body { min-height: 48px; outline: none; }
			p { margin: 0 0 0.45em 0; }
			h1 { font-size: 1.35rem; font-weight: 650; margin: 0.25em 0 0.45em; line-height: 1.3; }
			h2 { font-size: 1.15rem; font-weight: 620; margin: 0.25em 0 0.45em; line-height: 1.35; }
			h3 { font-size: 1.05rem; font-weight: 600; margin: 0.2em 0 0.4em; }
			a { color: ${accentColor}; text-decoration: underline; cursor: text; }
			a:hover { cursor: text; }
			img { max-width: 100%; height: auto; }
			ul { padding-left: 1.3rem; margin: 0.35em 0; list-style-type: disc; }
			ol { padding-left: 1.3rem; margin: 0.35em 0; list-style-type: decimal; }
			li { display: list-item; }
			blockquote { border-left: 3px solid ${borderColor}; padding-left: 10px; color: ${textSecondary}; margin: 0.35em 0; }
			code { background: ${isDark ? '#2a2d35' : '#f3f4f6'}; border-radius: 4px; padding: 1px 4px; }
			hr { border: none; border-top: 1px solid ${borderColor}; margin: 0.5em 0; }
			table { border-collapse: collapse; }
			td, th { vertical-align: top; }
			[data-zone="signature"] { margin-top: 12px; font-size: 13px; }
			[data-zone="quoted"] { margin-top: 16px; color: ${textSecondary}; }
			[data-zone="quoted"] a { color: inherit; text-decoration: none; }
			[data-zone="quoted"] table { border-collapse: collapse; }
			[data-zone="quoted"] td, [data-zone="quoted"] th { vertical-align: top; }
			body.cmd-down a { cursor: pointer; }
			.img-select-overlay {
				position: absolute;
				border: 2px solid #4A7BF7;
				pointer-events: none;
				z-index: 10;
				overflow: visible;
			}
			.img-handle {
				position: absolute;
				width: 12px; height: 12px;
				background: white;
				border: 2px solid #4A7BF7;
				border-radius: 50%;
				pointer-events: all;
				z-index: 11;
				box-shadow: 0 1px 3px rgba(0,0,0,0.2);
			}
			.img-handle.nw { top: -6px; left: -6px; cursor: nwse-resize; }
			.img-handle.ne { top: -6px; right: -6px; cursor: nesw-resize; }
			.img-handle.sw { bottom: -6px; left: -6px; cursor: nesw-resize; }
			.img-handle.se { bottom: -6px; right: -6px; cursor: nwse-resize; }
		`;
}

/**
 * The original message as quoted in the editor and in the reply: sanitized, so no script,
 * handler, form or `<meta>` refresh travels with it. Its style blocks are kept, since email
 * layout depends on them.
 */
export function prepareQuote(html: string): string {
	return html ? sanitizeHTML(html, { styles: 'document' }) : html;
}

/**
 * HTML that goes into the editor from anywhere but the user's typing: a decrypted draft, a body
 * drafted by the assistant (which may echo text from a message it read), a signature, or a paste.
 * Sanitized so nothing active reaches the editor or the message it sends. The editor's zone
 * markers (`data-zone`) survive.
 *
 * `styles: 'none'` for a paste, whose style blocks would restyle the whole editor.
 */
export function sanitizeEditorHTML(
	html: string,
	opts: { styles?: 'fragment' | 'none' } = {}
): string {
	if (!html) return html;
	return sanitizeHTML(html, { styles: opts.styles ?? 'fragment', extraAttrs: ['data-zone'] });
}

function escapeHTML(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

/** A pasted URL as a link. The URL is the clipboard's text, so it is escaped, not trusted. */
export function linkHTML(url: string): string {
	const safe = escapeHTML(url);
	return `<a href="${safe}" target="_blank" rel="noopener noreferrer">${safe}</a>`;
}

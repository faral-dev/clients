/**
 * Preparing a message body for display, shared by the mail viewer and the popout.
 *
 * Every body goes through the same steps, in this order, and the sanitizer once more at the
 * end (`messageForDisplay`):
 *  1. `sanitizeHTML`, so nothing active reaches the frame: no script, handler, form, `<meta>`
 *     refresh or `javascript:` link. The frame's sandbox is the second layer, not the only one.
 *  2. Known tracking pixels are dropped.
 *  3. Remote content is removed until the reader allows it for this message
 *     (`blockRemoteContent`), and the frame carries `imageCSP` as well.
 */
import { browser } from '$app/env';
import { sanitizeHTML } from './sanitize.js';
import { blockRemoteContent, type BlockedContent } from './remote-content.js';

/** Sanitizing is not free and the viewer renders often, so recent results are kept. */
const SANITIZED_LIMIT = 100;
const sanitized = new Map<string, string>();

/**
 * A message's own HTML, sanitized for a frame of its own. The message's `<style>` blocks are
 * kept: inside its frame they style only the message.
 */
export function sanitizeMessageHTML(html: string): string {
	if (!html) return html;
	const hit = sanitized.get(html);
	if (hit !== undefined) return hit;
	const clean = sanitizeHTML(html, { styles: 'document' });
	if (sanitized.size >= SANITIZED_LIMIT) {
		const oldest = sanitized.keys().next().value;
		if (oldest !== undefined) sanitized.delete(oldest);
	}
	sanitized.set(html, clean);
	return clean;
}

/** Strip known tracking pixels (1x1, hidden, zero-size images). */
export function stripTrackingPixels(html: string): string {
	return html.replace(/<img\b[^>]*>/gi, (tag) => {
		// 1x1 or 0-size dimensions
		const w = tag.match(/\bwidth\s*=\s*["']?(\d+)/i);
		const h = tag.match(/\bheight\s*=\s*["']?(\d+)/i);
		if (w && h && parseInt(w[1]) <= 1 && parseInt(h[1]) <= 1) return '';
		// display:none or visibility:hidden
		if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(tag)) return '';
		// Common tracker URL patterns, when the image is tiny or has no size
		if (/\b(track|pixel|open|beacon|wf|t\.gif|spacer)\b/i.test(tag)) {
			if (!w && !h) return '';
			if (w && parseInt(w[1]) <= 3 && h && parseInt(h[1]) <= 3) return '';
		}
		return tag;
	});
}

/** The body to put in the frame: without tracking pixels, and without remote content unless allowed. */
export function messageForDisplay(html: string, allowRemote: boolean): BlockedContent {
	const stripped = stripTrackingPixels(html);
	const shown = allowRemote ? { html: stripped, blocked: 0 } : blockRemoteContent(stripped);
	// The sanitizer runs last. The body was cut at the quote boundary and edited with
	// patterns after it was first sanitized; a cut or an edit inside an attribute can leave
	// markup that the sanitizer never saw. Nothing reaches a frame or a print window that
	// did not pass it in its final form.
	return { html: sanitizeMessageHTML(shown.html), blocked: shown.blocked };
}

// The reader's "Load images" decisions, per message, remembered across reloads and shared by the
// viewer and the popout.
const STORAGE_KEY_IMAGES = 'faral:mail:imagesAllowed';
// Enough to cover any realistic reading session; the oldest decisions fall off the end rather
// than growing the entry without limit.
const IMAGES_ALLOWED_LIMIT = 500;

export function readAllowedImages(): string[] {
	if (!browser) return [];
	try {
		const raw = localStorage.getItem(STORAGE_KEY_IMAGES);
		const parsed = raw ? JSON.parse(raw) : [];
		return Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string') : [];
	} catch {
		return [];
	}
}

export function rememberAllowedImages(emailID: string): void {
	if (!browser) return;
	try {
		const ordered = [...readAllowedImages().filter((id) => id !== emailID), emailID];
		localStorage.setItem(STORAGE_KEY_IMAGES, JSON.stringify(ordered.slice(-IMAGES_ALLOWED_LIMIT)));
	} catch {
		// A full or unavailable store costs the reader the memory of this click, nothing more.
	}
}

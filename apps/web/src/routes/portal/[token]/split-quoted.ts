import { sanitizeHTML } from '$lib/utils/sanitize.js';

const MARKERS = ['-----Original Message-----', '--- Original message ---'];

/**
 * Cut a portal message into the new text and the quoted earlier message.
 *
 * A cut through sanitized HTML can land inside a tag or an attribute, and each half is then
 * parsed as something the sanitizer never saw. So each half of an HTML body is sanitized
 * again after the cut; what the cut broke is repaired or removed there.
 */
export function splitQuoted(text: string, isHtml = false): { main: string; quoted: string } {
	const clean = (half: string) =>
		isHtml ? sanitizeHTML(half, { styles: 'none', remoteImages: false }) : half;
	for (const marker of MARKERS) {
		const idx = text.indexOf(marker);
		if (idx >= 0) {
			return { main: clean(text.slice(0, idx).trimEnd()), quoted: clean(text.slice(idx)) };
		}
	}
	return { main: text, quoted: '' };
}

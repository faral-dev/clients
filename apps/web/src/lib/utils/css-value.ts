/**
 * One CSS value from stored content, checked before it is joined into a `style` attribute.
 *
 * A document and a sheet store the look of a paragraph or a cell as attribute values, and a
 * person with edit rights can store any text there. Joined into a style unchecked, a value
 * such as `1; position:fixed; inset:0; background:url(https://host/x)` puts a layer over
 * the window of every reader and makes their browser request an outside address.
 *
 * A value is one declaration value: no `;`, no braces, no comment, no escape, no
 * `!important`, and no function but a colour or `calc`. Anything else is not used.
 */

const SAFE_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'calc']);
const FORBIDDEN = /[;{}\\<>!@]|\/\*|\*\//;

export function cssValue(value: unknown): string | null {
	if (typeof value === 'number') return Number.isFinite(value) ? String(value) : null;
	if (typeof value !== 'string') return null;
	const text = value.trim();
	if (!text || text.length > 200 || FORBIDDEN.test(text)) return null;
	for (const call of text.matchAll(/([a-z-]*)\s*\(/gi)) {
		if (!SAFE_FUNCTIONS.has(call[1].toLowerCase())) return null;
	}
	return text;
}

/** A font family name: letters, digits, spaces, commas and hyphens. Quotes are added by the caller. */
export function cssFontFamily(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const text = value.trim();
	return text && text.length <= 100 && /^[\p{L}\p{N} ,_-]+$/u.test(text) ? text : null;
}

/** `prop:value` for a style, or nothing when the value cannot be used. */
export function cssDeclaration(prop: string, value: unknown): string {
	const safe = cssValue(value);
	return safe === null ? '' : `${prop}:${safe}`;
}

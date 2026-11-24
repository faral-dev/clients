import DOMPurify from 'dompurify';

export { plainTextToHTML, detectQuoteBoundary } from '@faral/core/sanitize';

// Allowed tags for email HTML — no forms, no interactive elements, no embeds.
const ALLOWED_TAGS = [
	// text structure
	'p',
	'br',
	'hr',
	'div',
	'span',
	'pre',
	'code',
	// headings
	'h1',
	'h2',
	'h3',
	'h4',
	'h5',
	'h6',
	// inline formatting
	'strong',
	'b',
	'em',
	'i',
	'u',
	's',
	'del',
	'sub',
	'sup',
	'small',
	// lists
	'ul',
	'ol',
	'li',
	'dl',
	'dt',
	'dd',
	// tables
	'table',
	'thead',
	'tbody',
	'tfoot',
	'tr',
	'td',
	'th',
	'caption',
	'colgroup',
	'col',
	// links
	'a',
	// images (blocked from loading by default via CSP / proxy — tag kept for alt text)
	'img',
	// quotes
	'blockquote',
	'cite',
	// misc
	'abbr',
	'address',
	'details',
	'summary',
	'figure',
	'figcaption',
	'center',
	// email style blocks — their CSS is cleaned by the uponSanitizeElement hook below. FORCE_BODY
	// is not set, so a <style> that opens the fragment is parsed into <head> and dropped.
	'style'
];

// Allowed attributes — no event handlers, no data-* by default.
const ALLOWED_ATTRS = [
	'href',
	'src',
	'alt',
	'title',
	'width',
	'height',
	'align',
	'valign',
	'colspan',
	'rowspan',
	'cellpadding',
	'cellspacing',
	'border',
	'dir',
	'lang',
	// class is useful for quote detection (gmail_quote, moz-cite-prefix, etc.)
	'class'
];

// CSS properties allowed in style attributes. Everything else is stripped.
const ALLOWED_CSS_PROPERTIES = new Set([
	'color',
	'background-color',
	'background',
	'font-size',
	'font-weight',
	'font-style',
	'font-family',
	'text-align',
	'text-decoration',
	'text-indent',
	'text-transform',
	'line-height',
	'letter-spacing',
	'word-spacing',
	'white-space',
	'vertical-align',
	'margin',
	'margin-top',
	'margin-right',
	'margin-bottom',
	'margin-left',
	'padding',
	'padding-top',
	'padding-right',
	'padding-bottom',
	'padding-left',
	'border',
	'border-top',
	'border-right',
	'border-bottom',
	'border-left',
	'border-color',
	'border-style',
	'border-width',
	'border-collapse',
	'border-spacing',
	'border-top-color',
	'border-right-color',
	'border-bottom-color',
	'border-left-color',
	'border-top-style',
	'border-right-style',
	'border-bottom-style',
	'border-left-style',
	'border-top-width',
	'border-right-width',
	'border-bottom-width',
	'border-left-width',
	'border-radius',
	'border-top-left-radius',
	'border-top-right-radius',
	'border-bottom-left-radius',
	'border-bottom-right-radius',
	'width',
	'max-width',
	'min-width',
	'height',
	'max-height',
	'min-height',
	'display',
	'float',
	'clear',
	'list-style',
	'list-style-type',
	'table-layout',
	'overflow',
	'overflow-wrap',
	'word-break',
	'word-wrap',
	'mso-table-lspace',
	'mso-table-rspace'
]);

// CSS values that could exfiltrate data or execute code.
const DANGEROUS_CSS_VALUE = /url\s*\(|expression\s*\(|javascript:|@import|-moz-binding/i;

/** The CSS functions a value may use: colours, lengths and gradients. None loads anything. */
const SAFE_CSS_FUNCTIONS = new Set([
	'rgb',
	'rgba',
	'hsl',
	'hsla',
	'calc',
	'min',
	'max',
	'clamp',
	'linear-gradient',
	'radial-gradient',
	'repeating-linear-gradient',
	'repeating-radial-gradient'
]);

/** What can load an address from a style sheet when it is still there after the cleaning. */
const CSS_LOADS_ADDRESS = /(?:url|image-set|cross-fade|image|element|src)\s*\(/i;

// Inline images: allow raster data: URIs only. data:image/svg+xml is excluded —
// SVG can embed scripts/external references, so it's not treated as a safe image.
const SAFE_IMG_SRC =
	/^(?:https?:|cid:|data:image\/(?:png|jpe?g|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon))/i;

/** An image that arrived with the content itself: nothing is fetched to show it. */
const INLINE_IMG_SRC =
	/^(?:cid:|data:image\/(?:png|jpe?g|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon))/i;

function sanitizeCSSValue(prop: string, value: string): string | null {
	if (!ALLOWED_CSS_PROPERTIES.has(prop)) return null;
	// CSS reads `u\72l(` as `url(`. No value this filter allows needs an escape, so a
	// backslash is refused instead of decoded.
	if (value.includes('\\')) return null;
	if (DANGEROUS_CSS_VALUE.test(value)) return null;
	// A function that is not known to be harmless is refused. `image-set("https://…")`,
	// `cross-fade(…)` and `image(…)` load an address with no `url(` in the value.
	for (const call of value.matchAll(/([a-z-]+)\s*\(/gi)) {
		if (!SAFE_CSS_FUNCTIONS.has(call[1].toLowerCase())) return null;
	}
	// Block position trickery
	if (prop === 'display' && /fixed|sticky/i.test(value)) return null;
	return value;
}

function sanitizeStyleAttribute(style: string): string {
	const parts: string[] = [];
	// Split by semicolons, parse each declaration
	for (const decl of style.split(';')) {
		const colonIdx = decl.indexOf(':');
		if (colonIdx < 0) continue;
		const prop = decl.substring(0, colonIdx).trim().toLowerCase();
		const value = decl.substring(colonIdx + 1).trim();
		if (!prop || !value) continue;
		const clean = sanitizeCSSValue(prop, value);
		if (clean !== null) {
			parts.push(`${prop}: ${clean}`);
		}
	}
	return parts.join('; ');
}

/**
 * Sanitize email HTML using DOMPurify with email-specific hardening.
 *
 * - Strips all scripts, event handlers, and dangerous tags
 * - Enforces target="_blank" rel="noopener noreferrer" on all links
 * - Strips dangerous CSS (url(), expression(), position:fixed, etc.)
 * - Blocks javascript: and data: URIs in href/src
 * - Removes form elements and interactive widgets
 *
 * `styles` decides what happens to `<style>` blocks:
 * - `'fragment'` (the default) keeps a block inside the body and drops one that opens the
 *   fragment, which the parser puts in `<head>`.
 * - `'document'` keeps them all, including a whole message's `<head>` styles. Use it only for
 *   HTML rendered in its own frame, where the CSS cannot reach the app.
 * - `'none'` drops them all. Use it for HTML rendered into the app's own page, where a style
 *   block would restyle the page around it.
 *
 * `remoteImages: false` keeps only images that arrived inside the content (`data:`, `cid:`)
 * and drops every image the browser would have to fetch. Use it for HTML rendered into the
 * app's own page that somebody else, or a language model, wrote: a fetched image tells its
 * server who opened the content and when, and its address can carry text out of the app.
 * Mail is not rendered that way; the viewer withholds remote images itself and offers them
 * (remote-content.ts).
 */
export function sanitizeHTML(
	html: string,
	opts: {
		styles?: 'fragment' | 'document' | 'none';
		extraAttrs?: string[];
		remoteImages?: boolean;
	} = {}
): string {
	const styles = opts.styles ?? 'fragment';
	const imageRule = opts.remoteImages === false ? INLINE_IMG_SRC : SAFE_IMG_SRC;
	// Hook: preserve email table layout attributes that DOMPurify strips
	const EMAIL_LAYOUT_ATTRS = new Set([
		'width',
		'height',
		'align',
		'valign',
		'cellspacing',
		'cellpadding',
		'border',
		'bgcolor',
		'background'
	]);
	DOMPurify.addHook('uponSanitizeAttribute', (_node, data) => {
		if (EMAIL_LAYOUT_ATTRS.has(data.attrName)) {
			data.forceKeepAttr = true;
		}
	});

	// Hook: sanitize <style> tag contents
	DOMPurify.addHook('uponSanitizeElement', (node, data) => {
		if (data.tagName === 'style' && node.textContent) {
			// Strip dangerous CSS constructs from style blocks
			// Escapes first: CSS reads `u\72l(` as `url(`, which the patterns below would miss.
			node.textContent = node.textContent
				.replace(/\\/g, '')
				.replace(/@import\b[^;]*;?/gi, '')
				.replace(/url\s*\([^)]*\)/gi, '')
				.replace(/expression\s*\([^)]*\)/gi, '')
				.replace(/-moz-binding\s*:[^;]*/gi, '')
				.replace(/javascript\s*:/gi, '')
				.replace(/position\s*:\s*fixed/gi, 'position: static')
				.replace(/position\s*:\s*absolute/gi, 'position: static');
			// What is left must not be able to load anything: a `url(` with no closing bracket
			// is not removed above, and `image-set("…")` has no `url(` at all. A style block
			// that still has one of these is dropped whole.
			if (CSS_LOADS_ADDRESS.test(node.textContent)) node.textContent = '';
		}
	});

	// Hook: enforce safe links and sanitize styles
	DOMPurify.addHook('afterSanitizeAttributes', (node) => {
		// Enforce safe links
		if (node.tagName === 'A') {
			node.setAttribute('target', '_blank');
			node.setAttribute('rel', 'noopener noreferrer');
			const href = node.getAttribute('href') || '';
			// Only allow http(s) and mailto links
			if (href && !/^https?:|^mailto:/i.test(href.trim())) {
				node.removeAttribute('href');
			}
		}

		// Block dangerous src values on images (raster data: URIs only — no SVG)
		if (node.tagName === 'IMG') {
			const src = node.getAttribute('src') || '';
			if (src && !imageRule.test(src.trim())) {
				node.removeAttribute('src');
			}
			// srcset is a comma-separated list of URLs. DOMPurify tests the value as a whole, so only
			// the first candidate was checked; hold every candidate to the same rule.
			const srcset = node.getAttribute('srcset');
			if (srcset !== null && !srcset.split(',').every((c) => imageRule.test(c.trim()))) {
				node.removeAttribute('srcset');
			}
		}

		// The legacy `background` attribute (tables, cells) is an image URL too. It is force-kept
		// for layout above, which also skips DOMPurify's URI check, so apply the image rule here.
		const background = node.getAttribute('background');
		if (background !== null && !imageRule.test(background.trim())) {
			node.removeAttribute('background');
		}

		// Sanitize inline styles
		if (node.hasAttribute('style')) {
			const cleaned = sanitizeStyleAttribute(node.getAttribute('style')!);
			if (cleaned) {
				node.setAttribute('style', cleaned);
			} else {
				node.removeAttribute('style');
			}
		}
	});

	const clean = DOMPurify.sanitize(html, {
		ALLOWED_TAGS: styles === 'none' ? ALLOWED_TAGS.filter((t) => t !== 'style') : ALLOWED_TAGS,
		// The parser puts a leading <style> (and a message's <head>) outside the body, where
		// DOMPurify drops it. FORCE_BODY keeps it, for HTML that has a frame of its own.
		FORCE_BODY: styles === 'document',
		ADD_ATTR: [
			...ALLOWED_ATTRS,
			'style',
			'cellspacing',
			'cellpadding',
			'border',
			'align',
			'valign',
			'width',
			'height',
			'bgcolor',
			'background',
			'data-cid',
			...(opts.extraAttrs ?? [])
		],
		// Strip id/name: they enable DOM clobbering and cross-email CSS targeting,
		// and DOMPurify keeps them by default (we use ADD_ATTR, which is additive).
		FORBID_ATTR: ['id', 'name'],
		// Plain-value attributes. Without this DOMPurify checks their values against the URI rule
		// below, which a content id or zone name never matches, and drops them.
		ADD_URI_SAFE_ATTR: ['data-cid', ...(opts.extraAttrs ?? [])],
		ALLOW_DATA_ATTR: false,
		WHOLE_DOCUMENT: false,
		// Allow only http(s)/mailto/cid and raster data: image URIs (no SVG data URIs).
		ALLOWED_URI_REGEXP:
			/^(?:(?:https?|mailto|cid):|data:image\/(?:png|jpe?g|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon))/i
	});

	// Remove hooks to avoid stacking on repeated calls
	DOMPurify.removeAllHooks();

	return clean;
}

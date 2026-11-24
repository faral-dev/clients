/**
 * Remote content in email bodies.
 *
 * A message that fetches an image from the sender's server tells them the moment it is opened,
 * from which address, from which IP, and how often — whether or not the image is a deliberate
 * tracking pixel. So nothing remote is fetched until the reader asks for it.
 *
 * Inline content is left alone: `data:` and `cid:` arrived with the message and cost nothing to
 * show. Only `http:`, `https:` and protocol-relative URLs are remote.
 *
 * Parsing happens in a `<template>`, whose contents belong to an inert document with no
 * browsing context — the parser does not fetch anything while we are deciding what to block.
 */

/** http:, https: and protocol-relative `//host/...`. */
const REMOTE_URL = /^\s*(?:https?:)?\/\//i;

/** `url(...)` pointing somewhere remote, in an inline style or a <style> block. */
const REMOTE_CSS_URL = /url\(\s*['"]?\s*(?:https?:)?\/\//i;

/** Attributes that make the browser fetch something. */
const FETCHING_ATTRS = ['src', 'srcset', 'background', 'poster'] as const;

export interface BlockedContent {
	html: string;
	/** How many elements had a remote resource removed. Zero means nothing was blocked. */
	blocked: number;
}

function isRemote(value: string): boolean {
	return REMOTE_URL.test(value);
}

/** A srcset is a comma-separated list; remote if any candidate is. */
function srcsetIsRemote(value: string): boolean {
	return value.split(',').some((candidate) => isRemote(candidate.trim()));
}

/**
 * Strip everything that would make the message phone home, and report how much was removed.
 *
 * The original HTML is not modified and nothing is stashed in the output: showing the images
 * later means rendering the original again, which keeps this function one-way and means a
 * restored message is exactly what the sender wrote rather than something reassembled.
 */
export function blockRemoteContent(html: string): BlockedContent {
	if (!html || typeof document === 'undefined') {
		return { html, blocked: 0 };
	}

	const template = document.createElement('template');
	template.innerHTML = html;
	let blocked = 0;

	for (const el of Array.from(template.content.querySelectorAll('*'))) {
		let changed = false;

		for (const attr of FETCHING_ATTRS) {
			const value = el.getAttribute(attr);
			if (!value) continue;
			const remote = attr === 'srcset' ? srcsetIsRemote(value) : isRemote(value);
			if (remote) {
				el.removeAttribute(attr);
				changed = true;
			}
		}

		// A background-image is a fetch like any other, and a favourite of people who know
		// that <img> gets blocked.
		const style = el.getAttribute('style');
		if (style && REMOTE_CSS_URL.test(style)) {
			const cleaned = style.replace(/url\(\s*['"]?\s*(?:https?:)?\/\/[^)]*\)/gi, 'none');
			el.setAttribute('style', cleaned);
			changed = true;
		}

		// A stylesheet the message pulls in can fetch anything it likes.
		if (el.tagName === 'LINK' && isRemote(el.getAttribute('href') ?? '')) {
			el.removeAttribute('href');
			changed = true;
		}

		if (el.tagName === 'STYLE' && el.textContent && REMOTE_CSS_URL.test(el.textContent)) {
			el.textContent = el.textContent.replace(/url\(\s*['"]?\s*(?:https?:)?\/\/[^)]*\)/gi, 'none');
			changed = true;
		}

		if (changed) blocked++;
	}

	return { html: template.innerHTML, blocked };
}

/**
 * The `img-src` list for the message frame.
 *
 * The frame carries a Content-Security-Policy as well as the stripped HTML, so anything the
 * rewriting above misses — a fetching attribute invented after this was written, a CSS
 * construct it does not parse — still cannot reach the network.
 */
export function imageCSP(allowRemote: boolean): string {
	const img = allowRemote ? 'img-src data: cid: https: http:' : 'img-src data: cid:';
	return ["default-src 'none'", img, "style-src 'unsafe-inline'", 'font-src data:'].join('; ');
}

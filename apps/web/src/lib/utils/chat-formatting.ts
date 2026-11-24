import { translate as faralTranslate } from '@faral/i18n';
import DOMPurify from 'dompurify';

export function isHTML(content: string): boolean {
	return /<[a-z][\s\S]*>/i.test(content);
}

/** The only class a chat message may carry: the one the editor gives a mention. */
const CHAT_CLASSES = new Set(['mention']);

/**
 * Clean the HTML of a chat message from another person.
 *
 * A class is kept only when the editor makes it. The classes of the app's own style sheet
 * (`fixed inset-0 …`) would let a member put a layer over the window of every reader. A link
 * always opens in a new tab with no handle on this one, whatever the sender wrote: with
 * `target="_top"` a link would move the app's own tab.
 */
export function sanitize(content: string): string {
	const fragment = DOMPurify.sanitize(content, {
		ALLOWED_TAGS: [
			'b',
			'strong',
			'i',
			'em',
			's',
			'del',
			'strike',
			'code',
			'pre',
			'a',
			'p',
			'br',
			'ul',
			'ol',
			'li',
			'blockquote',
			'div',
			'span'
		],
		ALLOWED_ATTR: ['href', 'class', 'data-type', 'data-id'],
		RETURN_DOM_FRAGMENT: true
	});
	const holder = document.createElement('div');
	holder.appendChild(fragment);
	for (const el of holder.querySelectorAll('*')) {
		// Attributes the sanitizer keeps for its own reasons, or that a hook of another
		// sanitizer on this page adds, are set here to one known value.
		el.removeAttribute('target');
		el.removeAttribute('rel');
		el.removeAttribute('style');
		if (el.hasAttribute('class')) {
			const kept = [...el.classList].filter((name) => CHAT_CLASSES.has(name));
			if (kept.length) el.setAttribute('class', kept.join(' '));
			else el.removeAttribute('class');
		}
		if (el.tagName === 'A') {
			el.setAttribute('target', '_blank');
			el.setAttribute('rel', 'noopener noreferrer');
		}
	}
	return holder.innerHTML;
}

export function stripHtml(html: string): string {
	const tmp = document.createElement('div');
	tmp.innerHTML = DOMPurify.sanitize(html);
	return tmp.textContent || tmp.innerText || '';
}

export function formatTime(iso: string): string {
	try {
		const d = new Date(iso);
		return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
	} catch {
		return '';
	}
}

export function formatDate(iso: string): string {
	try {
		const d = new Date(iso);
		const now = new Date();
		const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
		const msgDay = new Date(d.getFullYear(), d.getMonth(), d.getDate());
		const diff = today.getTime() - msgDay.getTime();
		if (diff === 0) return faralTranslate('helper.257b9165100b5f62');
		if (diff === 86400000) return faralTranslate('helper.d4f80750d5cb433f');
		return d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
	} catch {
		return '';
	}
}

/**
 * Inline CSS from <style> blocks onto matching elements.
 * Email templates use class-based widths (e.g. .email-container { max-width: 600px })
 * that are lost when <style> blocks are stripped by sanitization or contenteditable.
 * This converts them to inline styles so layout survives.
 *
 * The rules are parsed in a constructed style sheet that is never attached to a document. The
 * style text comes from the sender: in the app page, an `@import` or a `url()` in it would make
 * the browser request an address of the sender's choosing, and tell the sender that the mail was
 * answered and from where. A constructed sheet drops `@import`, and a sheet that applies to
 * nothing loads nothing. The editor that shows the result has its own policy against remote
 * content (`compose-editor.ts`).
 */
export function inlineEmailCSS(html: string): string {
	try {
		const doc = new DOMParser().parseFromString(html, 'text/html');
		const styleEls = doc.querySelectorAll('style');
		if (styleEls.length === 0) return html;

		for (const styleEl of styleEls) {
			const sheet = new CSSStyleSheet();
			try {
				sheet.replaceSync(styleEl.textContent || '');
			} catch {
				styleEl.remove();
				continue;
			}
			for (const rule of sheet.cssRules) {
				// @media and other grouping rules are skipped: a responsive rule cannot be inlined.
				if (!(rule instanceof CSSStyleRule)) continue;
				let matches: NodeListOf<Element>;
				try {
					matches = doc.querySelectorAll(rule.selectorText);
				} catch {
					continue; // a selector this DOM cannot query
				}
				for (const el of matches) {
					const existing = el.getAttribute('style') || '';
					// Class styles first so existing inline styles take precedence
					el.setAttribute('style', rule.style.cssText + existing);
				}
			}
			styleEl.remove();
		}

		return doc.documentElement.outerHTML;
	} catch {
		return html; // fallback: return unchanged
	}
}

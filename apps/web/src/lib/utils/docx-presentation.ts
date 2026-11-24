/** Map Word's inherited typography and paragraph metrics onto Mammoth's structural HTML. */
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const child = (el: Element | undefined | null, tag: string) =>
	Array.from(el?.children ?? []).find((c) => c.localName === tag);
const val = (el: Element | undefined, key = 'val') => el?.getAttributeNS(W, key) ?? undefined;
const on = (el?: Element) => !!el && !['0', 'false', 'off', 'none'].includes(val(el) ?? '1');
type Css = Record<string, string>;
function runStyle(pr?: Element): Css {
	const s: Css = {},
		size = val(child(pr, 'sz')),
		font = child(pr, 'rFonts');
	if (size && Number(size) > 0) s['font-size'] = `${Number(size) / 2}pt`;
	const family = val(font, 'ascii') ?? val(font, 'hAnsi');
	if (family) s['font-family'] = family;
	for (const [tag, key, yes, no] of [
		['b', 'font-weight', '700', '400'],
		['i', 'font-style', 'italic', 'normal'],
		['u', 'text-decoration', 'underline', 'none']
	] as const) {
		const el = child(pr, tag);
		if (el) s[key] = on(el) ? yes : no;
	}
	const color = val(child(pr, 'color'));
	if (color && /^[\da-f]{6}$/i.test(color)) s.color = `#${color}`;
	const highlight = val(child(pr, 'highlight'));
	if (
		highlight &&
		[
			'yellow',
			'green',
			'cyan',
			'magenta',
			'blue',
			'red',
			'darkBlue',
			'darkCyan',
			'darkGreen',
			'darkMagenta',
			'darkRed',
			'darkYellow',
			'darkGray',
			'lightGray',
			'black',
			'white'
		].includes(highlight)
	)
		s['background-color'] = highlight.replace('darkYellow', 'olive');
	return s;
}
function paragraphStyle(pr?: Element): Css {
	const s: Css = {},
		spacing = child(pr, 'spacing');
	for (const [word, css] of [
		['before', 'margin-top'],
		['after', 'margin-bottom']
	] as const) {
		const v = val(spacing, word);
		if (v != null) s[css] = `${Number(v) / 20}pt`;
	}
	const line = val(spacing, 'line');
	if (line)
		s['line-height'] =
			val(spacing, 'lineRule') === 'exact' ? `${Number(line) / 20}pt` : String(Number(line) / 240);
	const indent = val(child(pr, 'ind'), 'firstLine');
	if (indent) s['text-indent'] = `${Number(indent) / 20}pt`;
	for (const [word, css, yes, no] of [
		['keepNext', 'break-after', 'avoid', 'auto'],
		['keepLines', 'break-inside', 'avoid', 'auto'],
		['pageBreakBefore', 'break-before', 'column', 'auto']
	] as const) {
		const el = child(pr, word);
		if (el) s[css] = on(el) ? yes : no;
	}
	return s;
}
const apply = (el: HTMLElement, css: Css) => {
	for (const [key, value] of Object.entries(css)) el.style.setProperty(key, value);
};

export function applyDocxPresentation(html: string, xml: string, stylesXml: string): string {
	const parser = new DOMParser(),
		source = parser.parseFromString(xml, 'application/xml'),
		styles = parser.parseFromString(stylesXml || '<styles/>', 'application/xml');
	const doc = parser.parseFromString(`<div>${html}</div>`, 'text/html'),
		root = doc.body.firstElementChild as HTMLElement;
	const definitions = new Map(
		Array.from(styles.getElementsByTagNameNS(W, 'style')).map((s) => [val(s, 'styleId'), s])
	);
	const defaults = styles.getElementsByTagNameNS(W, 'docDefaults')[0];
	const baseRun = runStyle(child(child(defaults, 'rPrDefault'), 'rPr')),
		basePara = paragraphStyle(child(child(defaults, 'pPrDefault'), 'pPr'));
	function styleChain(id: string | undefined, seen = new Set<string>()): Element[] {
		if (!id || seen.has(id)) return [];
		seen.add(id);
		const s = definitions.get(id);
		return s ? [...styleChain(val(child(s, 'basedOn')), seen), s] : [];
	}
	const infos = Array.from(source.getElementsByTagNameNS(W, 'p')).map((p) => {
		const pr = child(p, 'pPr'),
			id = val(child(pr, 'pStyle')) ?? 'Normal',
			chain = styleChain(id);
		let textCss = { ...baseRun },
			css = { ...basePara },
			tag = '',
			contextual = false;
		for (const s of chain) {
			textCss = { ...textCss, ...runStyle(child(s, 'rPr')) };
			css = { ...css, ...paragraphStyle(child(s, 'pPr')) };
			const name = val(child(s, 'name')) ?? '';
			const heading = /^(?:heading|kop)\s*([1-6])$/i.exec(name);
			if (heading) tag = `h${heading[1]}`;
			else if (/^(title|titel)$/i.test(name)) tag = 'h1';
			if (child(child(s, 'pPr'), 'contextualSpacing'))
				contextual = on(child(child(s, 'pPr'), 'contextualSpacing'));
		}
		css = { ...textCss, ...css, ...paragraphStyle(pr) };
		const runs = Array.from(p.getElementsByTagNameNS(W, 'r')).map((r) => ({
			text: Array.from(r.getElementsByTagNameNS(W, 't'))
				.map((t) => t.textContent ?? '')
				.join(''),
			css: runStyle(child(r, 'rPr'))
		}));
		return {
			id,
			tag,
			css,
			contextual,
			text: runs
				.map((r) => r.text)
				.join('')
				.trim(),
			runs,
			used: false
		};
	});
	// Mammoth emits simple list paragraphs as text directly in <li>; make their styles persist.
	for (const li of Array.from(root.querySelectorAll('li'))) {
		if (li.firstElementChild?.tagName === 'P') continue;
		const p = doc.createElement('p');
		while (li.firstChild && !['UL', 'OL'].includes((li.firstChild as Element).tagName))
			p.append(li.firstChild);
		if (p.childNodes.length) li.prepend(p);
	}
	for (const block of Array.from(root.querySelectorAll<HTMLElement>('p,h1,h2,h3,h4,h5,h6'))) {
		const index = infos.findIndex(
			(info) => !info.used && info.text && info.text === (block.textContent ?? '').trim()
		);
		if (index < 0) continue;
		const info = infos[index];
		info.used = true;
		let el = block;
		if (info.tag && block.tagName === 'P') {
			el = doc.createElement(info.tag);
			while (block.firstChild) el.append(block.firstChild);
			el.style.cssText = block.style.cssText;
			block.replaceWith(el);
		}
		apply(el, info.css);
		if (info.contextual && infos[index + 1]?.id === info.id) el.style.marginBottom = '0';
		if (info.contextual && infos[index - 1]?.id === info.id) el.style.marginTop = '0';
		// Split existing text nodes at Word run boundaries, keeping links and semantic marks intact.
		const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT),
			texts: Text[] = [];
		while (walker.nextNode()) texts.push(walker.currentNode as Text);
		let offset = 0;
		const segments = info.runs.map((r) => {
			const start = offset;
			offset += r.text.length;
			return { ...r, start, end: offset };
		});
		offset = 0;
		for (const text of texts) {
			const value = text.data,
				start = offset;
			offset += value.length;
			const fragment = doc.createDocumentFragment();
			for (const run of segments) {
				const lo = Math.max(start, run.start),
					hi = Math.min(offset, run.end);
				if (hi <= lo) continue;
				const part = doc.createTextNode(value.slice(lo - start, hi - start));
				if (Object.keys(run.css).length) {
					const span = doc.createElement('span');
					apply(span, run.css);
					span.append(part);
					fragment.append(span);
				} else fragment.append(part);
			}
			if (fragment.childNodes.length) text.replaceWith(fragment);
		}
	}
	// Explicit page breaks are absent from Mammoth's default HTML.
	for (const marker of Array.from(root.querySelectorAll('br.faral-page-break'))) {
		const paragraph = marker.closest('p');
		const page = doc.createElement('div');
		page.dataset.pageBreak = 'true';
		page.className = 'page-break';
		if (
			paragraph &&
			!paragraph.textContent?.trim() &&
			paragraph.querySelectorAll('br').length === 1
		)
			paragraph.replaceWith(page);
		else if (paragraph) {
			const after = doc.createRange();
			after.setStartAfter(marker);
			after.setEnd(paragraph, paragraph.childNodes.length);
			const continuation = paragraph.cloneNode(false) as HTMLElement;
			continuation.append(after.extractContents());
			marker.remove();
			paragraph.after(page, continuation);
		} else marker.replaceWith(page);
	}
	const drawings = Array.from(source.getElementsByTagNameNS(W, 'drawing'));
	Array.from(root.querySelectorAll('img')).forEach((img, i) => {
		const drawing = drawings[i];
		if (!drawing) return;
		const extent = drawing.getElementsByTagNameNS('*', 'extent')[0];
		if (extent) {
			for (const [attr, dim] of [
				['width', 'cx'],
				['height', 'cy']
			]) {
				const n = Number(extent.getAttribute(dim)) / 9525;
				if (n > 0) img.setAttribute(attr, String(n));
			}
		}
		const paragraph = drawing.closest('p') ?? drawing.parentElement?.parentElement;
		const align = val(child(child(paragraph, 'pPr'), 'jc'));
		if (align) img.dataset.docxAlign = align;
	});
	return root.innerHTML;
}

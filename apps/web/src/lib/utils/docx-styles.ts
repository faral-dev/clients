/**
 * Enhanced .docx to HTML converter.
 *
 * Uses mammoth for structural conversion (lists, tables, links, etc.)
 * then patches the HTML with styling extracted directly from the OOXML:
 *   - table cell background colors
 *   - text colors (via spans for TipTap compatibility)
 *   - heading levels
 *   - text alignment
 */

import JSZip from 'jszip';
import mammoth from 'mammoth';
import { splitDocxSections } from './docx-sections.js';
import { applyDocxPresentation } from './docx-presentation.js';
import DOMPurify from 'dompurify';

// ── Helpers ────────────────────────────────────────────────────

function attr(el: Element, name: string): string | null {
	return el.getAttribute(`w:${name}`) ?? el.getAttribute(name) ?? null;
}

function child(el: Element, localName: string): Element | null {
	for (const c of el.children) {
		const ln = c.localName ?? c.nodeName.split(':').pop();
		if (ln === localName) return c;
	}
	return null;
}

function children(el: Element, localName: string): Element[] {
	const out: Element[] = [];
	for (const c of el.children) {
		const ln = c.localName ?? c.nodeName.split(':').pop();
		if (ln === localName) out.push(c);
	}
	return out;
}

function findByLocalName(root: Element | Document, localName: string): Element[] {
	const results: Element[] = [];
	const all = root.getElementsByTagName('*');
	for (const el of all) {
		const ln = el.localName ?? el.nodeName.split(':').pop();
		if (ln === localName) results.push(el);
	}
	return results;
}

function resolveColor(val: string | null): string | null {
	if (!val || val === 'auto') return null;
	if (/^[0-9a-fA-F]{6}$/.test(val)) return `#${val}`;
	return null;
}

function isWhite(hex: string): boolean {
	return /^#[fF]{6}$/.test(hex);
}

// ── Theme colors ───────────────────────────────────────────────

function parseThemeXml(xml: string): Map<string, string> {
	const parser = new DOMParser();
	const doc = parser.parseFromString(xml, 'application/xml');
	const colors = new Map<string, string>();

	const clrSchemes = findByLocalName(doc, 'clrScheme');
	if (clrSchemes.length === 0) return colors;

	for (const el of clrSchemes[0].children) {
		const name = el.localName ?? el.nodeName.split(':').pop();
		if (!name) continue;

		const srgbs = findByLocalName(el, 'srgbClr');
		if (srgbs.length > 0) {
			const val = srgbs[0].getAttribute('val');
			if (val) colors.set(name, `#${val}`);
			continue;
		}
		const syss = findByLocalName(el, 'sysClr');
		if (syss.length > 0) {
			const val = syss[0].getAttribute('lastClr') ?? syss[0].getAttribute('val');
			if (val && /^[0-9a-fA-F]{6}$/.test(val)) colors.set(name, `#${val}`);
		}
	}

	// Alias mapping
	for (const [a, b] of [
		['dk1', 'dark1'],
		['dk2', 'dark2'],
		['lt1', 'light1'],
		['lt2', 'light2']
	] as const) {
		if (colors.has(a) && !colors.has(b)) colors.set(b, colors.get(a)!);
		if (colors.has(b) && !colors.has(a)) colors.set(a, colors.get(b)!);
	}

	return colors;
}

function applyTint(hex: string, tintHex: string): string {
	const t = parseInt(tintHex, 16) / 255;
	const r = parseInt(hex.slice(1, 3), 16);
	const g = parseInt(hex.slice(3, 5), 16);
	const b = parseInt(hex.slice(5, 7), 16);
	const nr = Math.round(r + (255 - r) * (1 - t));
	const ng = Math.round(g + (255 - g) * (1 - t));
	const nb = Math.round(b + (255 - b) * (1 - t));
	return `#${nr.toString(16).padStart(2, '0')}${ng.toString(16).padStart(2, '0')}${nb.toString(16).padStart(2, '0')}`;
}

function shdColor(shdEl: Element | null, themeColors: Map<string, string>): string | null {
	if (!shdEl) return null;

	const fill = attr(shdEl, 'fill');
	if (fill && fill !== 'auto' && /^[0-9a-fA-F]{6}$/.test(fill) && !isWhite(`#${fill}`)) {
		return `#${fill}`;
	}

	const themeFill = attr(shdEl, 'themeFill');
	if (themeFill) {
		const base = themeColors.get(themeFill);
		if (base && !isWhite(base)) {
			const tint = attr(shdEl, 'themeFillTint');
			if (tint) return applyTint(base, tint);
			return base;
		}
	}

	return null;
}

// ── Extract cell backgrounds by index ──────────────────────────

function extractCellBackgrounds(docXml: string, themeColors: Map<string, string>): string[] {
	const parser = new DOMParser();
	const doc = parser.parseFromString(docXml, 'application/xml');
	const cells: string[] = [];

	// Find all w:tc elements in document order
	const allTc = doc.getElementsByTagName('w:tc');
	for (const tc of allTc) {
		const tcPr = child(tc, 'tcPr');
		const bg = tcPr ? shdColor(child(tcPr, 'shd'), themeColors) : null;
		cells.push(bg ?? '');
	}

	return cells;
}

// ── Extract paragraph-level info ───────────────────────────────

interface ParaInfo {
	text: string;
	tag?: string;
	align?: string;
	color?: string; // uniform text color for the paragraph
}

function extractParaInfo(docXml: string, stylesXml: string): ParaInfo[] {
	const parser = new DOMParser();
	const doc = parser.parseFromString(docXml, 'application/xml');
	const stylesDoc = parser.parseFromString(stylesXml, 'application/xml');

	// Build style defs
	const styleDefs = new Map<string, { tag?: string; color?: string; align?: string }>();
	const styles = stylesDoc.getElementsByTagName('w:style');
	for (const s of styles) {
		const id = attr(s, 'styleId');
		if (!id) continue;
		const def: { tag?: string; color?: string; align?: string } = {};

		const nameEl = child(s, 'name');
		const styleName = nameEl ? attr(nameEl, 'val') : null;
		if (styleName) {
			const lower = styleName.toLowerCase();
			if (lower === 'title' || lower === 'titel') def.tag = 'h1';
			else if (lower === 'subtitle' || lower === 'ondertitel') def.tag = 'h2';
			else {
				const m = lower.match(/^(?:heading|kop)\s+(\d)$/);
				if (m) {
					const lvl = parseInt(m[1], 10);
					if (lvl >= 1 && lvl <= 3) def.tag = `h${lvl}`;
				}
			}
		}

		const rPr = child(s, 'rPr');
		if (rPr) {
			const colorEl = child(rPr, 'color');
			if (colorEl) def.color = resolveColor(attr(colorEl, 'val')) ?? undefined;
		}

		const pPr = child(s, 'pPr');
		if (pPr) {
			const jc = child(pPr, 'jc');
			if (jc) {
				const val = attr(jc, 'val');
				if (val === 'both') def.align = 'justify';
				else if (val && val !== 'left') def.align = val;
			}
		}

		styleDefs.set(id, def);
	}

	// Walk all paragraphs in the document
	const allP = doc.getElementsByTagName('w:p');
	const result: ParaInfo[] = [];

	for (const p of allP) {
		const info: ParaInfo = { text: '' };

		const pPr = child(p, 'pPr');
		let styleDef: { tag?: string; color?: string; align?: string } | undefined;

		if (pPr) {
			const pStyle = child(pPr, 'pStyle');
			if (pStyle) {
				const id = attr(pStyle, 'val');
				if (id) styleDef = styleDefs.get(id);
			}

			const jc = child(pPr, 'jc');
			if (jc) {
				const val = attr(jc, 'val');
				if (val === 'both') info.align = 'justify';
				else if (val && val !== 'left') info.align = val;
			}
		}

		if (styleDef) {
			if (styleDef.tag) info.tag = styleDef.tag;
			if (!info.align && styleDef.align) info.align = styleDef.align;
		}

		// Collect text and check run colors
		const runColors: (string | null)[] = [];
		for (const r of children(p, 'r')) {
			let text = '';
			for (const t of r.children) {
				const ln = t.localName ?? t.nodeName.split(':').pop();
				if (ln === 't') text += t.textContent ?? '';
			}
			info.text += text;

			const rPr = child(r, 'rPr');
			let color: string | null = styleDef?.color ?? null;
			if (rPr) {
				const colorEl = child(rPr, 'color');
				if (colorEl) {
					const c = resolveColor(attr(colorEl, 'val'));
					if (c) color = c;
				}
			}
			if (text.trim()) runColors.push(color);
		}

		// If all runs have the same non-black color, set it as paragraph color
		const nonNull = runColors.filter((c): c is string => c !== null && c !== '#000000');
		if (nonNull.length > 0 && nonNull.length === runColors.length) {
			const allSame = nonNull.every((c) => c === nonNull[0]);
			if (allSame) info.color = nonNull[0];
		}

		result.push(info);
	}

	return result;
}

// ── Merge into mammoth HTML ────────────────────────────────────

function applyStyles(mammothHtml: string, cellBgs: string[], paraInfos: ParaInfo[]): string {
	const parser = new DOMParser();
	const doc = parser.parseFromString(`<div>${mammothHtml}</div>`, 'text/html');
	const root = doc.body.firstElementChild as HTMLElement;
	if (!root) return mammothHtml;

	// 1. Apply cell backgrounds by index
	const tds = root.querySelectorAll('td, th');
	for (let i = 0; i < tds.length && i < cellBgs.length; i++) {
		if (cellBgs[i]) {
			(tds[i] as HTMLElement).style.backgroundColor = cellBgs[i];
		}
	}

	// 2. Apply paragraph-level styles by text matching
	const lookup = paraInfos
		.filter((p) => p.text.trim() && (p.tag || p.align || p.color))
		.map((p) => ({ ...p, text: p.text.trim(), used: false }));

	function findInfo(text: string): ParaInfo | null {
		const t = text.trim();
		if (!t) return null;
		for (const entry of lookup) {
			if (!entry.used && entry.text === t) {
				entry.used = true;
				return entry;
			}
		}
		return null;
	}

	const blocks = root.querySelectorAll('p, h1, h2, h3, h4, h5, h6');
	for (const block of blocks) {
		const el = block as HTMLElement;
		const info = findInfo(el.textContent ?? '');
		if (!info) continue;

		// Swap <p> → heading if needed
		if (info.tag && el.tagName === 'P') {
			// Move the nodes rather than re-parsing them through innerHTML.
			const heading = doc.createElement(info.tag);
			heading.append(...el.childNodes);
			el.replaceWith(heading);
			if (info.align) heading.style.textAlign = info.align;
			if (info.color) {
				const span = doc.createElement('span');
				span.style.color = info.color;
				span.append(...heading.childNodes);
				heading.appendChild(span);
			}
			continue;
		}

		if (info.align) el.style.textAlign = info.align;

		// Wrap content in colored span for TipTap Color extension
		if (info.color) {
			const span = doc.createElement('span');
			span.style.color = info.color;
			while (el.firstChild) span.appendChild(el.firstChild);
			el.appendChild(span);
		}
	}

	return root.innerHTML;
}

// ── Public API ─────────────────────────────────────────────────

async function convertFlatDocxToHtml(arrayBuffer: ArrayBuffer): Promise<string> {
	const [mammothResult, zip] = await Promise.all([
		mammoth.convertToHtml(
			{ arrayBuffer },
			{
				// :fresh starts a new element per paragraph; without it mammoth merges consecutive
				// paragraphs of the same style into one heading.
				styleMap: [
					"br[type='page'] => br.faral-page-break",
					'u => u',
					"p[style-name='Title'] => h1:fresh",
					"p[style-name='Titel'] => h1:fresh",
					"p[style-name='Heading 1'] => h1:fresh",
					"p[style-name='Heading 2'] => h2:fresh",
					"p[style-name='Heading 3'] => h3:fresh",
					"p[style-name='Kop 1'] => h1:fresh",
					"p[style-name='Kop 2'] => h2:fresh",
					"p[style-name='Kop 3'] => h3:fresh",
					"p[style-name='Subtitle'] => h2:fresh",
					"p[style-name='Ondertitel'] => h2:fresh"
				]
			}
		),
		JSZip.loadAsync(arrayBuffer)
	]);

	let cellBgs: string[] = [];
	let paraInfos: ParaInfo[] = [];

	try {
		const [documentXml, stylesXml, themeXml] = await Promise.all([
			zip.file('word/document.xml')?.async('string') ?? '',
			zip.file('word/styles.xml')?.async('string') ?? '',
			zip.file('word/theme/theme1.xml')?.async('string') ?? ''
		]);

		const themeColors = themeXml ? parseThemeXml(themeXml) : new Map<string, string>();

		if (documentXml) {
			cellBgs = extractCellBackgrounds(documentXml, themeColors);
			if (stylesXml) {
				paraInfos = extractParaInfo(documentXml, stylesXml);
			}
		}
	} catch (err) {
		console.warn('docx-styles: OOXML parse failed, using mammoth only', err);
	}

	const html = applyStyles(mammothResult.value, cellBgs, paraInfos);
	return applyDocxPresentation(
		html,
		(await zip.file('word/document.xml')?.async('string')) ?? '',
		(await zip.file('word/styles.xml')?.async('string')) ?? ''
	);
}

/** Convert each OOXML section independently so Mammoth cannot flatten its boundary. */
export async function convertDocxToHtml(arrayBuffer: ArrayBuffer): Promise<string> {
	const zip = await JSZip.loadAsync(arrayBuffer);
	const xml = await zip.file('word/document.xml')?.async('string');
	// Every path out of here is sanitized: the converter passes a link or an image address
	// from the file through as it finds it.
	if (!xml) return DOMPurify.sanitize(await convertFlatDocxToHtml(arrayBuffer));
	const sections = splitDocxSections(xml);
	// Old/minimal files without section properties retain the existing flat model.
	if (!sections.some((s) => s.layout.sectPr))
		return DOMPurify.sanitize(await convertFlatDocxToHtml(arrayBuffer));
	const html: string[] = [];
	for (const section of sections) {
		zip.file('word/document.xml', section.xml);
		const converted = await convertFlatDocxToHtml(await zip.generateAsync({ type: 'arraybuffer' }));
		const wrapper = document.createElement('section');
		wrapper.dataset.docSection = JSON.stringify(section.layout);
		wrapper.innerHTML = DOMPurify.sanitize(converted);
		if (!wrapper.childElementCount) wrapper.appendChild(document.createElement('p'));
		html.push(wrapper.outerHTML);
	}
	return html.join('');
}

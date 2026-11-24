import JSZip from 'jszip';
import type { CellStyle } from './sheet-types.js';
const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const parse = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml');
const direct = (el: Element | undefined | null, name: string) =>
	Array.from(el?.children ?? []).find((c) => c.localName === name);
const all = (el: Element | Document, name: string) =>
	Array.from(el.getElementsByTagNameNS(NS, name));
const yes = (el?: Element) =>
	!!el && !['0', 'false', 'off'].includes(el.getAttribute('val') ?? '1');

export interface XlsxSheetExtra {
	styles: Record<string, { style: CellStyle; index: number }>;
	caches: Set<string>;
	freeze?: { rows: number; cols: number };
	metadata: Record<string, string>;
	maxDigitWidth?: number;
	defaultRowHeight?: number;
	defaultColWidth?: number;
}
/** SheetJS CE exposes fills, but not complete font/border/alignment records or panes. */
export async function readXlsxPresentation(data: ArrayBuffer) {
	if (new Uint8Array(data)[0] !== 0x50) return undefined; // BIFF/CSV keep the existing parser path.
	const zip = await JSZip.loadAsync(new Uint8Array(data));
	const stylesXml = (await zip.file('xl/styles.xml')?.async('string')) ?? '';
	const themeXml = (await zip.file('xl/theme/theme1.xml')?.async('string')) ?? '';
	const wb = parse(await zip.file('xl/workbook.xml')!.async('string'));
	const rels = parse(
		(await zip.file('xl/_rels/workbook.xml.rels')?.async('string')) ?? '<Relationships/>'
	);
	const targets = new Map(
		Array.from(rels.documentElement.children).map((el) => [
			el.getAttribute('Id'),
			el.getAttribute('Target') ?? ''
		])
	);
	const styles = parse(stylesXml || `<styleSheet xmlns="${NS}"/>`);
	const theme = themeXml ? parse(themeXml) : undefined;
	const scheme = theme?.getElementsByTagNameNS('*', 'clrScheme')[0];
	// Spreadsheet theme indices use light1,dark1,light2,dark2, then accents/hyperlinks.
	const themeNames = [
		'lt1',
		'dk1',
		'lt2',
		'dk2',
		'accent1',
		'accent2',
		'accent3',
		'accent4',
		'accent5',
		'accent6',
		'hlink',
		'folHlink'
	];
	const indexed = all(styles, 'rgbColor').map((c) => c.getAttribute('rgb')?.slice(-6));
	function color(el?: Element): string | undefined {
		if (!el) return undefined;
		let rgb = el.getAttribute('rgb')?.slice(-6);
		if (!rgb && el.hasAttribute('theme')) {
			const entry = direct(scheme, themeNames[Number(el.getAttribute('theme'))]);
			const c = entry?.firstElementChild;
			rgb = c?.getAttribute('lastClr') ?? c?.getAttribute('val') ?? undefined;
		}
		if (!rgb && el.hasAttribute('indexed')) rgb = indexed[Number(el.getAttribute('indexed'))];
		if (!rgb || !/^[\da-f]{6}$/i.test(rgb)) return undefined;
		const tint = Number(el.getAttribute('tint') ?? 0);
		if (tint)
			rgb = [0, 2, 4]
				.map((i) => {
					const v = parseInt(rgb!.slice(i, i + 2), 16);
					return Math.round(tint < 0 ? v * (1 + tint) : v + (255 - v) * tint)
						.toString(16)
						.padStart(2, '0');
				})
				.join('');
		return `#${rgb}`;
	}
	const fonts = Array.from(direct(styles.documentElement, 'fonts')?.children ?? []);
	const fills = Array.from(direct(styles.documentElement, 'fills')?.children ?? []);
	const borders = Array.from(direct(styles.documentElement, 'borders')?.children ?? []);
	const baseXfs = Array.from(direct(styles.documentElement, 'cellStyleXfs')?.children ?? []);
	const xfs = Array.from(direct(styles.documentElement, 'cellXfs')?.children ?? []);
	const mapped: CellStyle[] = xfs.map((xf) => {
		const base = baseXfs[Number(xf.getAttribute('xfId') ?? 0)];
		const id = (key: string) => Number(xf.getAttribute(key) ?? base?.getAttribute(key) ?? 0);
		const font = fonts[id('fontId')],
			fill = direct(fills[id('fillId')], 'patternFill'),
			border = borders[id('borderId')];
		const align = direct(xf, 'alignment') ?? direct(base, 'alignment');
		const s: CellStyle = {};
		if (font) {
			s.bold = yes(direct(font, 'b'));
			s.italic = yes(direct(font, 'i'));
			s.underline = yes(direct(font, 'u'));
			s.strike = yes(direct(font, 'strike'));
			s.fontFamily = direct(font, 'name')?.getAttribute('val') ?? undefined;
			const size = direct(font, 'sz')?.getAttribute('val');
			if (size) s.fontSize = Number(size);
			s.color = color(direct(font, 'color'));
		}
		if (fill?.getAttribute('patternType') === 'solid') s.bgColor = color(direct(fill, 'fgColor'));
		if (align) {
			const h = align.getAttribute('horizontal');
			if (['left', 'center', 'right', 'justify'].includes(h ?? ''))
				s.align = h as CellStyle['align'];
			const v = align.getAttribute('vertical');
			if (['top', 'center', 'bottom'].includes(v ?? '')) s.valign = v as CellStyle['valign'];
			if (align.hasAttribute('wrapText'))
				s.wrap = ['1', 'true'].includes(align.getAttribute('wrapText')!);
			if (align.hasAttribute('textRotation'))
				s.rotation = Number(align.getAttribute('textRotation'));
		}
		for (const side of ['left', 'right', 'top', 'bottom'] as const) {
			const edge = direct(border, side),
				kind = edge?.getAttribute('style');
			if (kind) {
				s.borders ??= {};
				s.borders[side] = { style: kind, color: color(direct(edge, 'color')) };
			}
		}
		return s;
	});
	const sheets: Record<string, XlsxSheetExtra> = {};
	for (const sheet of all(wb, 'sheet')) {
		const target = targets.get(sheet.getAttributeNS(R, 'id'));
		if (!target) continue;
		const path = new URL(target, 'https://xlsx.local/xl/workbook.xml').pathname.slice(1);
		const xml = await zip.file(path)?.async('string');
		if (!xml) continue;
		const doc = parse(xml),
			extra: XlsxSheetExtra = { styles: {}, caches: new Set(), metadata: {} };
		// OOXML specifies 7px maximum digit width for Calibri 11 at 96dpi.
		// Keep SheetJS metrics for other Normal fonts rather than imposing a new default.
		if (
			direct(fonts[0], 'name')?.getAttribute('val') === 'Calibri' &&
			Number(direct(fonts[0], 'sz')?.getAttribute('val')) === 11
		)
			extra.maxDigitWidth = 7;
		for (const cell of all(doc, 'c')) {
			const ref = cell.getAttribute('r')!;
			const index = Number(cell.getAttribute('s') ?? 0);
			extra.styles[ref] = { style: mapped[index] ?? {}, index };
			const value = direct(cell, 'v');
			if (direct(cell, 'f') && value?.textContent && cell.getAttribute('t') !== 'e')
				extra.caches.add(ref);
		}
		const format = all(doc, 'sheetFormatPr')[0];
		if (format?.hasAttribute('defaultRowHeight'))
			extra.defaultRowHeight = (Number(format.getAttribute('defaultRowHeight')) * 96) / 72;
		if (format?.hasAttribute('defaultColWidth'))
			extra.defaultColWidth =
				Number(format.getAttribute('defaultColWidth')) * (extra.maxDigitWidth ?? 6);
		else if (format?.hasAttribute('baseColWidth'))
			extra.defaultColWidth =
				Number(format.getAttribute('baseColWidth')) * (extra.maxDigitWidth ?? 6) + 5;
		const pane = all(doc, 'pane')[0];
		if (pane && ['frozen', 'frozenSplit'].includes(pane.getAttribute('state') ?? ''))
			extra.freeze = {
				rows: Number(pane.getAttribute('ySplit') ?? 0),
				cols: Number(pane.getAttribute('xSplit') ?? 0)
			};
		for (const name of [
			'sheetViews',
			'sheetFormatPr',
			'conditionalFormatting',
			'dataValidations',
			'autoFilter',
			'pageMargins',
			'pageSetup',
			'printOptions',
			'headerFooter',
			'rowBreaks',
			'colBreaks'
		]) {
			const nodes = Array.from(doc.documentElement.children).filter((el) => el.localName === name);
			if (nodes.length)
				extra.metadata[name] = nodes
					.map((el) => new XMLSerializer().serializeToString(el))
					.join('');
		}
		sheets[sheet.getAttribute('name')!] = extra;
	}
	return { sheets, stylesXml, themeXml };
}

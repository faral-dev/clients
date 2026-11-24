import { utils, write, type WorkSheet, type CellObject } from 'xlsx';
import JSZip from 'jszip';
import type { SheetData } from './sheet-types.js';
import { cellKeyToCoord, colToLetter } from './sheet-types.js';

const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const parse = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml');
const serialize = (node: Node) => new XMLSerializer().serializeToString(node);
const children = (el: Element, tag: string) =>
	Array.from(el.children).filter((c) => c.localName === tag);

/** Preserve formulas, coordinates and presentation rather than exporting displayed strings. */
export async function exportSpreadsheet(data: SheetData): Promise<ArrayBuffer> {
	const book = utils.book_new();
	book.Workbook = {
		WBProps: { date1904: data.date1904 },
		Sheets: data.sheets.map((s) => ({ name: s.name, Hidden: s.hidden ?? 0 })),
		Names: data.names?.map((n) => ({ Name: n.name, Ref: n.ref, Sheet: n.sheet, Hidden: n.hidden }))
	};
	for (const sheet of data.sheets) {
		const ws: WorkSheet = {};
		let maxR = 0,
			maxC = 0;
		for (const [key, cell] of Object.entries(sheet.cells)) {
			const { row, col } = cellKeyToCoord(key);
			maxR = Math.max(maxR, row);
			maxC = Math.max(maxC, col);
			const value = cell.f ? (cell.cache?.valid ? cell.cache.value : undefined) : cell.v;
			const out: CellObject = {
				t: typeof value === 'string' ? 's' : typeof value === 'boolean' ? 'b' : 'n'
			};
			if (value != null) out.v = value;
			if (cell.f) out.f = cell.f;
			out.z =
				(
					{
						number: '#,##0.00',
						currency: '€#,##0.00',
						percent: '0.0%',
						date: 'yyyy-mm-dd'
					} as Record<string, string>
				)[cell.s?.fmt ?? ''] ?? cell.s?.fmt;
			if (cell.link) out.l = { Target: cell.link.target, Tooltip: cell.link.tooltip };
			if (cell.comments) out.c = cell.comments.map((c) => ({ a: c.author, t: c.text }));
			ws[key] = out;
		}
		for (const m of sheet.merges ?? []) {
			maxR = Math.max(maxR, m.e.r);
			maxC = Math.max(maxC, m.e.c);
		}
		ws['!ref'] = utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxR, c: maxC } });
		ws['!merges'] = sheet.merges;
		ws['!cols'] = [];
		for (let c = 0; c < sheet.colCount; c++) {
			const width =
				sheet.colWidths[colToLetter(c)] ?? (sheet.xlsxMetadata ? undefined : data.defaultColWidth);
			if (width != null || sheet.hiddenCols?.includes(c))
				ws['!cols'][c] = {
					MDW: sheet.xlsxMaxDigitWidth,
					wpx: width,
					hidden: sheet.hiddenCols?.includes(c)
				};
		}
		ws['!rows'] = [];
		for (let r = 0; r < sheet.rowCount; r++) {
			const height =
				sheet.rowHeights[String(r + 1)] ?? (sheet.xlsxMetadata ? undefined : data.defaultRowHeight);
			if (height != null || sheet.hiddenRows?.includes(r))
				ws['!rows'][r] = {
					hpt: height == null ? undefined : (height * 72) / 96,
					hidden: sheet.hiddenRows?.includes(r)
				};
		}
		if (sheet.autoFilter) ws['!autofilter'] = { ref: sheet.autoFilter };
		utils.book_append_sheet(book, ws, sheet.name);
	}
	const zip = await JSZip.loadAsync(write(book, { type: 'array', bookType: 'xlsx' }));
	const generated = parse(await zip.file('xl/styles.xml')!.async('string'));
	const styles = data.xlsxStyles ? parse(data.xlsxStyles) : generated;
	const collection = (name: string) => {
		let el = children(styles.documentElement, name)[0];
		if (!el) {
			el = styles.createElementNS(NS, name);
			styles.documentElement.prepend(el);
		}
		return el;
	};
	const append = (name: string, el: Element) => {
		const parent = collection(name),
			index = parent.children.length;
		parent.append(el);
		parent.setAttribute('count', String(parent.children.length));
		return index;
	};
	const element = (name: string, attrs: Record<string, string | number> = {}) => {
		const el = styles.createElementNS(NS, name);
		for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
		return el;
	};
	const generatedFormats = new Map(
		Array.from(generated.getElementsByTagNameNS(NS, 'numFmt')).map((e) => [
			e.getAttribute('numFmtId')!,
			e.getAttribute('formatCode')!
		])
	);
	const formatId = (id: string) => {
		if (Number(id) < 164) return id;
		const code = generatedFormats.get(id)!;
		const existing = Array.from(collection('numFmts').children).find(
			(e) => e.getAttribute('formatCode') === code
		);
		if (existing) return existing.getAttribute('numFmtId')!;
		const next =
			Math.max(
				163,
				...Array.from(collection('numFmts').children).map((e) => Number(e.getAttribute('numFmtId')))
			) + 1;
		append('numFmts', element('numFmt', { numFmtId: next, formatCode: code }));
		return String(next);
	};
	const generatedXfs = Array.from(generated.getElementsByTagNameNS(NS, 'cellXfs')[0].children);
	const styleIndices = new Map<string, number>();
	for (let i = 0; i < data.sheets.length; i++) {
		const sheet = data.sheets[i],
			path = `xl/worksheets/sheet${i + 1}.xml`;
		const doc = parse(await zip.file(path)!.async('string'));
		// SheetJS omits empty cells. Styled blanks still carry borders/fills and must survive.
		const sheetData = doc.getElementsByTagNameNS(NS, 'sheetData')[0];
		const present = new Set(
			Array.from(doc.getElementsByTagNameNS(NS, 'c')).map((c) => c.getAttribute('r'))
		);
		for (const key of Object.keys(sheet.cells)) {
			if (present.has(key)) continue;
			const rowNumber = String(cellKeyToCoord(key).row + 1);
			let row = Array.from(sheetData.children).find((r) => r.getAttribute('r') === rowNumber);
			if (!row) {
				row = doc.createElementNS(NS, 'row');
				row.setAttribute('r', rowNumber);
				sheetData.insertBefore(
					row,
					Array.from(sheetData.children).find(
						(r) => Number(r.getAttribute('r')) > Number(rowNumber)
					) ?? null
				);
			}
			const cell = doc.createElementNS(NS, 'c');
			cell.setAttribute('r', key);
			row.insertBefore(
				cell,
				Array.from(row.children).find(
					(c) => cellKeyToCoord(c.getAttribute('r')!).col > cellKeyToCoord(key).col
				) ?? null
			);
		}

		for (const node of Array.from(doc.getElementsByTagNameNS(NS, 'c'))) {
			const cell = sheet.cells[node.getAttribute('r')!];
			if (!cell) continue;
			if (
				data.xlsxStyles &&
				cell.xlsxStyle != null &&
				cell.xlsxStyleSnapshot === JSON.stringify(cell.s)
			) {
				node.setAttribute('s', String(cell.xlsxStyle));
				continue;
			}
			const xf = generatedXfs[Number(node.getAttribute('s') ?? 0)];
			const numFmtId = formatId(xf.getAttribute('numFmtId') ?? '0');
			const s = cell.s ?? {},
				signature = JSON.stringify([s, numFmtId]);
			let index = styleIndices.get(signature);
			if (index == null) {
				const font = element('font');
				if (s.fontFamily) font.append(element('name', { val: s.fontFamily }));
				if (s.fontSize) font.append(element('sz', { val: s.fontSize }));
				if (s.color) font.append(element('color', { rgb: 'FF' + s.color.replace('#', '') }));
				for (const [key, tag] of [
					['bold', 'b'],
					['italic', 'i'],
					['underline', 'u'],
					['strike', 'strike']
				] as const)
					if (s[key]) font.append(element(tag));
				const fill = element('fill'),
					pattern = element('patternFill', { patternType: s.bgColor ? 'solid' : 'none' });
				if (s.bgColor)
					pattern.append(element('fgColor', { rgb: 'FF' + s.bgColor.replace('#', '') }));
				fill.append(pattern);
				const border = element('border');
				for (const side of ['left', 'right', 'top', 'bottom'] as const) {
					const b = s.borders?.[side],
						edge = element(side, b ? { style: b.style } : {});
					if (b?.color) edge.append(element('color', { rgb: 'FF' + b.color.replace('#', '') }));
					border.append(edge);
				}
				const out = element('xf', {
					numFmtId,
					fontId: append('fonts', font),
					fillId: append('fills', fill),
					borderId: append('borders', border),
					xfId: 0,
					applyFont: 1,
					applyFill: 1,
					applyBorder: 1,
					applyAlignment: 1,
					applyNumberFormat: 1
				});
				const align = element('alignment');
				if (s.align) align.setAttribute('horizontal', s.align);
				if (s.valign) align.setAttribute('vertical', s.valign);
				if (s.wrap != null) align.setAttribute('wrapText', s.wrap ? '1' : '0');
				if (s.rotation != null) align.setAttribute('textRotation', String(s.rotation));
				out.append(align);
				index = append('cellXfs', out);
				styleIndices.set(signature, index);
			}
			node.setAttribute('s', String(index));
		}
		for (const [tag, xml] of Object.entries(sheet.xlsxMetadata ?? {})) {
			for (const old of children(doc.documentElement, tag)) old.remove();
			for (const element of Array.from(
				parse(`<metadata>${xml}</metadata>`).documentElement.children
			))
				doc.documentElement.append(doc.importNode(element, true));
		}
		// Panes can be changed in the editor after import.
		let views = children(doc.documentElement, 'sheetViews')[0];
		if (!views) {
			views = doc.createElementNS(NS, 'sheetViews');
			doc.documentElement.append(views);
		}
		let view = children(views, 'sheetView')[0];
		if (!view) {
			view = doc.createElementNS(NS, 'sheetView');
			view.setAttribute('workbookViewId', '0');
			views.append(view);
		}
		for (const pane of children(view, 'pane')) pane.remove();
		if (sheet.freeze && (sheet.freeze.rows || sheet.freeze.cols)) {
			const pane = doc.createElementNS(NS, 'pane');
			for (const [key, value] of Object.entries({
				state: 'frozen',
				xSplit: String(sheet.freeze.cols),
				ySplit: String(sheet.freeze.rows),
				topLeftCell: utils.encode_cell({ r: sheet.freeze.rows, c: sheet.freeze.cols })
			}))
				pane.setAttribute(key, value);
			view.prepend(pane);
		}
		// OOXML worksheet child order is significant to Excel.
		const order = [
			'sheetPr',
			'dimension',
			'sheetViews',
			'sheetFormatPr',
			'cols',
			'sheetData',
			'sheetCalcPr',
			'sheetProtection',
			'protectedRanges',
			'scenarios',
			'autoFilter',
			'sortState',
			'dataConsolidate',
			'customSheetViews',
			'mergeCells',
			'phoneticPr',
			'conditionalFormatting',
			'dataValidations',
			'hyperlinks',
			'printOptions',
			'pageMargins',
			'pageSetup',
			'headerFooter',
			'rowBreaks',
			'colBreaks',
			'customProperties',
			'cellWatches',
			'ignoredErrors',
			'smartTags',
			'drawing',
			'legacyDrawing',
			'legacyDrawingHF',
			'picture',
			'oleObjects',
			'controls',
			'webPublishItems',
			'tableParts',
			'extLst'
		];
		for (const child of Array.from(doc.documentElement.children).sort(
			(a, b) => order.indexOf(a.localName) - order.indexOf(b.localName)
		))
			doc.documentElement.append(child);
		zip.file(path, serialize(doc));
	}
	zip.file('xl/styles.xml', serialize(styles));
	if (data.xlsxTheme) zip.file('xl/theme/theme1.xml', data.xlsxTheme);
	return zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
}

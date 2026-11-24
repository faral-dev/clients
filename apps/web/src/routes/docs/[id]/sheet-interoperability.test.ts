// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { SSF, utils, write } from 'xlsx';
import JSZip from 'jszip';
import HyperFormula from 'hyperformula';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { importSpreadsheet } from './sheet-import.js';
import { exportSpreadsheet } from './sheet-export.js';
import {
	populateFormulaEngine,
	formulaDisplay,
	invalidateFormulaCaches
} from './sheet-formulas.js';
import { nextVisibleCell, internalLinkTarget } from './sheet-presentation.js';
import { formatCellValue, cellKeyToCoord } from './sheet-types.js';

/** Small fixture with explicit OOXML for metadata the CE writer cannot generate. */
async function fixture() {
	const book = utils.book_new(),
		ws = utils.aoa_to_sheet([
			[46027, 0.325, -1234.5, 'Merged'],
			[
				{ t: 'n', f: 'SUM(B1,Later!A1)', v: 2.325 },
				{ t: 'n', f: 'UNSUPPORTED_FN(B1)', v: 99 },
				{ t: 'n', f: '1/0', v: 7 }
			],
			['Styled', 'Link', 'Note']
		]);
	ws.A1.z = 'yyyy-mm-dd';
	ws.B1.z = '0.0%';
	ws.C1.z = '$#,##0.00;[Red]($#,##0.00)';
	ws.B3.l = { Target: 'https://example.com', Tooltip: 'Example' };
	ws.C3.c = [{ a: 'Tester', t: 'Keep this note' }];
	ws['!merges'] = [utils.decode_range('D1:E1')];
	ws['!cols'] = [{ wpx: 140 }, { hidden: true }];
	ws['!rows'] = [{ hpt: 30 }, {}, { hidden: true }];
	utils.book_append_sheet(book, ws, 'First');
	utils.book_append_sheet(book, utils.aoa_to_sheet([[2]]), 'Later');
	book.Workbook = {
		Sheets: [
			{ name: 'First', Hidden: 0 },
			{ name: 'Later', Hidden: 2 }
		],
		Names: [{ Name: 'NamedValue', Ref: "'Later'!$A$1" }]
	};
	const zip = await JSZip.loadAsync(write(book, { type: 'array', bookType: 'xlsx' }));
	let styles = await zip.file('xl/styles.xml')!.async('string');
	// Insert at index zero; all original styles continue to exercise inheritance/default records.
	styles = styles.replace(
		'<fonts count="1">',
		'<fonts count="2"><font><name val="Georgia"/><sz val="18"/><b/><i/><u/><color rgb="FF123456"/></font>'
	);
	styles = styles.replace(
		'<fills count="2">',
		'<fills count="3"><fill><patternFill patternType="solid"><fgColor rgb="FF1F4E78"/></patternFill></fill>'
	);
	styles = styles.replace(
		'<borders count="1">',
		'<borders count="2"><border><bottom style="medium"><color rgb="FF00FF00"/></bottom></border>'
	);
	const doc = new DOMParser().parseFromString(styles, 'application/xml'),
		xfs = doc.getElementsByTagName('cellXfs')[0],
		styleIndex = xfs.children.length;
	const xf = doc.createElementNS(doc.documentElement.namespaceURI, 'xf');
	for (const [k, v] of Object.entries({ numFmtId: '0', fontId: '0', fillId: '0', borderId: '0' }))
		xf.setAttribute(k, v);
	const a = doc.createElementNS(doc.documentElement.namespaceURI, 'alignment');
	for (const [k, v] of Object.entries({
		horizontal: 'center',
		vertical: 'top',
		wrapText: '1',
		textRotation: '45'
	}))
		a.setAttribute(k, v);
	xf.append(a);
	xfs.append(xf);
	xfs.setAttribute('count', String(xfs.children.length));
	zip.file('xl/styles.xml', new XMLSerializer().serializeToString(doc));
	let xml = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
	xml = xml.replace(/<c r="A3"[^>]*>/, `<c r="A3" s="${styleIndex}" t="str">`);
	xml = xml.replace(
		/<sheetViews>[\s\S]*?<\/sheetViews>/,
		'<sheetViews><sheetView workbookViewId="0"><pane xSplit="1" ySplit="2" topLeftCell="B3" state="frozen"/></sheetView></sheetViews>'
	);
	xml = xml.replace(
		'</worksheet>',
		'<dataValidations count="1"><dataValidation type="list" sqref="D2"><formula1>"A,B"</formula1></dataValidation></dataValidations><pageSetup orientation="landscape"/><headerFooter><oddHeader>Test header</oddHeader></headerFooter><rowBreaks count="1" manualBreakCount="1"><brk id="3" max="16383" man="1"/></rowBreaks></worksheet>'
	);
	zip.file('xl/worksheets/sheet1.xml', xml);
	return zip.generateAsync({ type: 'arraybuffer' });
}
it('separates numeric values from date, percentage, currency and accounting displays', async () => {
	const cells = (await importSpreadsheet(await fixture())).sheets[0].cells;
	expect(cells.A1.v).toBe(46027);
	expect(formatCellValue(cells.A1.v, cells.A1.s?.fmt)).toBe('2026-01-05');
	expect(formatCellValue(cells.B1.v, cells.B1.s?.fmt)).toBe('32.5%');
	expect(formatCellValue(cells.C1.v, cells.C1.s?.fmt)).toBe('($1,234.50)');
	expect(formatCellValue(1, 'yyyy-mm-dd', true)).toBe('1904-01-02');
	expect(formatCellValue(46027.5, 'yyyy-mm-dd hh:mm')).toBe('2026-01-05 12:00');
	expect(formatCellValue(1234.5, '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)')).toContain(
		'1,234.50'
	);
});
it('maps geometry, visibility, styles, panes, links, notes and print/validation metadata', async () => {
	const book = await importSpreadsheet(await fixture()),
		sheet = book.sheets[0];
	expect(book.sheets.map((s) => [s.name, s.hidden])).toEqual([
		['First', 0],
		['Later', 2]
	]);
	expect(sheet.colWidths.A).toBe(140);
	expect(sheet.rowHeights['1']).toBe(40);
	expect(sheet.hiddenCols).toEqual([1]);
	expect(sheet.hiddenRows).toEqual([2]);
	expect(sheet.merges).toEqual([utils.decode_range('D1:E1')]);
	expect(sheet.freeze).toEqual({ rows: 2, cols: 1 });
	expect(sheet.cells.A3.s).toMatchObject({
		fontFamily: 'Georgia',
		fontSize: 18,
		bold: true,
		italic: true,
		underline: true,
		color: '#123456',
		bgColor: '#1F4E78',
		align: 'center',
		valign: 'top',
		wrap: true,
		rotation: 45,
		borders: { bottom: { style: 'medium', color: '#00FF00' } }
	});
	expect(sheet.cells.B3.link?.target).toBe('https://example.com');
	expect(sheet.cells.C3.comments).toEqual([{ author: 'Tester', text: 'Keep this note' }]);
	expect(sheet.xlsxMetadata?.pageSetup).toContain('landscape');
	expect(sheet.xlsxMetadata?.dataValidations).toContain('sqref="D2"');
	expect(sheet.xlsxMetadata?.headerFooter).toContain('Test header');
	expect(sheet.xlsxMetadata?.rowBreaks).toContain('id="3"');
});
it('evaluates supported formulas, distinguishes genuine caches and invalidates them on dependency edits', async () => {
	const book = await importSpreadsheet(await fixture()),
		cell = book.sheets[0].cells,
		hf = HyperFormula.buildEmpty({ licenseKey: 'gpl-v3' });
	try {
		const id = populateFormulaEngine(hf, book).get(book.sheets[0].id)!;
		expect(cell.A2.f).toBe('SUM(B1,Later!A1)');
		expect(formulaDisplay(cell.A2, hf.getCellValue({ sheet: id, row: 1, col: 0 }))).toEqual({
			value: 2.325,
			status: 'calculated'
		});
		expect(formulaDisplay(cell.B2, hf.getCellValue({ sheet: id, row: 1, col: 1 }))).toEqual({
			value: 99,
			status: 'cached'
		});
		expect(formulaDisplay(cell.C2, hf.getCellValue({ sheet: id, row: 1, col: 2 }))).toMatchObject({
			value: '#DIV/0!',
			status: 'error'
		});
		invalidateFormulaCaches(book);
		hf.setCellContents({ sheet: id, row: 0, col: 1 }, [[10]]);
		expect(formulaDisplay(cell.B2, hf.getCellValue({ sheet: id, row: 1, col: 1 }))).toMatchObject({
			status: 'error'
		});
		expect(cell.B2.f).toBe('UNSUPPORTED_FN(B1)');
	} finally {
		hf.destroy();
	}
});
it('round-trips original formulas/styles and edited styles, notes, visibility and layout metadata', async () => {
	const book = await importSpreadsheet(await fixture());
	book.sheets[0].cells.D5 = {
		v: 0.42,
		s: {
			fmt: '0.0%',
			bold: true,
			bgColor: '#112233',
			fontFamily: 'Arial',
			fontSize: 12,
			wrap: true
		}
	};
	book.sheets[0].cells.E5 = { v: null, s: { bgColor: '#334455' } };
	book.sheets[0].freeze = { rows: 1, cols: 0 };
	const round = await importSpreadsheet(await exportSpreadsheet(book)),
		sheet = round.sheets[0];
	expect(sheet.cells.E5?.s?.bgColor).toBe('#334455');
	expect(sheet.cells.A2.f).toBe(book.sheets[0].cells.A2.f);
	expect(sheet.cells.B2.cache).toEqual({ value: 99, valid: true });
	expect(sheet.cells.A3.s).toEqual(book.sheets[0].cells.A3.s);
	expect(sheet.cells.D5.s).toMatchObject(book.sheets[0].cells.D5.s!);
	expect(sheet.cells.B3.link).toEqual(book.sheets[0].cells.B3.link);
	expect(sheet.cells.C3.comments).toEqual(book.sheets[0].cells.C3.comments);
	expect(sheet.hiddenRows).toEqual([2]);
	expect(sheet.hiddenCols).toEqual([1]);
	expect(round.sheets[1].hidden).toBe(2);
	expect(sheet.freeze).toEqual({ rows: 1, cols: 0 });
	expect(sheet.merges).toEqual(book.sheets[0].merges);
	expect(round.names).toEqual(book.names);
	expect(sheet.xlsxMetadata?.headerFooter).toContain('Test header');
	expect(sheet.xlsxMetadata?.dataValidations).toContain('sqref="D2"');
});
it('calculates the stress workbook with no invented caches and verifies KPI arithmetic independently', async () => {
	const bytes = readFileSync(
		resolve(import.meta.dirname, './fixtures/xlsx-interoperability-stress-test.xlsx')
	);
	const book = await importSpreadsheet(
			bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
		),
		hf = HyperFormula.buildEmpty({ licenseKey: 'gpl-v3' });
	try {
		const ids = populateFormulaEngine(hf, book),
			formulas = book.sheets.flatMap((s) =>
				Object.entries(s.cells)
					.filter(([, c]) => c.f)
					.map(([key, c]) => ({
						cell: c,
						value: hf.getCellValue({ sheet: ids.get(s.id)!, ...cellKeyToCoord(key) })
					}))
			);
		expect(formulas).toHaveLength(317);
		expect(formulas.filter((f) => f.cell.cache)).toHaveLength(0);
		expect(formulas.filter((f) => typeof f.value === 'object')).toEqual([]);
		const tx = book.sheets.find((s) => s.name === 'Transactions')!,
			ref = book.sheets.find((s) => s.name === 'Reference')!;
		let revenue = 0,
			profit = 0;
		const monthly = Array(6).fill(0);
		for (let row = 2; row <= 41; row++) {
			const product = tx.cells[`D${row}`].v,
				quantity = tx.cells[`E${row}`].v,
				lookup = [2, 3, 4, 5].find((r) => ref.cells[`C${r}`].v === product)!;
			const sales =
					Math.round(quantity * ref.cells[`D${lookup}`].v * (1 - tx.cells[`G${row}`].v) * 100) /
					100,
				cost = Math.round(quantity * ref.cells[`E${lookup}`].v * 100) / 100;
			revenue += sales;
			profit += sales - cost;
			const month = SSF.parse_date_code(tx.cells[`A${row}`].v).m;
			monthly[month - 1] += sales;
		}
		const round = await importSpreadsheet(await exportSpreadsheet(book));
		expect(round.sheets.flatMap((s) => Object.values(s.cells)).filter((c) => c.cache)).toHaveLength(
			0
		);
		expect(round.sheets[1].colWidths).toEqual(book.sheets[1].colWidths);
		expect(book.sheets[1].colWidths.A).toBe(84);
		expect(book.sheets[1].defaultRowHeight).toBe(20);
		expect(round.sheets[2].cells.G16?.s).toEqual(book.sheets[2].cells.G16?.s);
		const forecastId = ids.get(book.sheets[2].id)!;
		monthly.forEach((value, col) =>
			expect(hf.getCellValue({ sheet: forecastId, row: 6, col: col + 1 })).toBeCloseTo(value, 2)
		);
		const id = ids.get(book.sheets[0].id)!;
		expect(hf.getCellValue({ sheet: id, row: 4, col: 0 })).toBeCloseTo(revenue, 2);
		expect(hf.getCellValue({ sheet: id, row: 4, col: 2 })).toBeCloseTo(profit, 2);
	} finally {
		hf.destroy();
	}
});

it('skips hidden rows/columns and merged interiors when moving the selection', async () => {
	const sheet = (await importSpreadsheet(await fixture())).sheets[0];
	expect(nextVisibleCell(sheet, 0, 0, 0, 1)).toEqual({ row: 0, col: 2 });
	expect(nextVisibleCell(sheet, 1, 0, 1, 0)).toEqual({ row: 3, col: 0 });
	expect(nextVisibleCell(sheet, 0, 3, 0, 1)).toEqual({ row: 0, col: 5 });
	expect(nextVisibleCell(sheet, 0, 5, 0, -1)).toEqual({ row: 0, col: 3 });
});

it('resolves quoted internal links while keeping hidden worksheets hidden', async () => {
	const book = await importSpreadsheet(await fixture());
	expect(internalLinkTarget("#'First'!$C$3", book.sheets)).toEqual({
		sheetId: book.sheets[0].id,
		row: 2,
		col: 2
	});
	expect(internalLinkTarget('#Later!A1', book.sheets)).toBeUndefined();
	expect(internalLinkTarget('https://example.com', book.sheets)).toBeUndefined();
});

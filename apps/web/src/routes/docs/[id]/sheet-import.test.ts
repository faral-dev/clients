// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { utils, write } from 'xlsx';
import { importSpreadsheet } from './sheet-import.js';

it.each(['xlsx', 'biff8'] as const)(
	'imports %s values, formulas and all worksheet tabs',
	async (bookType) => {
		const book = utils.book_new();
		const sheet = utils.aoa_to_sheet([
			['Budget', 12],
			['Total', { t: 'n', v: 24, f: 'B1*2' }]
		]);
		sheet['BA1'] = { t: 's', v: 'Beyond AZ' };
		sheet['!ref'] = 'A1:BA2';
		utils.book_append_sheet(book, sheet, 'Budget');
		utils.book_append_sheet(book, utils.aoa_to_sheet([[42]]), 'Forecast');
		const imported = await importSpreadsheet(write(book, { type: 'array', bookType }));
		expect(imported.type).toBe('spreadsheet');
		expect(imported.sheets.map((s) => s.name)).toEqual(['Budget', 'Forecast']);
		expect(imported.sheets[0].cells.A1.v).toBe('Budget');
		// XLSX stores formula text; the legacy BIFF writer does not compile string formulas.
		if (bookType === 'xlsx') expect(imported.sheets[0].cells.B2.f).toBe('B1*2');
		expect(imported.sheets[0].cells.BA1.v).toBe('Beyond AZ');
		expect(imported.sheets[0].colCount).toBe(53);
		expect(imported.sheets[1].cells.A1.v).toBe(42);
		expect(imported.activeSheetId).toBe(imported.sheets[0].id);
		expect(imported.sheets[1].id).not.toBe(imported.sheets[0].id);
	}
);

it('retains an empty worksheet and the local CSV import path', async () => {
	const book = utils.book_new();
	utils.book_append_sheet(book, {}, 'Empty');
	const imported = await importSpreadsheet(write(book, { type: 'array', bookType: 'xlsx' }));
	expect(imported.sheets[0].cells).toEqual({});
	const csv = await importSpreadsheet(new TextEncoder().encode('Name,Amount\nRent,100').buffer);
	expect(csv.sheets[0].cells.B2.v).toBe(100);
});

// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import HyperFormula from 'hyperformula';
import { formulaDisplay, populateFormulaEngine } from './sheet-formulas.js';
import { cellKeyToCoord, formatCellValue } from './sheet-types.js';
import type { CellData, SheetData } from './sheet-types.js';

/**
 * Formula behaviour regressions for the sheet editor. These lock the Excel-compatible
 * semantics Faral relies on, including the cases a small standalone evaluator often gets
 * wrong: precedence, empty ranges, text coercion, error propagation and cycles.
 */

function workbook(cells: Record<string, CellData>): SheetData {
	return {
		type: 'spreadsheet',
		version: 1,
		sheets: [
			{
				id: 'sheet-1',
				name: 'Sheet1',
				cells,
				colWidths: {},
				rowHeights: {},
				colCount: 20,
				rowCount: 20
			}
		],
		activeSheetId: 'sheet-1',
		defaultColWidth: 100,
		defaultRowHeight: 24
	};
}

interface EvaluatedSheet {
	value(key: string): unknown;
	status(key: string): string;
	set(key: string, value: string | number | boolean | null): void;
}

function withSheet(cells: Record<string, CellData>, run: (sheet: EvaluatedSheet) => void): void {
	const book = workbook(cells);
	const hf = HyperFormula.buildEmpty({ licenseKey: 'gpl-v3' });
	try {
		const id = populateFormulaEngine(hf, book).get(book.sheets[0].id);
		if (id == null) throw new Error('sheet was not added to HyperFormula');
		const result = (key: string) => {
			const { row, col } = cellKeyToCoord(key);
			return formulaDisplay(book.sheets[0].cells[key], hf.getCellValue({ sheet: id, row, col }));
		};
		run({
			value: (key) => result(key).value,
			status: (key) => result(key).status,
			set: (key, value) => {
				const { row, col } = cellKeyToCoord(key);
				hf.setCellContents({ sheet: id, row, col }, [[value]]);
			}
		});
	} finally {
		hf.destroy();
	}
}

describe('formula precedence', () => {
	it('follows HyperFormula/Excel precedence rather than mathematical right-associative power', () => {
		withSheet(
			{
				A1: { v: null, f: '-2^2' },
				A2: { v: null, f: '2^3^2' },
				A3: { v: null, f: '(1+2)*-3' },
				A4: { v: null, f: '10-4-3' },
				A5: { v: null, f: '2*3+4*5' }
			},
			(sheet) => {
				expect(sheet.value('A1')).toBe(4);
				expect(sheet.value('A2')).toBe(64);
				expect(sheet.value('A3')).toBe(-9);
				expect(sheet.value('A4')).toBe(3);
				expect(sheet.value('A5')).toBe(26);
			}
		);
	});
});

describe('dependency propagation', () => {
	it('recalculates dependents when a source cell changes', () => {
		withSheet(
			{
				A1: { v: 2 },
				A2: { v: 3 },
				A3: { v: null, f: 'A1*A2+1' }
			},
			(sheet) => {
				expect(sheet.value('A3')).toBe(7);
				expect(sheet.status('A3')).toBe('calculated');
				sheet.set('A1', 10);
				expect(sheet.value('A3')).toBe(31);
			}
		);
	});
});

describe('ranges and empty cells', () => {
	it('sums forward and reverse ranges and keeps MAX-MIN arithmetic', () => {
		withSheet(
			{
				A1: { v: 2 },
				A2: { v: 3 },
				A3: { v: 7 },
				B1: { v: null, f: 'SUM(A1:A3)' },
				B2: { v: null, f: 'SUM(A3:A1)' },
				B3: { v: null, f: 'MAX(A1:A3)-MIN(A1:A3)' }
			},
			(sheet) => {
				expect(sheet.value('B1')).toBe(12);
				expect(sheet.value('B2')).toBe(12);
				expect(sheet.value('B3')).toBe(5);
			}
		);
	});

	it('treats empty cells as zero in arithmetic and ignores them in AVERAGE', () => {
		withSheet(
			{
				A1: { v: 4 },
				A3: { v: 8 },
				B1: { v: null, f: 'AVERAGE(A1:A3)' },
				B2: { v: null, f: 'A2+1' },
				B3: { v: null, f: 'AVERAGE(C1:C3)' }
			},
			(sheet) => {
				expect(sheet.value('B1')).toBe(6);
				expect(sheet.value('B2')).toBe(1);
				expect(sheet.value('B3')).toBe('#DIV/0!');
			}
		);
	});
});

describe('text coercion', () => {
	it('returns #VALUE! for text arithmetic and ignores text in SUM', () => {
		withSheet(
			{
				A1: { v: 'hello' },
				B1: { v: null, f: 'A1+1' },
				B2: { v: null, f: 'SUM(A1:A2, 4)' }
			},
			(sheet) => {
				expect(sheet.value('B1')).toBe('#VALUE!');
				expect(sheet.value('B2')).toBe(4);
			}
		);
	});
});

describe('errors', () => {
	it('propagates errors and distinguishes DIV/0, NAME and parse errors', () => {
		withSheet(
			{
				A1: { v: null, f: '1/0' },
				A2: { v: null, f: 'A1+1' },
				A3: { v: null, f: 'FOO(1)' },
				A4: { v: null, f: '1+' }
			},
			(sheet) => {
				expect(sheet.value('A1')).toBe('#DIV/0!');
				expect(sheet.value('A2')).toBe('#DIV/0!');
				expect(sheet.value('A3')).toBe('#NAME?');
				expect(sheet.value('A4')).toBe('#ERROR!');
			}
		);
	});

	it('never hides a real arithmetic error behind a stale Excel cache', () => {
		const cell: CellData = {
			v: null,
			f: '1/0',
			cache: { value: 7, valid: true }
		};
		expect(formulaDisplay(cell, { type: 'DIV_BY_ZERO', value: '#DIV/0!' })).toEqual({
			value: '#DIV/0!',
			status: 'error'
		});
	});

	it('uses a cached result only for unsupported NAME/ERROR formulas', () => {
		const cell: CellData = {
			v: null,
			f: 'UNSUPPORTED_FN(B1)',
			cache: { value: 99, valid: true }
		};
		expect(formulaDisplay(cell, { type: 'NAME', value: '#NAME?' })).toEqual({
			value: 99,
			status: 'cached'
		});
		cell.cache!.valid = false;
		expect(formulaDisplay(cell, { type: 'NAME', value: '#NAME?' })).toEqual({
			value: '#NAME?',
			status: 'error'
		});
	});
});

describe('cycles', () => {
	it('marks a cycle and its dependents, then recalculates after the cycle is broken', () => {
		withSheet(
			{
				A1: { v: null, f: 'B1' },
				B1: { v: null, f: 'A1' },
				C1: { v: null, f: 'A1+1' }
			},
			(sheet) => {
				expect(sheet.value('A1')).toBe('#CYCLE!');
				expect(sheet.value('B1')).toBe('#CYCLE!');
				expect(sheet.value('C1')).toBe('#CYCLE!');
				sheet.set('B1', 5);
				expect(sheet.value('A1')).toBe(5);
				expect(sheet.value('C1')).toBe(6);
			}
		);
	});

	it('marks a self-reference as a cycle', () => {
		withSheet({ A1: { v: null, f: 'A1+1' } }, (sheet) => {
			expect(sheet.value('A1')).toBe('#CYCLE!');
		});
	});
});

describe('logic, case-insensitive references and display', () => {
	it('evaluates comparisons, lazy IF branches and lower-case cell references', () => {
		withSheet(
			{
				A1: { v: 10 },
				B1: { v: null, f: 'IF(A1>5, 1, 0)' },
				B2: { v: null, f: '(A1>=10)+(A1<>10)' },
				B3: { v: null, f: 'IF(A1<5, 1/0, 7)' },
				B4: { v: null, f: 'A1=10' },
				C1: { v: null, f: 'a1*2' }
			},
			(sheet) => {
				expect(sheet.value('B1')).toBe(1);
				expect(sheet.value('B2')).toBe(1);
				// The unchosen IF branch must not be evaluated.
				expect(sheet.value('B3')).toBe(7);
				expect(sheet.value('B4')).toBe(true);
				expect(sheet.value('C1')).toBe(20);
			}
		);
	});

	it('displays ordinary floating-point sums without binary noise', () => {
		withSheet({ A1: { v: null, f: '0.1+0.2' } }, (sheet) => {
			const value = sheet.value('A1');
			expect(value).toBe(0.3);
			expect(formatCellValue(value)).toBe('0.3');
		});
	});
});

import { describe, expect, it } from 'vitest';
import {
	cellKeyToCoord,
	colToLetter,
	coordToCellKey,
	formatCellValue,
	letterToCol
} from './sheet-types.js';

describe('column letters', () => {
	it.each([
		[0, 'A'],
		[25, 'Z'],
		[26, 'AA'],
		[51, 'AZ'],
		[52, 'BA'],
		[701, 'ZZ'],
		[702, 'AAA'],
		[16383, 'XFD'] // Excel's last column
	])('column %i is %s, and back', (col, letters) => {
		expect(colToLetter(col)).toBe(letters);
		expect(letterToCol(letters)).toBe(col);
	});

	it('round-trips every column up to AAA', () => {
		for (let c = 0; c <= 702; c++) expect(letterToCol(colToLetter(c))).toBe(c);
	});
});

describe('cell keys', () => {
	it('converts between A1 keys and 0-based coordinates', () => {
		expect(cellKeyToCoord('A1')).toEqual({ row: 0, col: 0 });
		expect(cellKeyToCoord('C10')).toEqual({ row: 9, col: 2 });
		expect(cellKeyToCoord('AA100')).toEqual({ row: 99, col: 26 });
		expect(coordToCellKey(9, 2)).toBe('C10');
		expect(coordToCellKey(99, 26)).toBe('AA100');
	});

	it('maps keys that are not A1 references to A1', () => {
		for (const bad of ['', 'a1', '1A', 'A', '12', 'A1B']) {
			expect(cellKeyToCoord(bad)).toEqual({ row: 0, col: 0 });
		}
	});
});

describe('formatCellValue', () => {
	it('shows empty cells as empty', () => {
		expect(formatCellValue(null)).toBe('');
		expect(formatCellValue(undefined, 'number')).toBe('');
		expect(formatCellValue('')).toBe('');
	});

	it('shows values as they are without a format, or when they are not numbers', () => {
		expect(formatCellValue(1234.5)).toBe('1234.5');
		expect(formatCellValue('Total', 'currency')).toBe('Total');
		expect(formatCellValue(true)).toBe('true');
		expect(formatCellValue({ error: '#REF!' }, 'number')).toBe('[object Object]');
	});

	it('formats currency as euros', () => {
		expect(formatCellValue(1234.5, 'currency')).toBe('€1,234.50');
		expect(formatCellValue('-3', 'currency')).toBe('-€3.00');
	});

	it('formats a fraction as a percentage with one decimal', () => {
		expect(formatCellValue(0.125, 'percent')).toBe('12.5%');
		expect(formatCellValue('1', 'percent')).toBe('100.0%');
	});

	it('formats numbers with two decimals in the user locale', () => {
		const expected = (1234.5).toLocaleString(undefined, {
			minimumFractionDigits: 2,
			maximumFractionDigits: 2
		});
		expect(formatCellValue(1234.5, 'number')).toBe(expected);
		expect(formatCellValue(2, 'number')).toMatch(/^2[.,]00$/);
	});

	it('formats a timestamp as a date, and leaves an out-of-range one alone', () => {
		const ts = Date.UTC(2026, 9, 3, 12);
		expect(formatCellValue(ts, 'date')).toBe(new Date(ts).toLocaleDateString());
		expect(formatCellValue(1e20, 'date')).toBe('100000000000000000000');
	});

	it('ignores an unknown format', () => {
		expect(formatCellValue(5, 'fraction')).toBe('5');
	});
});

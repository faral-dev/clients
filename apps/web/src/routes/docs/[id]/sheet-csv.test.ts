import { describe, expect, it } from 'vitest';
import { csvCell, reorderedRows } from './sheet-csv.js';

describe('csvCell', () => {
	it('makes a cell that a spreadsheet program would run into text', () => {
		expect(csvCell('=HYPERLINK("https://evil.test","x")')).toBe(
			`"'=HYPERLINK(""https://evil.test"",""x"")"`
		);
		expect(csvCell('=1+1')).toBe("'=1+1");
		expect(csvCell('+cmd|x')).toBe("'+cmd|x");
		expect(csvCell('-2+3')).toBe("'-2+3");
		expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
		expect(csvCell('\t=1+1')).toBe("'\t=1+1");
	});

	it('leaves numbers and ordinary text as they are', () => {
		for (const plain of ['-5', '+3.2', '42', 'hello', 'a=b', 'x@example.test', ''])
			expect(csvCell(plain), plain).toBe(plain);
	});

	it('quotes commas, quotes and line breaks', () => {
		expect(csvCell('a,b')).toBe('"a,b"');
		// A number with a decimal comma is still a number: quoted for the comma, no apostrophe.
		expect(csvCell('-0,5')).toBe('"-0,5"');
		expect(csvCell('say "hi"')).toBe('"say ""hi"""');
		expect(csvCell('two\nlines')).toBe('"two\nlines"');
	});
});

describe('reorderedRows', () => {
	it('moves every row once: no row is copied twice and none is lost', () => {
		// Rows 0..2 hold a, b, c in two columns. The new order is c, a, b.
		const grid = [
			['a1', 'a2'],
			['b1', 'b2'],
			['c1', 'c2']
		];
		const writes = reorderedRows([2, 0, 1], 0, 2, (r, c) => grid[r][c]);
		// Apply the writes to the grid they were read from, as the editor does.
		for (const w of writes) grid[w.row][w.col] = w.value;
		expect(grid).toEqual([
			['c1', 'c2'],
			['a1', 'a2'],
			['b1', 'b2']
		]);
	});

	it('writes nothing for a row that stays where it is', () => {
		const grid = [['a'], ['b'], ['c']];
		expect(reorderedRows([0, 2, 1], 0, 1, (r, c) => grid[r][c]).map((w) => w.row)).toEqual([1, 2]);
	});

	it('counts from the first sorted row', () => {
		const grid = [['head'], ['b'], ['a']];
		expect(reorderedRows([2, 1], 1, 1, (r, c) => grid[r][c])).toEqual([
			{ row: 1, col: 0, value: 'a' },
			{ row: 2, col: 0, value: 'b' }
		]);
	});
});

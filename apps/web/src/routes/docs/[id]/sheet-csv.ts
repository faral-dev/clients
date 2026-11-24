/**
 * One cell of a CSV export.
 *
 * A spreadsheet program reads a cell that starts with `=`, `+`, `-` or `@` (or a tab or a
 * carriage return before one) as a formula, and a formula can fetch an address or run a
 * command. Such a cell gets a leading apostrophe, which makes the program read it as text. A
 * plain number, such as -5 or +3.2, stays as it is.
 */
export function csvCell(value: string): string {
	let out = value;
	if (/^[=+\-@\t\r]/.test(out) && !/^[+-]?\d+(?:[.,]\d+)?$/.test(out.trim())) out = `'${out}`;
	return /[",\n\r]/.test(out) ? `"${out.replace(/"/g, '""')}"` : out;
}

/**
 * The cell values of the rows `from`..`to` in a new row order, as a list of writes. Every
 * value is read before any is written: a sort that writes a row while it still reads the others
 * copies some rows twice and loses the rest.
 */
export function reorderedRows(
	order: number[],
	firstRow: number,
	colCount: number,
	read: (row: number, col: number) => string
): { row: number; col: number; value: string }[] {
	const snapshot = order.map((src) => Array.from({ length: colCount }, (_, c) => read(src, c)));
	const writes: { row: number; col: number; value: string }[] = [];
	order.forEach((src, i) => {
		const dest = firstRow + i;
		if (src === dest) return;
		snapshot[i].forEach((value, col) => writes.push({ row: dest, col, value }));
	});
	return writes;
}

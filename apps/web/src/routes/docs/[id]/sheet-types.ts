import { SSF } from 'xlsx';

export interface SheetData {
	type: 'spreadsheet';
	version: 1;
	sheets: SheetTab[];
	activeSheetId: string;
	defaultColWidth: number;
	defaultRowHeight: number;
	date1904?: boolean;
	names?: { name: string; ref: string; sheet?: number; hidden?: boolean }[];
	xlsxStyles?: string;
	xlsxTheme?: string;
}

export interface SheetTab {
	id: string;
	name: string;
	cells: Record<string, CellData>;
	colWidths: Record<string, number>;
	rowHeights: Record<string, number>;
	colCount: number;
	rowCount: number;
	hidden?: 0 | 1 | 2;
	hiddenRows?: number[];
	hiddenCols?: number[];
	merges?: { s: { r: number; c: number }; e: { r: number; c: number } }[];
	freeze?: { rows: number; cols: number };
	defaultColWidth?: number;
	defaultRowHeight?: number;
	xlsxMaxDigitWidth?: number;
	date1904?: boolean;
	autoFilter?: string;
	/** OOXML metadata retained even when no editor UI exists for it. */
	xlsxMetadata?: Record<string, string>;
}

export interface CellData {
	v: any;
	f?: string;
	s?: CellStyle;
	cache?: { value: string | number | boolean; valid: boolean };
	link?: { target: string; tooltip?: string };
	comments?: { author: string; text: string }[];
	xlsxStyle?: number;
	xlsxStyleSnapshot?: string;
}

export interface CellStyle {
	bold?: boolean;
	italic?: boolean;
	color?: string;
	bgColor?: string;
	align?: 'left' | 'center' | 'right' | 'justify';
	fontFamily?: string;
	fontSize?: number;
	underline?: boolean;
	strike?: boolean;
	valign?: 'top' | 'center' | 'bottom';
	wrap?: boolean;
	rotation?: number;
	borders?: Partial<Record<'left' | 'right' | 'top' | 'bottom', { style: string; color?: string }>>;
	fmt?: string;
}

/** Convert 0-based column index to letter (0 -> A, 25 -> Z, 26 -> AA). */
export function colToLetter(col: number): string {
	let result = '';
	let n = col;
	while (n >= 0) {
		result = String.fromCharCode(65 + (n % 26)) + result;
		n = Math.floor(n / 26) - 1;
	}
	return result;
}

/** Convert column letter to 0-based index (A -> 0, Z -> 25, AA -> 26). */
export function letterToCol(s: string): number {
	let result = 0;
	for (let i = 0; i < s.length; i++) {
		result = result * 26 + (s.charCodeAt(i) - 64);
	}
	return result - 1;
}

/** Convert cell key like "A1" to { row, col } (0-based). */
export function cellKeyToCoord(key: string): { row: number; col: number } {
	const match = key.match(/^([A-Z]+)(\d+)$/);
	if (!match) return { row: 0, col: 0 };
	return {
		col: letterToCol(match[1]),
		row: parseInt(match[2], 10) - 1 // 1-based to 0-based
	};
}

/** Convert 0-based { row, col } to cell key like "A1". */
export function coordToCellKey(row: number, col: number): string {
	return colToLetter(col) + (row + 1);
}

/** Format a cell value for display based on its format string. */
export function formatCellValue(value: any, fmt?: string, date1904 = false): string {
	if (value == null || value === '') return '';
	if (typeof value === 'object') return String(value);

	if (!fmt) return String(value);

	const num = typeof value === 'number' ? value : parseFloat(value);
	if (isNaN(num)) return String(value);

	switch (fmt) {
		case 'number':
			return num.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
		case 'currency':
			return num.toLocaleString('en-US', { style: 'currency', currency: 'EUR' });
		case 'percent':
			return (num * 100).toFixed(1) + '%';
		case 'date': {
			const d = new Date(num);
			return isNaN(d.getTime()) ? String(value) : d.toLocaleDateString();
		}
		default:
			// Excel formats affect display only; never turn the stored number into a string.
			if (typeof value !== 'number') return String(value);
			try {
				return SSF.format(fmt, value, { date1904 });
			} catch {
				return String(value);
			}
	}
}

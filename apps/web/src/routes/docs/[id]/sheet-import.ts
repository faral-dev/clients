import type { CellObject, DefinedName } from 'xlsx';
import type { SheetData, SheetTab, CellData } from './sheet-types.js';
import { colToLetter } from './sheet-types.js';
import { readXlsxPresentation } from './sheet-ooxml.js';

/** Shared by local-file import and encrypted Drive workbook import. */
export async function importSpreadsheet(data: ArrayBuffer): Promise<SheetData> {
	const { read, utils } = await import('xlsx');
	const wb = read(new Uint8Array(data), {
		type: 'array',
		cellStyles: true,
		cellNF: true,
		sheetStubs: true
	});
	if (!wb.SheetNames.length) throw new Error('The workbook contains no worksheets');
	const presentation = await readXlsxPresentation(data);
	const date1904 = !!wb.Workbook?.WBProps?.date1904;
	const sheets: SheetTab[] = wb.SheetNames.map((name, index) => {
		const ws = wb.Sheets[name];
		const extra = presentation?.sheets[name];
		const range = utils.decode_range(ws['!ref'] || 'A1');
		const cells: Record<string, CellData> = {};
		// Include styled blank cells, without expanding sparse worksheets into dense matrices.
		for (const addr of new Set([
			...Object.keys(ws).filter((k) => !k.startsWith('!')),
			...Object.keys(extra?.styles ?? {})
		])) {
			const source = ws[addr] as CellObject | undefined;
			const style = extra?.styles[addr];
			const cell: CellData = { v: source?.v ?? null };
			if (style || source?.z)
				cell.s = { ...style?.style, ...(source?.z ? { fmt: String(source.z) } : {}) };
			if (style) {
				cell.xlsxStyle = style.index;
				cell.xlsxStyleSnapshot = JSON.stringify(cell.s);
			}
			if (source?.f) {
				cell.f = source.f;
				// SheetJS may synthesize a zero for an empty <v/>. Only real caches qualify.
				if (extra?.caches.has(addr) && ['number', 'string', 'boolean'].includes(typeof source.v)) {
					cell.cache = { value: source.v as string | number | boolean, valid: true };
				}
				cell.v = null;
			}
			if (source?.l) cell.link = { target: source.l.Target, tooltip: source.l.Tooltip };
			if (source?.c) cell.comments = source.c.map((c) => ({ author: c.a ?? '', text: c.t ?? '' }));
			cells[addr] = cell;
		}
		const colWidths: Record<string, number> = {},
			rowHeights: Record<string, number> = {};
		const hiddenCols: number[] = [],
			hiddenRows: number[] = [];
		ws['!cols']?.forEach((col, c) => {
			if (col?.wpx != null) colWidths[colToLetter(c)] = col.wpx;
			const mdw = extra?.maxDigitWidth;
			if (mdw && col?.width != null)
				colWidths[colToLetter(c)] = Math.trunc(
					((256 * col.width + Math.trunc(128 / mdw)) / 256) * mdw
				);
			if (col?.hidden) hiddenCols.push(c);
		});
		ws['!rows']?.forEach((row, r) => {
			// OOXML heights are points. SheetJS's hpx depends on its global DPI assumptions.
			if (row?.hpt != null) rowHeights[String(r + 1)] = (row.hpt * 96) / 72;
			else if (row?.hpx != null) rowHeights[String(r + 1)] = row.hpx;
			if (row?.hidden) hiddenRows.push(r);
		});
		return {
			id: crypto.randomUUID(),
			name,
			cells,
			colWidths,
			rowHeights,
			colCount: Math.max(range.e.c + 1, 26),
			rowCount: Math.max(range.e.r + 1, 100),
			hidden: (wb.Workbook?.Sheets?.[index]?.Hidden ?? 0) as 0 | 1 | 2,
			hiddenCols,
			hiddenRows,
			merges: ws['!merges'],
			freeze: extra?.freeze,
			date1904,
			xlsxMaxDigitWidth: extra?.maxDigitWidth,
			defaultRowHeight: extra?.defaultRowHeight,
			defaultColWidth: extra?.defaultColWidth,
			autoFilter: ws['!autofilter']?.ref,
			xlsxMetadata: extra?.metadata
		};
	});
	return {
		type: 'spreadsheet',
		version: 1,
		sheets,
		activeSheetId: (sheets.find((s) => !s.hidden) ?? sheets[0]).id,
		defaultColWidth: 100,
		defaultRowHeight: 24,
		date1904,
		names: wb.Workbook?.Names?.map((n) => ({
			name: n.Name,
			ref: n.Ref,
			sheet: n.Sheet,
			hidden: !!(n as DefinedName & { Hidden?: boolean }).Hidden
		})),
		xlsxStyles: presentation?.stylesXml,
		xlsxTheme: presentation?.themeXml
	};
}

import type HyperFormula from 'hyperformula';
import type { CellData, SheetData } from './sheet-types.js';
import { cellKeyToCoord } from './sheet-types.js';

/** References must resolve even when their worksheet appears later in the workbook. */
export function populateFormulaEngine(hf: HyperFormula, workbook: SheetData): Map<string, number> {
	const ids = new Map<string, number>();
	hf.updateConfig({
		useArrayArithmetic: true,
		...(workbook.date1904 ? { nullDate: { year: 1904, month: 1, day: 1 } } : {})
	});
	for (const sheet of workbook.sheets) {
		hf.addSheet(sheet.name);
		ids.set(sheet.id, hf.getSheetId(sheet.name)!);
	}
	hf.batch(() => {
		// Excel boolean literals are parsed as names by HyperFormula.
		hf.addNamedExpression('TRUE', true);
		hf.addNamedExpression('FALSE', false);
		for (const name of workbook.names ?? []) {
			if (name.name.startsWith('_xlnm.')) continue; // Print/filter names are metadata, not expressions.
			const scope = name.sheet == null ? undefined : ids.get(workbook.sheets[name.sheet]?.id);
			try {
				hf.addNamedExpression(name.name, '=' + name.ref.replace(/^=/, ''), scope);
			} catch {
				/* Unsupported names remain in the model/export; dependent formulas show errors. */
			}
		}
		for (const sheet of workbook.sheets) {
			const rows: (string | number | boolean | null)[][] = [];
			for (const [key, cell] of Object.entries(sheet.cells)) {
				if (cell.v == null && !cell.f) continue;
				const { row, col } = cellKeyToCoord(key);
				while (rows.length <= row) rows.push([]);
				while (rows[row].length <= col) rows[row].push(null);
				rows[row][col] = cell.f ? '=' + cell.f : cell.v;
			}
			hf.setSheetContent(ids.get(sheet.id)!, rows);
		}
	});
	return ids;
}

/** Conservative invalidation also covers indirect/cross-sheet dependencies unsupported by HF. */
export function invalidateFormulaCaches(workbook: SheetData) {
	for (const sheet of workbook.sheets)
		for (const cell of Object.values(sheet.cells)) {
			if (cell.cache) cell.cache.valid = false;
		}
}

export function formulaDisplay(
	cell: CellData | undefined,
	calculated: unknown
): {
	value: unknown;
	status: 'value' | 'calculated' | 'cached' | 'error';
} {
	if (calculated && typeof calculated === 'object' && 'type' in calculated) {
		// Never conceal real arithmetic/reference errors with a stale Excel result.
		if (cell?.f && cell.cache?.valid && ['NAME', 'ERROR'].includes(String(calculated.type))) {
			return { value: cell.cache.value, status: 'cached' };
		}
		return {
			value: 'value' in calculated ? calculated.value : String(calculated),
			status: 'error'
		};
	}
	return { value: calculated, status: cell?.f ? 'calculated' : 'value' };
}

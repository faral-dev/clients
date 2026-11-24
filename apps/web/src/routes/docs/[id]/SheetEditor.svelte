<script lang="ts">
	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import { csvCell } from './sheet-csv.js';
	import { onMount, onDestroy, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import HyperFormula from 'hyperformula';
	import { closeWindow } from '$lib/utils/platform.js';
	import {
		setupNativeSheetMenu,
		destroyNativeMenu,
		updateMenuCheck
	} from '$lib/utils/native-menu.js';
	import { docsStore } from '$lib/stores/docs.svelte.js';
	import { ICON_CHEVRON_LEFT } from '$lib/icons.js';
	import type { SheetData, SheetTab, CellData, CellStyle } from './sheet-types.js';
	import { colToLetter, coordToCellKey, cellKeyToCoord } from './sheet-types.js';
	import Grid from './Grid.svelte';
	import FormulaBar from './FormulaBar.svelte';
	import { populateFormulaEngine, invalidateFormulaCaches } from './sheet-formulas.js';
	import { internalLinkTarget } from './sheet-presentation.js';
	import SheetTabs from './SheetTabs.svelte';
	import SheetMenuBar from './SheetMenuBar.svelte';

	let { onSave, initialTitle }: { onSave: (data: any) => void; initialTitle: string } = $props();

	// --- Sheet data state ---
	let sheetData = $state<SheetData>({
		type: 'spreadsheet',
		version: 1,
		sheets: [],
		activeSheetId: '',
		defaultColWidth: 100,
		defaultRowHeight: 24
	});

	let hf: HyperFormula | null = $state(null);
	let hfSheetIds = $state<Map<string, number>>(new Map());

	// Render tick — increment to force Grid re-render after data changes
	let renderTick = $state(0);

	// Selection state
	let selectedCell = $state({ row: 0, col: 0 });
	let selectionRange = $state<{
		startRow: number;
		startCol: number;
		endRow: number;
		endCol: number;
	} | null>(null);

	// Title editing
	let editingTitle = $state(false);
	// Seeded once from the prop; the user edits it from here on.
	let titleValue = $state(untrack(() => initialTitle));
	let titleInput: HTMLInputElement | undefined = $state();

	// Auto-save
	let autoSaveTimer: ReturnType<typeof setTimeout> | null = null;
	const AUTOSAVE_DELAY = 3000;
	let saveStatusTick = $state(0);

	// Toolbar state
	function toggleFreezeRow() {
		if (!activeSheet) return;
		activeSheet.freeze = { rows: freezeFirstRow ? 0 : 1, cols: activeSheet.freeze?.cols ?? 0 };
		sheetData = { ...sheetData };
		scheduleAutoSave();
	}
	let useNativeMenu = $state(false);
	let showFmtDropdown = $state(false);
	let showBgColorPicker = $state(false);
	let showTextColorPicker = $state(false);

	const COLORS = [
		'',
		'#000000',
		'#434343',
		'#666666',
		'#999999',
		'#b7b7b7',
		'#cccccc',
		'#d9d9d9',
		'#efefef',
		'#f3f3f3',
		'#ffffff',
		'#980000',
		'#ff0000',
		'#ff9900',
		'#ffff00',
		'#00ff00',
		'#00ffff',
		'#4a86e8',
		'#0000ff',
		'#9900ff',
		'#ff00ff',
		'#e6b8af',
		'#f4cccc',
		'#fce5cd',
		'#fff2cc',
		'#d9ead3',
		'#d0e0e3',
		'#c9daf8',
		'#cfe2f3',
		'#d9d2e9',
		'#ead1dc',
		'#dd7e6b',
		'#ea9999',
		'#f9cb9c',
		'#ffe599',
		'#b6d7a8',
		'#a2c4c9',
		'#a4c2f4',
		'#9fc5e8',
		'#b4a7d6',
		'#d5a6bd',
		'#cc4125',
		'#e06666',
		'#f6b26b',
		'#ffd966',
		'#93c47d',
		'#76a5af',
		'#6d9eeb',
		'#6fa8dc',
		'#8e7cc3',
		'#c27ba0',
		'#a61c00',
		'#cc0000',
		'#e69138',
		'#f1c232',
		'#6aa84f',
		'#45818e',
		'#3c78d8',
		'#3d85c6',
		'#674ea7',
		'#a64d79',
		'#85200c',
		'#990000',
		'#b45f06',
		'#bf9000',
		'#38761d',
		'#134f5c',
		'#1155cc',
		'#0b5394',
		'#351c75',
		'#741b47'
	];

	// --- Derived state ---
	const activeSheet = $derived(
		sheetData.sheets.find((s) => s.id === sheetData.activeSheetId && !s.hidden)
	);
	let freezeFirstRow = $derived((activeSheet?.freeze?.rows ?? 0) > 0);
	const activeHfSheetId = $derived(hfSheetIds.get(sheetData.activeSheetId) ?? 0);

	const cellRef = $derived(coordToCellKey(selectedCell.row, selectedCell.col));

	const currentCellData = $derived.by((): CellData | undefined => {
		if (!activeSheet) return undefined;
		return activeSheet.cells[cellRef];
	});

	const formulaBarValue = $derived.by((): string => {
		if (!currentCellData) return '';
		if (currentCellData.f) return '=' + currentCellData.f;
		return currentCellData.v != null ? String(currentCellData.v) : '';
	});

	// Status bar: selection info
	const selectionStats = $derived.by((): string => {
		if (!selectionRange || !activeSheet) return '';
		const r = normalizeRange(selectionRange);
		let sum = 0;
		let count = 0;
		let numCount = 0;

		for (let row = r.startRow; row <= r.endRow; row++) {
			for (let col = r.startCol; col <= r.endCol; col++) {
				count++;
				const key = coordToCellKey(row, col);
				const cell = activeSheet.cells[key];
				if (cell?.v != null) {
					const n = typeof cell.v === 'number' ? cell.v : parseFloat(cell.v);
					if (!isNaN(n)) {
						sum += n;
						numCount++;
					}
				}
			}
		}

		const parts: string[] = [$i18nText('dynamic.02f893ddd2edd720', { p0: String(count) })];
		if (numCount > 0) {
			parts.push(
				$i18nText('dynamic.c1a56832ae981d8c', {
					p0: String(sum.toLocaleString($languageLocale, { maximumFractionDigits: 4 }))
				})
			);
			parts.push(
				$i18nText('dynamic.63b8b6730514a7ae', {
					p0: String((sum / numCount).toLocaleString($languageLocale, { maximumFractionDigits: 4 }))
				})
			);
		}
		return parts.join('   ');
	});

	function normalizeRange(r: {
		startRow: number;
		startCol: number;
		endRow: number;
		endCol: number;
	}) {
		return {
			startRow: Math.min(r.startRow, r.endRow),
			startCol: Math.min(r.startCol, r.endCol),
			endRow: Math.max(r.startRow, r.endRow),
			endCol: Math.max(r.startCol, r.endCol)
		};
	}

	// --- Save status ---
	function formatSaveStatus(): string {
		void saveStatusTick;
		if (docsStore.saving) return $i18nText('web.routes.docs.id.SheetEditor.svelte.450630537a');
		if (docsStore.lastSavedAt) {
			const secs = Math.floor((Date.now() - docsStore.lastSavedAt.getTime()) / 1000);
			if (secs < 5) return $i18nText('web.routes.docs.id.SheetEditor.svelte.458f55c53a');
			if (secs < 60) return $i18nText('dynamic.55d9e172d2e2b87e', { p0: String(secs) });
			return $i18nText('dynamic.0fac9a4047904334', { p0: String(Math.floor(secs / 60)) });
		}
		return '';
	}

	// Update save status display periodically
	let statusInterval: ReturnType<typeof setInterval> | null = null;

	// --- Initialization ---

	onMount(() => {
		// Load sheet data from the open document
		const doc = docsStore.openDoc;
		if (!doc?.content_json) {
			console.warn('[sheets] no content_json, creating default sheet');
			// Create a default sheet if content is missing
			const defaultId = crypto.randomUUID();
			sheetData = {
				type: 'spreadsheet',
				version: 1,
				sheets: [
					{
						id: defaultId,
						name: 'Sheet1',
						cells: {},
						colWidths: {},
						rowHeights: {},
						colCount: 26,
						rowCount: 100
					}
				],
				activeSheetId: defaultId,
				defaultColWidth: 100,
				defaultRowHeight: 24
			};
		} else {
			const content =
				typeof doc.content_json === 'string'
					? JSON.parse(doc.content_json)
					: JSON.parse(JSON.stringify(doc.content_json)); // unwrap proxy

			if (content.type === 'spreadsheet' && content.sheets?.length > 0) {
				sheetData = content as SheetData;
				// Ensure activeSheetId is valid
				if (!sheetData.sheets.find((s) => s.id === sheetData.activeSheetId && !s.hidden)) {
					sheetData.activeSheetId = (
						sheetData.sheets.find((s) => !s.hidden) ?? sheetData.sheets[0]
					).id;
				}
			} else {
				// Content exists but isn't a valid spreadsheet — create default
				const defaultId = crypto.randomUUID();
				sheetData = {
					type: 'spreadsheet',
					version: 1,
					sheets: [
						{
							id: defaultId,
							name: 'Sheet1',
							cells: {},
							colWidths: {},
							rowHeights: {},
							colCount: 26,
							rowCount: 100
						}
					],
					activeSheetId: defaultId,
					defaultColWidth: 100,
					defaultRowHeight: 24
				};
			}
		}

		titleValue = doc?.title ?? $i18nText('web.routes.docs.id.SheetEditor.svelte.1995bdddb1');

		// Initialize HyperFormula
		hf = HyperFormula.buildEmpty({ licenseKey: 'gpl-v3' });
		initHyperFormula();

		statusInterval = setInterval(() => {
			saveStatusTick++;
		}, 5000);

		// Set up native OS menus for Tauri child windows
		setupNativeSheetMenu({
			onSaveVersion: () => {
				triggerSave();
				docsStore.createVersion();
			},
			onToggleVersions: () => docsStore.toggleVersions(),
			onImport: handleXlsxImport,
			onExportXlsx: handleXlsxExport,
			onExportCsv: handleCsvExport,
			onTrash: async () => {
				if (docsStore.openDoc) {
					await docsStore.trashDocument(docsStore.openDoc.id);
					goto('/docs');
				}
			},
			onUndo: handleUndo,
			onRedo: handleRedo,
			onSelectAll: handleSelectAll,
			onClearFormatting: handleClearFormatting,
			onToggleFreezeRow: () => {
				toggleFreezeRow();
				updateMenuCheck('sheet:freeze-first-row', freezeFirstRow);
			},
			onInsertRowAbove: handleInsertRowAbove,
			onInsertRowBelow: handleInsertRowBelow,
			onInsertColLeft: handleInsertColLeft,
			onInsertColRight: handleInsertColRight,
			onDeleteRow: handleDeleteRow,
			onDeleteCol: handleDeleteCol
		}).then((ok) => {
			useNativeMenu = ok;
		});
	});

	onDestroy(() => {
		destroyNativeMenu();
		if (autoSaveTimer) clearTimeout(autoSaveTimer);
		if (statusInterval) clearInterval(statusInterval);
		// Save on destroy
		triggerSave();
		hf?.destroy();
	});

	function initHyperFormula() {
		if (hf) hfSheetIds = populateFormulaEngine(hf, sheetData);
	}

	// --- Auto-save ---

	function scheduleAutoSave() {
		if (autoSaveTimer) clearTimeout(autoSaveTimer);
		autoSaveTimer = setTimeout(() => {
			triggerSave();
		}, AUTOSAVE_DELAY);
	}

	function triggerSave() {
		// Deep clone to avoid proxy issues
		const data = JSON.parse(JSON.stringify(sheetData));
		onSave(data);
	}

	// --- Cell operations ---

	function handleCellSelect(row: number, col: number, extend?: boolean) {
		if (extend) {
			if (!selectionRange) {
				selectionRange = {
					startRow: selectedCell.row,
					startCol: selectedCell.col,
					endRow: row,
					endCol: col
				};
			} else {
				selectionRange = { ...selectionRange, endRow: row, endCol: col };
			}
			// Don't move selectedCell during range selection — it stays at the origin
		} else {
			selectionRange = null;
			selectedCell = { row, col };
		}
	}

	function handleCellEdit(row: number, col: number, value: string) {
		invalidateFormulaCaches(sheetData);
		if (!activeSheet || !hf) return;

		const key = coordToCellKey(row, col);
		const hfId = hfSheetIds.get(sheetData.activeSheetId);
		if (hfId === undefined) return;

		if (value === '') {
			// Clear cell
			activeSheet.cells[key] = {
				...activeSheet.cells[key],
				v: null,
				f: undefined,
				cache: undefined
			};
			hf.setCellContents({ sheet: hfId, row, col }, null);
		} else if (value.startsWith('=')) {
			// Formula
			const formula = value.substring(1);
			const existing = activeSheet.cells[key];
			activeSheet.cells[key] = {
				...existing,
				v: null,
				f: formula,
				s: existing?.s
			};
			hf.setCellContents({ sheet: hfId, row, col }, value);
			// Update the raw value from HyperFormula result
			const result = hf.getCellValue({ sheet: hfId, row, col });
			if (result != null && !(typeof result === 'object' && 'type' in result)) {
				activeSheet.cells[key].v = result;
			}
		} else {
			// Raw value
			const numVal = value === '' ? '' : isNaN(Number(value)) ? value : Number(value);
			const existing = activeSheet.cells[key];
			activeSheet.cells[key] = {
				...existing,
				v: numVal,
				f: undefined,
				s: existing?.s
			};
			hf.setCellContents({ sheet: hfId, row, col }, numVal);
		}

		// Force reactivity
		renderTick++;
		sheetData = { ...sheetData };
		scheduleAutoSave();
	}

	function handleBatchEdit(edits: { row: number; col: number; value: string }[]) {
		invalidateFormulaCaches(sheetData);
		if (!activeSheet || !hf) return;
		const hfId = hfSheetIds.get(sheetData.activeSheetId);
		if (hfId === undefined) return;

		hf.batch(() => {
			for (const { row, col, value } of edits) {
				const key = coordToCellKey(row, col);

				if (value === '') {
					activeSheet!.cells[key] = {
						...activeSheet!.cells[key],
						v: null,
						f: undefined,
						cache: undefined
					};
					hf!.setCellContents({ sheet: hfId, row, col }, null);
				} else if (value.startsWith('=')) {
					const formula = value.substring(1);
					const existing = activeSheet!.cells[key];
					activeSheet!.cells[key] = { ...existing, v: null, f: formula };
					hf!.setCellContents({ sheet: hfId, row, col }, value);
				} else {
					const numVal = isNaN(Number(value)) ? value : Number(value);
					const existing = activeSheet!.cells[key];
					activeSheet!.cells[key] = { ...existing, v: numVal, f: undefined };
					hf!.setCellContents({ sheet: hfId, row, col }, numVal);
				}
			}
		});

		// Read back computed values for formula cells
		for (const { row, col } of edits) {
			const key = coordToCellKey(row, col);
			const cell = activeSheet.cells[key];
			if (cell?.f) {
				const result = hf.getCellValue({ sheet: hfId, row, col });
				if (result != null && !(typeof result === 'object' && 'type' in result)) {
					cell.v = result;
				}
			}
		}

		renderTick++;
		sheetData = { ...sheetData };
		scheduleAutoSave();
	}

	function handleFormulaBarCommit(value: string) {
		handleCellEdit(selectedCell.row, selectedCell.col, value);
	}

	function handleFormulaBarCancel() {
		// No-op, just refocus grid
	}

	// --- Column/row resize ---

	function handleColResize(col: number, width: number) {
		if (!activeSheet) return;
		const letter = colToLetter(col);
		activeSheet.colWidths[letter] = Math.round(width);
		sheetData = { ...sheetData };
		scheduleAutoSave();
	}

	function handleRowResize(row: number, height: number) {
		if (!activeSheet) return;
		activeSheet.rowHeights[String(row + 1)] = Math.round(height);
		sheetData = { ...sheetData };
		scheduleAutoSave();
	}

	// --- Dynamic grid growth ---

	const MAX_COLS = 52; // A–AZ

	function handleGrowRows(count: number) {
		if (!activeSheet || !hf) return;
		const hfId = hfSheetIds.get(activeSheet.id);
		if (hfId === undefined) return;
		activeSheet.rowCount += count;
		hf.addRows(hfId, [activeSheet.rowCount - count, count]);
		sheetData = { ...sheetData };
	}

	function handleGrowCols(count: number) {
		if (!activeSheet || !hf) return;
		if (activeSheet.colCount >= MAX_COLS) return;
		const hfId = hfSheetIds.get(activeSheet.id);
		if (hfId === undefined) return;
		const toAdd = Math.min(count, MAX_COLS - activeSheet.colCount);
		if (toAdd <= 0) return;
		activeSheet.colCount += toAdd;
		hf.addColumns(hfId, [activeSheet.colCount - toAdd, toAdd]);
		sheetData = { ...sheetData };
	}

	// --- Sheet tab operations ---

	function handleFollowLink(target: string) {
		const destination = internalLinkTarget(target, sheetData.sheets);
		if (!destination) return;
		handleSheetSelect(destination.sheetId);
		selectedCell = { row: destination.row, col: destination.col };
	}

	function handleSheetSelect(id: string) {
		sheetData.activeSheetId = id;
		sheetData = { ...sheetData };
		selectedCell = { row: 0, col: 0 };
		selectionRange = null;
	}

	function handleSheetAdd() {
		const newId = crypto.randomUUID();
		const sheetNum = sheetData.sheets.length + 1;
		const newSheet: SheetTab = {
			id: newId,
			name: `Sheet${sheetNum}`,
			cells: {},
			colWidths: {},
			rowHeights: {},
			colCount: 26,
			rowCount: 100
		};
		sheetData.sheets.push(newSheet);
		sheetData.activeSheetId = newId;
		sheetData = { ...sheetData };

		// Add to HyperFormula
		if (hf) {
			hf.addSheet(newSheet.name);
			const hfId = hf.getSheetId(newSheet.name);
			if (hfId !== undefined) {
				const emptyData = Array.from({ length: 100 }, () => Array(26).fill(null));
				hf.setSheetContent(hfId, emptyData);
				hfSheetIds.set(newId, hfId);
				hfSheetIds = new Map(hfSheetIds);
			}
		}

		selectedCell = { row: 0, col: 0 };
		selectionRange = null;
		scheduleAutoSave();
	}

	function handleSheetRename(id: string, name: string) {
		invalidateFormulaCaches(sheetData);
		const sheet = sheetData.sheets.find((s) => s.id === id);
		if (sheet) {
			sheet.name = name;
			sheetData = { ...sheetData };
			scheduleAutoSave();
		}
	}

	function handleSheetDelete(id: string) {
		if (sheetData.sheets.filter((s) => !s.hidden).length <= 1) return;
		invalidateFormulaCaches(sheetData);
		const idx = sheetData.sheets.findIndex((s) => s.id === id);
		if (idx === -1) return;

		// Remove from HyperFormula
		const hfId = hfSheetIds.get(id);
		if (hf && hfId !== undefined) {
			hf.removeSheet(hfId);
			hfSheetIds.delete(id);
			hfSheetIds = new Map(hfSheetIds);
		}

		sheetData.sheets.splice(idx, 1);
		if (sheetData.activeSheetId === id) {
			sheetData.activeSheetId = sheetData.sheets.find((s) => !s.hidden)!.id;
		}
		sheetData = { ...sheetData };
		selectedCell = { row: 0, col: 0 };
		selectionRange = null;
		scheduleAutoSave();
	}

	// --- Title ---

	function startEditTitle() {
		editingTitle = true;
		requestAnimationFrame(() => titleInput?.select());
	}

	async function finishEditTitle() {
		editingTitle = false;
		if (titleValue.trim() && docsStore.openDoc && titleValue !== docsStore.openDoc.title) {
			await docsStore.renameDocument(docsStore.openDoc.id, titleValue.trim());
		}
	}

	function handleTitleKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
		if (e.key === 'Escape') {
			titleValue = docsStore.openDoc?.title ?? '';
			editingTitle = false;
		}
	}

	function handleBack() {
		triggerSave();
		closeWindow('/docs');
	}

	// --- Toolbar actions ---

	function toggleBold() {
		applyCellStyle({ bold: !currentCellData?.s?.bold });
	}

	function toggleItalic() {
		applyCellStyle({ italic: !currentCellData?.s?.italic });
	}

	function setAlignment(align: 'left' | 'center' | 'right') {
		applyCellStyle({ align });
	}

	function setNumberFormat(fmt: string) {
		applyCellStyle({ fmt: fmt || undefined });
		showFmtDropdown = false;
	}

	function setCellBgColor(color: string) {
		applyCellStyle({ bgColor: color || undefined });
		showBgColorPicker = false;
	}

	function setCellTextColor(color: string) {
		applyCellStyle({ color: color || undefined });
		showTextColorPicker = false;
	}

	function applyCellStyle(styleUpdate: Partial<CellStyle>) {
		if (!activeSheet) return;

		const applyToCell = (row: number, col: number) => {
			const key = coordToCellKey(row, col);
			const existing = activeSheet.cells[key] ?? { v: null };
			existing.s = { ...(existing.s ?? {}), ...styleUpdate };
			activeSheet.cells[key] = existing;
		};

		if (selectionRange) {
			const r = normalizeRange(selectionRange);
			for (let row = r.startRow; row <= r.endRow; row++) {
				for (let col = r.startCol; col <= r.endCol; col++) {
					applyToCell(row, col);
				}
			}
		} else {
			applyToCell(selectedCell.row, selectedCell.col);
		}

		sheetData = { ...sheetData };
		scheduleAutoSave();
	}

	// --- XLSX Import/Export ---

	async function handleXlsxImport() {
		const input = document.createElement('input');
		input.type = 'file';
		input.accept = '.xlsx,.xls,.csv';
		input.onchange = async () => {
			const file = input.files?.[0];
			if (!file) return;
			try {
				const { importSpreadsheet } = await import('./sheet-import.js');
				const imported = await importSpreadsheet(await file.arrayBuffer());
				hf?.destroy();
				hf = HyperFormula.buildEmpty({ licenseKey: 'gpl-v3' });
				hfSheetIds.clear();
				sheetData = imported;
				initHyperFormula();

				selectedCell = { row: 0, col: 0 };
				selectionRange = null;
				scheduleAutoSave();
			} catch (err) {
				console.error('Failed to import spreadsheet', err);
			}
		};
		input.click();
	}

	async function handleXlsxExport() {
		try {
			const { exportSpreadsheet } = await import('./sheet-export.js');
			const buffer = await exportSpreadsheet(sheetData);
			const url = URL.createObjectURL(
				new Blob([buffer], {
					type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
				})
			);
			const anchor = document.createElement('a');
			anchor.href = url;
			anchor.download = `${(docsStore.openDoc?.title ?? 'spreadsheet').replace(/[/\\?%*:|"<>]/g, '-')}.xlsx`;
			anchor.click();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
		} catch (err) {
			console.error('Failed to export spreadsheet', err);
		}
	}

	// --- Edit menu actions ---

	function handleUndo() {
		if (hf && hf.isThereSomethingToUndo()) {
			hf.undo();
			syncFromHyperFormula();
		}
	}

	function handleRedo() {
		if (hf && hf.isThereSomethingToRedo()) {
			hf.redo();
			syncFromHyperFormula();
		}
	}

	function handleSelectAll() {
		if (!activeSheet) return;
		selectionRange = {
			startRow: 0,
			startCol: 0,
			endRow: activeSheet.rowCount - 1,
			endCol: activeSheet.colCount - 1
		};
	}

	function handleClearFormatting() {
		if (!activeSheet) return;
		const applyToCell = (row: number, col: number) => {
			const key = coordToCellKey(row, col);
			const cell = activeSheet.cells[key];
			if (cell) delete cell.s;
		};
		if (selectionRange) {
			const r = normalizeRange(selectionRange);
			for (let row = r.startRow; row <= r.endRow; row++) {
				for (let col = r.startCol; col <= r.endCol; col++) {
					applyToCell(row, col);
				}
			}
		} else {
			applyToCell(selectedCell.row, selectedCell.col);
		}
		sheetData = { ...sheetData };
		scheduleAutoSave();
	}

	// --- Insert menu actions ---

	function handleInsertRowAbove() {
		if (!activeSheet) return;
		insertRow(selectedCell.row);
	}

	function handleInsertRowBelow() {
		if (!activeSheet) return;
		insertRow(selectedCell.row + 1);
	}

	function insertRow(atRow: number) {
		invalidateFormulaCaches(sheetData);
		if (!activeSheet) return;
		// Shift all cells down
		const newCells: Record<string, CellData> = {};
		for (const [key, cell] of Object.entries(activeSheet.cells)) {
			const coord = cellKeyToCoord(key);
			if (!coord) {
				newCells[key] = cell;
				continue;
			}
			if (coord.row >= atRow) {
				newCells[coordToCellKey(coord.row + 1, coord.col)] = cell;
			} else {
				newCells[key] = cell;
			}
		}
		activeSheet.cells = newCells;
		activeSheet.rowCount++;
		if (hf) {
			const hfId = hfSheetIds.get(activeSheet.id);
			if (hfId !== undefined) hf.addRows(hfId, [atRow, 1]);
		}
		sheetData = { ...sheetData };
		scheduleAutoSave();
	}

	function handleInsertColLeft() {
		if (!activeSheet) return;
		insertCol(selectedCell.col);
	}

	function handleInsertColRight() {
		if (!activeSheet) return;
		insertCol(selectedCell.col + 1);
	}

	function insertCol(atCol: number) {
		invalidateFormulaCaches(sheetData);
		if (!activeSheet || activeSheet.colCount >= MAX_COLS) return;
		const newCells: Record<string, CellData> = {};
		for (const [key, cell] of Object.entries(activeSheet.cells)) {
			const coord = cellKeyToCoord(key);
			if (!coord) {
				newCells[key] = cell;
				continue;
			}
			if (coord.col >= atCol) {
				newCells[coordToCellKey(coord.row, coord.col + 1)] = cell;
			} else {
				newCells[key] = cell;
			}
		}
		activeSheet.cells = newCells;
		activeSheet.colCount++;
		if (hf) {
			const hfId = hfSheetIds.get(activeSheet.id);
			if (hfId !== undefined) hf.addColumns(hfId, [atCol, 1]);
		}
		sheetData = { ...sheetData };
		scheduleAutoSave();
	}

	function handleDeleteRow() {
		invalidateFormulaCaches(sheetData);
		if (!activeSheet || activeSheet.rowCount <= 1) return;
		const row = selectedCell.row;
		const newCells: Record<string, CellData> = {};
		for (const [key, cell] of Object.entries(activeSheet.cells)) {
			const coord = cellKeyToCoord(key);
			if (!coord) continue;
			if (coord.row === row) continue; // delete
			if (coord.row > row) {
				newCells[coordToCellKey(coord.row - 1, coord.col)] = cell;
			} else {
				newCells[key] = cell;
			}
		}
		activeSheet.cells = newCells;
		activeSheet.rowCount--;
		if (hf) {
			const hfId = hfSheetIds.get(activeSheet.id);
			if (hfId !== undefined) hf.removeRows(hfId, [row, 1]);
		}
		if (selectedCell.row >= activeSheet.rowCount)
			selectedCell = { ...selectedCell, row: activeSheet.rowCount - 1 };
		sheetData = { ...sheetData };
		scheduleAutoSave();
	}

	function handleDeleteCol() {
		invalidateFormulaCaches(sheetData);
		if (!activeSheet || activeSheet.colCount <= 1) return;
		const col = selectedCell.col;
		const newCells: Record<string, CellData> = {};
		for (const [key, cell] of Object.entries(activeSheet.cells)) {
			const coord = cellKeyToCoord(key);
			if (!coord) continue;
			if (coord.col === col) continue; // delete
			if (coord.col > col) {
				newCells[coordToCellKey(coord.row, coord.col - 1)] = cell;
			} else {
				newCells[key] = cell;
			}
		}
		activeSheet.cells = newCells;
		activeSheet.colCount--;
		if (hf) {
			const hfId = hfSheetIds.get(activeSheet.id);
			if (hfId !== undefined) hf.removeColumns(hfId, [col, 1]);
		}
		if (selectedCell.col >= activeSheet.colCount)
			selectedCell = { ...selectedCell, col: activeSheet.colCount - 1 };
		sheetData = { ...sheetData };
		scheduleAutoSave();
	}

	function syncFromHyperFormula() {
		invalidateFormulaCaches(sheetData);
		if (!hf || !activeSheet) return;
		const hfId = hfSheetIds.get(activeSheet.id);
		if (hfId === undefined) return;
		for (let r = 0; r < activeSheet.rowCount; r++) {
			for (let c = 0; c < activeSheet.colCount; c++) {
				const serial = hf.getCellSerialized({ sheet: hfId, row: r, col: c });
				const key = coordToCellKey(r, c);
				if (serial != null && serial !== '') {
					const existing = activeSheet.cells[key] ?? { v: null };
					if (typeof serial === 'string' && serial.startsWith('=')) {
						existing.f = serial.slice(1);
						existing.v = hf.getCellValue({ sheet: hfId, row: r, col: c });
					} else {
						existing.v = serial;
						delete existing.f;
					}
					activeSheet.cells[key] = existing;
				} else if (activeSheet.cells[key]) {
					activeSheet.cells[key] = {
						...activeSheet.cells[key],
						v: null,
						f: undefined,
						cache: undefined
					};
				}
			}
		}
		renderTick++;
		sheetData = { ...sheetData };
		scheduleAutoSave();
	}

	// --- CSV export ---

	function handleCsvExport() {
		if (!activeSheet) return;
		const rows: string[] = [];
		for (let r = 0; r < activeSheet.rowCount; r++) {
			const cols: string[] = [];
			let hasData = false;
			for (let c = 0; c < activeSheet.colCount; c++) {
				const key = coordToCellKey(r, c);
				const cell = activeSheet.cells[key];
				const val = cell?.v != null ? String(cell.v) : '';
				if (val) hasData = true;
				cols.push(csvCell(val));
			}
			if (hasData || r < 20) rows.push(cols.join(','));
		}
		const csv = rows.join('\n');
		const blob = new Blob([csv], { type: 'text/csv' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = `${docsStore.openDoc?.title ?? 'spreadsheet'}.csv`;
		a.click();
		URL.revokeObjectURL(url);
	}

	// --- Keyboard shortcut ---

	function handleKeydown(e: KeyboardEvent) {
		const mod = e.metaKey || e.ctrlKey;
		if (mod && e.key === 's') {
			e.preventDefault();
			triggerSave();
		} else if (mod && e.key === 'b') {
			e.preventDefault();
			toggleBold();
		} else if (mod && e.key === 'i') {
			e.preventDefault();
			toggleItalic();
		} else if (mod && e.key === 'z' && !e.shiftKey) {
			e.preventDefault();
			handleUndo();
		} else if (mod && e.key === 'z' && e.shiftKey) {
			e.preventDefault();
			handleRedo();
		}
	}

	// Close dropdowns on outside click
	function handleGlobalClick(e: MouseEvent) {
		const target = e.target as HTMLElement;
		if (!target.closest('.dropdown-trigger')) {
			showFmtDropdown = false;
			showBgColorPicker = false;
			showTextColorPicker = false;
		}
	}

	const NUMBER_FORMATS = $derived([
		{ id: '', label: $i18nText('web.routes.docs.id.SheetEditor.svelte.8dc10be945') },
		{ id: 'number', label: $i18nText('web.routes.docs.id.SheetEditor.svelte.d5c12f0e66') },
		{ id: 'currency', label: $i18nText('web.routes.docs.id.SheetEditor.svelte.5418e0898d') },
		{ id: 'percent', label: $i18nText('web.routes.docs.id.SheetEditor.svelte.d8fecf34e3') },
		{ id: 'date', label: $i18nText('web.routes.docs.id.SheetEditor.svelte.21b593cf19') }
	]);

	const currentFmt = $derived(currentCellData?.s?.fmt ?? '');
</script>

<svelte:head>
	<title
		>{docsStore.openDoc?.title ?? $i18nText('web.routes.docs.id.SheetEditor.svelte.6038c70443')} — Faral
		Sheets</title
	>
</svelte:head>

<svelte:window onkeydown={handleKeydown} onclick={handleGlobalClick} />

<div class="sheet-editor">
	<!-- Title bar -->
	<div class="title-bar">
		<button
			onclick={handleBack}
			class="back-btn"
			title={$i18nText('web.routes.docs.id.SheetEditor.svelte.fdae0f46f0')}
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_LEFT} />
			</svg>
		</button>

		<svg
			class="h-5 w-5 shrink-0"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="1.6"
			style="color: var(--color-accent);"
		>
			<rect x="3" y="3" width="18" height="18" rx="2" />
			<path d="M3 9h18M3 15h18M9 3v18M15 3v18" />
		</svg>

		{#if editingTitle}
			<input
				bind:this={titleInput}
				bind:value={titleValue}
				onblur={finishEditTitle}
				onkeydown={handleTitleKeydown}
				class="title-input"
			/>
		{:else}
			<button
				onclick={startEditTitle}
				class="title-label"
				title={$i18nText('web.routes.docs.id.SheetEditor.svelte.7004b7eff1')}
			>
				{docsStore.openDoc?.title ?? $i18nText('web.routes.docs.id.SheetEditor.svelte.ef5a9224be')}
			</button>
		{/if}

		<span class="save-status">
			{formatSaveStatus()}
		</span>
	</div>

	<!-- Menu bar — hidden when native OS menus are active -->
	{#if !useNativeMenu}
		<SheetMenuBar
			onSaveVersion={() => {
				triggerSave();
				docsStore.createVersion();
			}}
			onToggleVersions={() => docsStore.toggleVersions()}
			onImport={handleXlsxImport}
			onExport={handleXlsxExport}
			onExportCsv={handleCsvExport}
			onTrash={async () => {
				if (docsStore.openDoc) {
					await docsStore.trashDocument(docsStore.openDoc.id);
					goto('/docs');
				}
			}}
			onUndo={handleUndo}
			onRedo={handleRedo}
			onSelectAll={handleSelectAll}
			onClearFormatting={handleClearFormatting}
			onInsertRowAbove={handleInsertRowAbove}
			onInsertRowBelow={handleInsertRowBelow}
			onInsertColLeft={handleInsertColLeft}
			onInsertColRight={handleInsertColRight}
			onDeleteRow={handleDeleteRow}
			onDeleteCol={handleDeleteCol}
			{freezeFirstRow}
			onToggleFreezeRow={toggleFreezeRow}
		/>
	{/if}

	<!-- Toolbar -->
	<div class="toolbar">
		<!-- Bold -->
		<button
			type="button"
			class="tb-btn"
			class:tb-btn-active={currentCellData?.s?.bold}
			title={$i18nText('web.routes.docs.id.SheetEditor.svelte.e8e3fab90e')}
			onclick={toggleBold}
		>
			<strong>B</strong>
		</button>

		<!-- Italic -->
		<button
			type="button"
			class="tb-btn"
			class:tb-btn-active={currentCellData?.s?.italic}
			title={$i18nText('web.routes.docs.id.SheetEditor.svelte.e76f642ff0')}
			onclick={toggleItalic}
		>
			<em>I</em>
		</button>

		<div class="tb-sep"></div>

		<!-- Number format dropdown -->
		<div class="dropdown-trigger" style="position: relative;">
			<button
				type="button"
				class="tb-btn tb-btn-wide"
				title={$i18nText('web.routes.docs.id.SheetEditor.svelte.235bc35994')}
				onclick={() => (showFmtDropdown = !showFmtDropdown)}
			>
				{NUMBER_FORMATS.find((f) => f.id === currentFmt)?.label ??
					$i18nText('web.routes.docs.id.SheetEditor.svelte.ef9d65880f')}
				<svg
					style="width: 12px; height: 12px; margin-left: 4px;"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d="M19 9l-7 7-7-7" />
				</svg>
			</button>
			{#if showFmtDropdown}
				<div class="tb-dropdown">
					{#each NUMBER_FORMATS as fmt}
						<button
							class="tb-dropdown-item"
							class:tb-dropdown-item-active={currentFmt === fmt.id}
							onclick={() => setNumberFormat(fmt.id)}
						>
							{fmt.label}
						</button>
					{/each}
				</div>
			{/if}
		</div>

		<div class="tb-sep"></div>

		<!-- Alignment -->
		<button
			type="button"
			class="tb-btn"
			class:tb-btn-active={currentCellData?.s?.align === 'left' || !currentCellData?.s?.align}
			title={$i18nText('web.routes.docs.id.SheetEditor.svelte.e891ce29c2')}
			onclick={() => setAlignment('left')}
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" d="M3 6h18M3 12h12M3 18h18" />
			</svg>
		</button>
		<button
			type="button"
			class="tb-btn"
			class:tb-btn-active={currentCellData?.s?.align === 'center'}
			title={$i18nText('web.routes.docs.id.SheetEditor.svelte.6f1f8c945a')}
			onclick={() => setAlignment('center')}
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" d="M3 6h18M6 12h12M3 18h18" />
			</svg>
		</button>
		<button
			type="button"
			class="tb-btn"
			class:tb-btn-active={currentCellData?.s?.align === 'right'}
			title={$i18nText('web.routes.docs.id.SheetEditor.svelte.5e6fc2226d')}
			onclick={() => setAlignment('right')}
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" d="M3 6h18M9 12h12M3 18h18" />
			</svg>
		</button>

		<div class="tb-sep"></div>

		<!-- Cell background color -->
		<div class="dropdown-trigger" style="position: relative;">
			<button
				type="button"
				class="tb-btn"
				title={$i18nText('web.routes.docs.id.SheetEditor.svelte.17032ba895')}
				onclick={() => (showBgColorPicker = !showBgColorPicker)}
			>
				<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
					<path
						d="M4 20h16"
						stroke={currentCellData?.s?.bgColor || 'currentColor'}
						stroke-width="3"
					/>
					<path stroke-linecap="round" stroke-linejoin="round" d="M7 4v8l5 4 5-4V4" />
				</svg>
			</button>
			{#if showBgColorPicker}
				<div class="tb-color-picker">
					{#each COLORS as color}
						<button
							class="color-swatch"
							style="background-color: {color || 'transparent'}; {!color
								? 'background-image: linear-gradient(45deg, #ef4444 50%, transparent 50%);'
								: ''}"
							title={color || $i18nText('context.3f4c3f8451b430ce')}
							onclick={() => setCellBgColor(color)}
						></button>
					{/each}
				</div>
			{/if}
		</div>

		<!-- Text color -->
		<div class="dropdown-trigger" style="position: relative;">
			<button
				type="button"
				class="tb-btn"
				title={$i18nText('web.routes.docs.id.SheetEditor.svelte.29db9e5866')}
				onclick={() => (showTextColorPicker = !showTextColorPicker)}
			>
				<svg class="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
					<path
						d="M4 20h16"
						stroke={currentCellData?.s?.color || 'currentColor'}
						stroke-width="3"
					/>
					<path stroke-linecap="round" stroke-linejoin="round" d="M12 4L8 16m4-12l4 12M9 12h6" />
				</svg>
			</button>
			{#if showTextColorPicker}
				<div class="tb-color-picker">
					{#each COLORS as color}
						<button
							class="color-swatch"
							style="background-color: {color || 'transparent'}; {!color
								? 'background-image: linear-gradient(45deg, #ef4444 50%, transparent 50%);'
								: ''}"
							title={color || $i18nText('context.3f4c3f8451b430ce')}
							onclick={() => setCellTextColor(color)}
						></button>
					{/each}
				</div>
			{/if}
		</div>
	</div>

	<!-- Formula bar -->
	<FormulaBar
		{cellRef}
		value={formulaBarValue}
		onCommit={handleFormulaBarCommit}
		onCancel={handleFormulaBarCancel}
	/>

	<!-- Grid -->
	{#if activeSheet && hf}
		{#key activeSheet.id}
			<Grid
				sheet={activeSheet}
				xlsxStyles={sheetData.xlsxStyles}
				{hf}
				hfSheetId={activeHfSheetId}
				{selectedCell}
				{selectionRange}
				onCellSelect={handleCellSelect}
				onCellEdit={handleCellEdit}
				onBatchEdit={handleBatchEdit}
				onColResize={handleColResize}
				onRowResize={handleRowResize}
				onGrowRows={handleGrowRows}
				onGrowCols={handleGrowCols}
				onFollowLink={handleFollowLink}
				tick={renderTick}
			/>
		{/key}
	{/if}

	<!-- Sheet tabs -->
	<SheetTabs
		sheets={sheetData.sheets.filter((s) => !s.hidden)}
		activeSheetId={sheetData.activeSheetId}
		onSelect={handleSheetSelect}
		onAdd={handleSheetAdd}
		onRename={handleSheetRename}
		onDelete={handleSheetDelete}
	/>

	<!-- Status bar -->
	<div class="status-bar">
		<span class="status-cell-ref">{cellRef}</span>
		{#if selectionStats}
			<span class="status-stats">{selectionStats}</span>
		{/if}
	</div>
</div>

<style>
	.sheet-editor {
		display: flex;
		flex-direction: column;
		height: 100dvh;
		overflow: hidden;
		background-color: var(--color-bg-primary);
		color: var(--color-text-primary);
	}

	/* Title bar */
	.title-bar {
		display: flex;
		align-items: center;
		gap: 8px;
		height: 40px;
		padding: 0 12px;
		border-bottom: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-secondary);
		flex-shrink: 0;
	}

	.back-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 28px;
		height: 28px;
		border: none;
		background: transparent;
		border-radius: 4px;
		cursor: pointer;
		color: var(--color-text-secondary);
	}

	.back-btn:hover {
		background-color: var(--color-bg-hover);
	}

	.title-label {
		min-width: 0;
		cursor: pointer;
		font-size: 15px;
		font-weight: 500;
		color: var(--color-text-primary);
		background: none;
		border: none;
		text-align: left;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}

	.title-label:hover {
		text-decoration: underline;
	}

	.title-input {
		min-width: 0;
		flex: 1;
		padding: 2px 4px;
		font-size: 15px;
		font-weight: 500;
		border: none;
		background: transparent;
		color: var(--color-text-primary);
		outline: none;
		box-shadow: 0 0 0 1px var(--color-accent);
		border-radius: 3px;
	}

	.save-status {
		margin-left: auto;
		font-size: 12px;
		color: var(--color-text-tertiary);
		white-space: nowrap;
	}

	/* Toolbar */
	.toolbar {
		display: flex;
		align-items: center;
		gap: 2px;
		padding: 4px 8px;
		border-bottom: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-secondary);
		flex-shrink: 0;
		flex-wrap: wrap;
	}

	.tb-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 28px;
		height: 26px;
		padding: 0 4px;
		border: none;
		background: transparent;
		border-radius: 4px;
		cursor: pointer;
		font-size: 13px;
		color: var(--color-text-secondary);
	}

	.tb-btn:hover {
		background-color: var(--color-bg-hover);
		color: var(--color-text-primary);
	}

	.tb-btn-active {
		color: var(--color-accent);
		background-color: var(--color-accent-subtle);
	}

	.tb-btn-wide {
		padding: 0 8px;
		font-size: 12px;
		gap: 2px;
	}

	.tb-sep {
		width: 1px;
		height: 18px;
		margin: 0 4px;
		background-color: var(--color-border-secondary);
	}

	/* Dropdowns */
	.tb-dropdown {
		position: absolute;
		top: 100%;
		left: 0;
		z-index: 50;
		min-width: 150px;
		padding: 4px 0;
		border-radius: 6px;
		border: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-elevated);
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
		margin-top: 2px;
	}

	:global([data-theme='dark']) .tb-dropdown {
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
	}

	.tb-dropdown-item {
		display: block;
		width: 100%;
		padding: 5px 12px;
		font-size: 13px;
		color: var(--color-text-primary);
		background: none;
		border: none;
		cursor: pointer;
		text-align: left;
		white-space: nowrap;
	}

	.tb-dropdown-item:hover {
		background-color: var(--color-bg-hover);
	}

	.tb-dropdown-item-active {
		color: var(--color-accent);
		font-weight: 500;
	}

	/* Color picker */
	.tb-color-picker {
		position: absolute;
		top: 100%;
		left: 0;
		z-index: 50;
		display: grid;
		grid-template-columns: repeat(10, 1fr);
		gap: 3px;
		padding: 8px;
		border-radius: 6px;
		border: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-primary);
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.12);
	}

	:global([data-theme='dark']) .tb-color-picker {
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
	}

	.color-swatch {
		width: 22px;
		height: 22px;
		border: 1px solid var(--color-border-secondary);
		border-radius: 3px;
		cursor: pointer;
	}

	.color-swatch:hover {
		outline: 2px solid var(--color-accent);
		outline-offset: 1px;
	}

	/* Status bar */
	.status-bar {
		display: flex;
		align-items: center;
		gap: 16px;
		height: 22px;
		padding: 0 12px;
		border-top: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-secondary);
		font-size: 11px;
		color: var(--color-text-tertiary);
		flex-shrink: 0;
	}

	.status-cell-ref {
		font-weight: 500;
		font-family: ui-monospace, monospace;
	}

	.status-stats {
		margin-left: auto;
		font-family: ui-monospace, monospace;
	}
</style>

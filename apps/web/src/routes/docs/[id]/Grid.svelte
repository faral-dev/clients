<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { reorderedRows } from './sheet-csv.js';
	import type HyperFormula from 'hyperformula';
	import type { SheetTab, CellData } from './sheet-types.js';

	// The colour of a data bar comes from the stored sheet and gets two digits of opacity
	// added, so only a six-digit hex colour is used; anything else gets the default.
	function barColor(color: unknown): string {
		return typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color : '#5B9BD5';
	}
	import {
		parseConditionalFormats,
		conditionalFormatter,
		sheetGridlines
	} from './sheet-conditional-format.js';
	import { numberFormatColor } from './sheet-presentation.js';
	import { cellStyleCss, cellTextCss, nextVisibleCell } from './sheet-presentation.js';
	import { formulaDisplay } from './sheet-formulas.js';
	import { colToLetter, coordToCellKey, formatCellValue } from './sheet-types.js';

	let {
		sheet,
		hf,
		hfSheetId,
		selectedCell,
		selectionRange,
		onCellSelect,
		onCellEdit,
		onBatchEdit,
		onColResize,
		onRowResize,
		onGrowRows,
		onGrowCols,
		onFollowLink,
		tick = 0,
		xlsxStyles
	}: {
		sheet: SheetTab;
		hf: HyperFormula;
		hfSheetId: number;
		selectedCell: { row: number; col: number };
		selectionRange: { startRow: number; startCol: number; endRow: number; endCol: number } | null;
		onCellSelect: (row: number, col: number, extend?: boolean) => void;
		onCellEdit: (row: number, col: number, value: string) => void;
		onBatchEdit: (edits: { row: number; col: number; value: string }[]) => void;
		onColResize: (col: number, width: number) => void;
		onRowResize: (row: number, height: number) => void;
		onGrowRows?: (count: number) => void;
		onGrowCols?: (count: number) => void;
		onFollowLink?: (target: string) => void;
		tick?: number;
		xlsxStyles?: string;
	} = $props();

	const DEFAULT_COL_WIDTH = 100;
	const DEFAULT_ROW_HEIGHT = 24;
	const ROW_HEADER_WIDTH = 46;
	const HEADER_HEIGHT = 24;

	let scrollX = $state(0),
		scrollY = $state(0);
	let containerEl: HTMLDivElement | undefined = $state();
	let editingCell = $state<{ row: number; col: number } | null>(null);
	let editValue = $state('');
	let editInputEl: HTMLInputElement | undefined = $state();

	// Column resize state
	let resizingCol = $state<number | null>(null);
	let resizeStartX = $state(0);
	let resizeStartWidth = $state(0);

	// Row resize state
	let resizingRow = $state<number | null>(null);
	let resizeStartY = $state(0);
	let resizeStartHeight = $state(0);

	// Context menu for column sorting
	let contextMenu = $state<{ col: number; x: number; y: number } | null>(null);

	// --- Dynamic growth on scroll ---
	function handleScroll() {
		if (!containerEl) return;
		const { scrollTop, scrollHeight, clientHeight, scrollLeft, scrollWidth, clientWidth } =
			containerEl;
		scrollX = scrollLeft;
		scrollY = scrollTop;
		// Grow rows when within 200px of the bottom
		if (scrollHeight - scrollTop - clientHeight < 200 && onGrowRows) {
			onGrowRows(50);
		}
		// Grow cols when within 200px of the right edge
		if (scrollWidth - scrollLeft - clientWidth < 200 && onGrowCols) {
			onGrowCols(4);
		}
	}

	function getColWidth(col: number): number {
		const letter = colToLetter(col);
		return sheet.hiddenCols?.includes(col)
			? 0
			: (sheet.colWidths[letter] ?? sheet.defaultColWidth ?? DEFAULT_COL_WIDTH);
	}

	function getRowHeight(row: number): number {
		return sheet.hiddenRows?.includes(row)
			? 0
			: (sheet.rowHeights[String(row + 1)] ?? sheet.defaultRowHeight ?? DEFAULT_ROW_HEIGHT);
	}

	function getCellData(row: number, col: number): CellData | undefined {
		const key = coordToCellKey(row, col);
		return sheet.cells[key];
	}

	function getDisplayValue(row: number, col: number): string {
		void tick; // reactive dependency — forces re-render when data changes
		try {
			const val = hf.getCellValue({ sheet: hfSheetId, row, col });
			const cellData = getCellData(row, col);
			return formatCellValue(formulaDisplay(cellData, val).value, cellData?.s?.fmt, sheet.date1904);
		} catch {
			return '';
		}
	}

	const conditionalRules = $derived(
		parseConditionalFormats(sheet.xlsxMetadata?.conditionalFormatting, xlsxStyles)
	);
	const appearance = $derived.by(() => {
		void tick;
		return conditionalFormatter(sheet, conditionalRules, (row, col) => calculation(row, col).value);
	});
	const gridlines = $derived(sheetGridlines(sheet.xlsxMetadata?.sheetViews));

	function isSelected(row: number, col: number): boolean {
		return selectedCell.row === row && selectedCell.col === col;
	}

	function isInRange(row: number, col: number): boolean {
		if (!selectionRange) return false;
		const { startRow, startCol, endRow, endCol } = normalizeRange(selectionRange);
		return row >= startRow && row <= endRow && col >= startCol && col <= endCol;
	}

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

	// --- Cell interaction ---

	let dragOrigin = $state<{ row: number; col: number } | null>(null);
	let lastDragCell = $state<{ row: number; col: number } | null>(null);

	function cellFromPoint(clientX: number, clientY: number): { row: number; col: number } | null {
		if (!containerEl) return null;
		const rect = containerEl.getBoundingClientRect();
		const localX = clientX - rect.left - ROW_HEADER_WIDTH;
		const x =
			localX +
			(localX < getColLeft(sheet.freeze?.cols ?? 0) - ROW_HEADER_WIDTH
				? 0
				: containerEl.scrollLeft);
		const localY = clientY - rect.top - HEADER_HEIGHT;
		const y =
			localY +
			(localY < getRowTop(sheet.freeze?.rows ?? 0) - HEADER_HEIGHT ? 0 : containerEl.scrollTop);
		if (x < 0 || y < 0) return null;

		// Find column
		let col = 0;
		let accX = 0;
		for (let c = 0; c < sheet.colCount; c++) {
			const w = getColWidth(c);
			if (accX + w > x) {
				col = c;
				break;
			}
			accX += w;
			col = c;
		}

		// Find row
		let row = 0;
		let accY = 0;
		for (let r = 0; r < sheet.rowCount; r++) {
			const h = getRowHeight(r);
			if (accY + h > y) {
				row = r;
				break;
			}
			accY += h;
			row = r;
		}

		const merged = mergeAt(row, col);
		return merged
			? { row: merged.s.r, col: merged.s.c }
			: { row: Math.min(row, sheet.rowCount - 1), col: Math.min(col, sheet.colCount - 1) };
	}

	function handleCellMouseDown(e: MouseEvent, row: number, col: number) {
		if (e.button !== 0) return;
		if (editingCell && (editingCell.row !== row || editingCell.col !== col)) {
			commitEdit();
		}
		if (e.shiftKey) {
			onCellSelect(row, col, true);
			return;
		}
		onCellSelect(row, col, false);
		dragOrigin = { row, col };
		lastDragCell = { row, col };

		function onMouseMove(ev: MouseEvent) {
			if (!dragOrigin) return;
			const cell = cellFromPoint(ev.clientX, ev.clientY);
			if (!cell) return;
			if (lastDragCell && cell.row === lastDragCell.row && cell.col === lastDragCell.col) return;
			lastDragCell = cell;
			onCellSelect(cell.row, cell.col, true);
		}

		function onMouseUp() {
			dragOrigin = null;
			lastDragCell = null;
			window.removeEventListener('mousemove', onMouseMove);
			window.removeEventListener('mouseup', onMouseUp);
		}

		window.addEventListener('mousemove', onMouseMove);
		window.addEventListener('mouseup', onMouseUp);
	}

	function handleCellDblClick(row: number, col: number) {
		startEditing(row, col);
	}

	function startEditing(row: number, col: number) {
		const cellData = getCellData(row, col);
		editingCell = { row, col };
		if (cellData?.f) {
			editValue = '=' + cellData.f;
		} else {
			editValue = cellData?.v != null ? String(cellData.v) : '';
		}
		requestAnimationFrame(() => editInputEl?.focus());
	}

	function commitEdit() {
		if (!editingCell) return;
		onCellEdit(editingCell.row, editingCell.col, editValue);
		editingCell = null;
		editValue = '';
	}

	function cancelEdit() {
		editingCell = null;
		editValue = '';
	}

	function handleEditKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			e.preventDefault();
			const row = editingCell?.row ?? 0;
			commitEdit();
			// Move down — grow if at boundary
			const nextRow = row + 1;
			if (nextRow >= sheet.rowCount && onGrowRows) onGrowRows(50);
			const next = nextVisibleCell(sheet, row, selectedCell.col, 1, 0);
			onCellSelect(next.row, next.col);
		} else if (e.key === 'Tab') {
			e.preventDefault();
			const col = editingCell?.col ?? 0;
			commitEdit();
			// Move right — grow if at boundary
			const nextCol = col + 1;
			if (nextCol >= sheet.colCount && onGrowCols) onGrowCols(4);
			const next = nextVisibleCell(sheet, selectedCell.row, col, 0, 1);
			onCellSelect(next.row, next.col);
		} else if (e.key === 'Escape') {
			e.preventDefault();
			cancelEdit();
		}
	}

	// --- Keyboard navigation ---

	function handleKeydown(e: KeyboardEvent) {
		// Don't intercept if editing
		if (editingCell) return;

		// Don't intercept modifier-only combos except for copy/paste
		const isModifier = e.metaKey || e.ctrlKey;

		if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.key)) {
			e.preventDefault();
			const dr = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
			const dc =
				e.key === 'ArrowLeft' || (e.key === 'Tab' && e.shiftKey)
					? -1
					: e.key === 'ArrowRight' || e.key === 'Tab'
						? 1
						: 0;
			if (dr > 0 && selectedCell.row + 1 >= sheet.rowCount) onGrowRows?.(50);
			if (dc > 0 && selectedCell.col + 1 >= sheet.colCount) onGrowCols?.(4);
			const next = nextVisibleCell(sheet, selectedCell.row, selectedCell.col, dr, dc);
			onCellSelect(next.row, next.col, e.key !== 'Tab' && e.shiftKey);
		} else if (e.key === 'Enter') {
			e.preventDefault();
			if (e.shiftKey) {
				const next = nextVisibleCell(sheet, selectedCell.row, selectedCell.col, -1, 0);
				onCellSelect(next.row, next.col);
			} else {
				startEditing(selectedCell.row, selectedCell.col);
			}
		} else if (e.key === 'Delete' || e.key === 'Backspace') {
			e.preventDefault();
			if (selectionRange) {
				const r = normalizeRange(selectionRange);
				const edits: { row: number; col: number; value: string }[] = [];
				for (let row = r.startRow; row <= r.endRow; row++) {
					for (let col = r.startCol; col <= r.endCol; col++) {
						edits.push({ row, col, value: '' });
					}
				}
				if (edits.length > 0) onBatchEdit(edits);
			} else {
				onCellEdit(selectedCell.row, selectedCell.col, '');
			}
		} else if (e.key === 'F2') {
			e.preventDefault();
			startEditing(selectedCell.row, selectedCell.col);
		} else if (!isModifier && e.key.length === 1 && !e.altKey) {
			// Start typing in cell
			editingCell = { row: selectedCell.row, col: selectedCell.col };
			editValue = e.key;
			requestAnimationFrame(() => editInputEl?.focus());
		}
	}

	// --- Copy / Paste ---

	function handleCopy(e: ClipboardEvent) {
		if (editingCell) return;
		e.preventDefault();
		const range = selectionRange
			? normalizeRange(selectionRange)
			: {
					startRow: selectedCell.row,
					startCol: selectedCell.col,
					endRow: selectedCell.row,
					endCol: selectedCell.col
				};

		const rows: string[] = [];
		for (let r = range.startRow; r <= range.endRow; r++) {
			const cols: string[] = [];
			for (let c = range.startCol; c <= range.endCol; c++) {
				cols.push(getDisplayValue(r, c));
			}
			rows.push(cols.join('\t'));
		}
		e.clipboardData?.setData('text/plain', rows.join('\n'));
	}

	function handlePaste(e: ClipboardEvent) {
		if (editingCell) return;
		e.preventDefault();
		const text = e.clipboardData?.getData('text/plain');
		if (!text) return;

		const rows = text.split('\n').map((r) => r.split('\t'));
		const startRow = selectedCell.row;
		const startCol = selectedCell.col;
		const edits: { row: number; col: number; value: string }[] = [];

		for (let r = 0; r < rows.length; r++) {
			for (let c = 0; c < rows[r].length; c++) {
				const targetRow = startRow + r;
				const targetCol = startCol + c;
				if (targetRow < sheet.rowCount && targetCol < sheet.colCount) {
					edits.push({ row: targetRow, col: targetCol, value: rows[r][c] });
				}
			}
		}

		if (edits.length > 0) onBatchEdit(edits);
	}

	// --- Column resize ---

	function handleColResizeStart(e: MouseEvent, col: number) {
		e.preventDefault();
		e.stopPropagation();
		resizingCol = col;
		resizeStartX = e.clientX;
		resizeStartWidth = getColWidth(col);

		function onMouseMove(ev: MouseEvent) {
			if (resizingCol == null) return;
			const delta = ev.clientX - resizeStartX;
			const newWidth = Math.max(30, resizeStartWidth + delta);
			onColResize(resizingCol, newWidth);
		}

		function onMouseUp() {
			resizingCol = null;
			window.removeEventListener('mousemove', onMouseMove);
			window.removeEventListener('mouseup', onMouseUp);
		}

		window.addEventListener('mousemove', onMouseMove);
		window.addEventListener('mouseup', onMouseUp);
	}

	function handleColResizeDblClick(e: MouseEvent, col: number) {
		e.preventDefault();
		e.stopPropagation();
		// Auto-fit: find widest content in column
		let maxWidth = 50;
		for (let r = 0; r < Math.min(sheet.rowCount, 200); r++) {
			const val = getDisplayValue(r, col);
			const charWidth = val.length * 8 + 16;
			if (charWidth > maxWidth) maxWidth = charWidth;
		}
		onColResize(col, Math.min(maxWidth, 400));
	}

	// --- Row resize ---

	function handleRowResizeStart(e: MouseEvent, row: number) {
		e.preventDefault();
		e.stopPropagation();
		resizingRow = row;
		resizeStartY = e.clientY;
		resizeStartHeight = getRowHeight(row);

		function onMouseMove(ev: MouseEvent) {
			if (resizingRow == null) return;
			const delta = ev.clientY - resizeStartY;
			const newHeight = Math.max(18, resizeStartHeight + delta);
			onRowResize(resizingRow, newHeight);
		}

		function onMouseUp() {
			resizingRow = null;
			window.removeEventListener('mousemove', onMouseMove);
			window.removeEventListener('mouseup', onMouseUp);
		}

		window.addEventListener('mousemove', onMouseMove);
		window.addEventListener('mouseup', onMouseUp);
	}

	// --- Column header context menu (sort) ---

	function handleColHeaderContextMenu(e: MouseEvent, col: number) {
		e.preventDefault();
		contextMenu = { col, x: e.clientX, y: e.clientY };
	}

	function closeContextMenu() {
		contextMenu = null;
	}

	function sortColumn(col: number, ascending: boolean) {
		contextMenu = null;
		// Collect all rows with data in this column
		const rowData: { row: number; value: any }[] = [];
		for (let r = 0; r < sheet.rowCount; r++) {
			const val = getDisplayValue(r, col);
			rowData.push({ row: r, value: val });
		}

		// Find the range of rows that have data
		let firstDataRow = -1;
		let lastDataRow = -1;
		for (let i = 0; i < rowData.length; i++) {
			if (rowData[i].value !== '') {
				if (firstDataRow === -1) firstDataRow = i;
				lastDataRow = i;
			}
		}
		if (firstDataRow === -1) return;

		// Sort rows
		const sortableRows = rowData.slice(firstDataRow, lastDataRow + 1);
		sortableRows.sort((a, b) => {
			const va = a.value;
			const vb = b.value;
			const na = parseFloat(va);
			const nb = parseFloat(vb);
			if (!isNaN(na) && !isNaN(nb)) {
				return ascending ? na - nb : nb - na;
			}
			const cmp = String(va).localeCompare(String(vb));
			return ascending ? cmp : -cmp;
		});

		// Rewrite all cells in the affected rows (all columns)
		// Every value is read before any is written (reorderedRows).
		const order = sortableRows.map((r) => r.row);
		for (const w of reorderedRows(order, firstDataRow, sheet.colCount, getDisplayValue)) {
			onCellEdit(w.row, w.col, w.value);
		}
	}

	// Compute visible columns for rendering
	const visibleCols = $derived(
		Array.from({ length: sheet.colCount }, (_, i) => i).filter((i) => getColWidth(i) > 0)
	);
	const visibleRows = $derived(
		Array.from({ length: sheet.rowCount }, (_, i) => i).filter((i) => getRowHeight(i) > 0)
	);

	function mergeAt(row: number, col: number) {
		return sheet.merges?.find((m) => row >= m.s.r && row <= m.e.r && col >= m.s.c && col <= m.e.c);
	}
	function cellSize(row: number, col: number) {
		const merge = mergeAt(row, col);
		let width = 0,
			height = 0;
		for (let c = col; c <= (merge?.e.c ?? col); c++) width += getColWidth(c);
		for (let r = row; r <= (merge?.e.r ?? row); r++) height += getRowHeight(r);
		return { width, height };
	}
	function calculation(row: number, col: number) {
		void tick;
		return formulaDisplay(getCellData(row, col), hf.getCellValue({ sheet: hfSheetId, row, col }));
	}
	function cellTitle(cell: CellData | undefined, status: string) {
		return [
			cell?.comments?.map((c) => `${c.author}: ${c.text}`).join('\n'),
			cell?.link?.target,
			status === 'cached' ? $i18nText('web.routes.docs.id.Grid.svelte.4e03765333') : ''
		]
			.filter(Boolean)
			.join('\n');
	}

	// Calculate cumulative positions for cells
	function getColLeft(col: number): number {
		let left = ROW_HEADER_WIDTH;
		for (let c = 0; c < col; c++) {
			left += getColWidth(c);
		}
		return left;
	}

	function getRowTop(row: number): number {
		let top = DEFAULT_ROW_HEIGHT; // header row
		for (let r = 0; r < row; r++) {
			top += getRowHeight(r);
		}
		return top;
	}

	// Total grid dimensions
	const totalWidth = $derived(() => {
		let w = ROW_HEADER_WIDTH;
		for (let c = 0; c < sheet.colCount; c++) w += getColWidth(c);
		return w;
	});

	const totalHeight = $derived(() => {
		let h = DEFAULT_ROW_HEIGHT;
		for (let r = 0; r < sheet.rowCount; r++) h += getRowHeight(r);
		return h;
	});
</script>

<svelte:window onclick={closeContextMenu} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
	bind:this={containerEl}
	class="grid-container"
	class:grid-no-lines={!gridlines}
	onkeydown={handleKeydown}
	oncopy={handleCopy}
	onpaste={handlePaste}
	onscroll={handleScroll}
	tabindex="0"
	role="grid"
>
	<div class="grid-scroll" style="width: {totalWidth()}px; height: {totalHeight()}px;">
		<!-- Corner cell -->
		<div
			class="corner-cell"
			style="width: {ROW_HEADER_WIDTH}px; height: {DEFAULT_ROW_HEIGHT}px;"
		></div>

		<!-- Column headers -->
		{#each visibleCols as col (col)}
			{@const width = getColWidth(col)}
			{@const left = getColLeft(col)}
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				class="col-header"
				style="left: {left +
					(col < (sheet.freeze?.cols ?? 0)
						? scrollX
						: 0)}px; top: {scrollY}px; z-index: 6; width: {width}px; height: {DEFAULT_ROW_HEIGHT}px;"
				oncontextmenu={(e) => handleColHeaderContextMenu(e, col)}
			>
				{colToLetter(col)}
				<!-- Resize handle -->
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<div
					class="col-resize-handle"
					onmousedown={(e) => handleColResizeStart(e, col)}
					ondblclick={(e) => handleColResizeDblClick(e, col)}
				></div>
			</div>
		{/each}

		<!-- Row headers and cells -->
		{#each visibleRows as row (row)}
			{@const rowHeight = getRowHeight(row)}
			{@const rowTop = getRowTop(row)}

			<!-- Row header -->
			<div
				class="row-header"
				style="top: {rowTop +
					(row < (sheet.freeze?.rows ?? 0)
						? scrollY
						: 0)}px; left: {scrollX}px; z-index: 6; width: {ROW_HEADER_WIDTH}px; height: {rowHeight}px;"
			>
				{row + 1}
				<!-- Row resize handle -->
				<!-- svelte-ignore a11y_no_static_element_interactions -->
				<div class="row-resize-handle" onmousedown={(e) => handleRowResizeStart(e, row)}></div>
			</div>

			<!-- Cells -->
			{#each visibleCols as col (col)}
				{@const left = getColLeft(col)}
				{@const cellData = getCellData(row, col)}
				{@const selected = isSelected(row, col)}
				{@const inRange = isInRange(row, col)}
				{@const isEditing = editingCell?.row === row && editingCell?.col === col}

				{@const merge = mergeAt(row, col)}
				{@const size = cellSize(row, col)}
				{@const result = calculation(row, col)}
				{@const conditional = appearance(row, col, result.value)}
				{@const effectiveStyle = {
					...cellData?.s,
					color: numberFormatColor(result.value, cellData?.s?.fmt) ?? cellData?.s?.color,
					...conditional.style
				}}
				{@const frozenRow = row < (sheet.freeze?.rows ?? 0)}
				{@const frozenCol = col < (sheet.freeze?.cols ?? 0)}
				{#if !merge || (merge.s.r === row && merge.s.c === col)}
					<!-- svelte-ignore a11y_no_static_element_interactions -->
					<div
						class="cell"
						class:cell-selected={selected && !isEditing && !selectionRange}
						class:cell-in-range={inRange}
						data-row={row}
						data-col={col}
						title={cellTitle(cellData, result.status)}
						data-calculation={result.status}
						style="left: {left + (frozenCol ? scrollX : 0)}px;
						top: {rowTop + (frozenRow ? scrollY : 0)}px;
						width: {size.width}px; height: {size.height}px;
						{frozenRow || frozenCol
							? `z-index:${frozenRow && frozenCol ? 5 : 4};background-color:var(--color-bg-primary, white);`
							: ''}
						{cellStyleCss(effectiveStyle, typeof result.value === 'number')}"
						onmousedown={(e) => handleCellMouseDown(e, row, col)}
						ondblclick={() => handleCellDblClick(row, col)}
					>
						{#if conditional.bar && !isEditing}
							<span
								aria-hidden="true"
								class="cell-data-bar"
								style="left:{Number(conditional.bar.left) || 0}%;width:{Number(
									conditional.bar.width
								) || 0}%;background:linear-gradient(to right,{barColor(
									conditional.bar.color
								)}99,{barColor(conditional.bar.color)}22);"
							></span>
						{/if}
						{#if isEditing}
							<input
								bind:this={editInputEl}
								bind:value={editValue}
								onkeydown={handleEditKeydown}
								onblur={commitEdit}
								class="cell-edit-input"
								spellcheck="false"
								autocomplete="off"
							/>
						{:else}
							{#key tick}
								{#if cellData?.link && /^(https?:|mailto:|#)/i.test(cellData.link.target)}
									<a
										class="cell-text"
										style={cellTextCss(cellData?.s)}
										href={cellData.link.target}
										target={cellData.link.target.startsWith('#') ? undefined : '_blank'}
										rel="noopener noreferrer"
										onclick={(e) => {
											if (cellData.link!.target.startsWith('#')) {
												e.preventDefault();
												onFollowLink?.(cellData.link!.target);
											}
										}}>{conditional.hideValue ? '' : getDisplayValue(row, col)}</a
									>
								{:else}
									<span class="cell-text" style={cellTextCss(cellData?.s)}
										>{conditional.hideValue ? '' : getDisplayValue(row, col)}</span
									>
								{/if}
							{/key}
						{/if}
					</div>
				{/if}
			{/each}
		{/each}

		<!-- Selection range border overlay -->
		{#if selectionRange}
			{@const nr = normalizeRange(selectionRange)}
			{@const rangeLeft = getColLeft(nr.startCol)}
			{@const rangeTop = getRowTop(nr.startRow)}
			{@const rangeRight = getColLeft(nr.endCol) + getColWidth(nr.endCol)}
			{@const rangeBottom = getRowTop(nr.endRow) + getRowHeight(nr.endRow)}
			<div
				class="range-border"
				style="
					left: {rangeLeft}px;
					top: {rangeTop}px;
					width: {rangeRight - rangeLeft}px;
					height: {rangeBottom - rangeTop}px;
				"
			></div>
		{/if}
	</div>
</div>

<!-- Column sort context menu -->
{#if contextMenu}
	<div class="sort-menu" style="left: {contextMenu.x}px; top: {contextMenu.y}px;">
		<button class="sort-item" onclick={() => sortColumn(contextMenu!.col, true)}>
			{$i18nText('web.routes.docs.id.Grid.svelte.2e58fe9906')}
		</button>
		<button class="sort-item" onclick={() => sortColumn(contextMenu!.col, false)}>
			{$i18nText('web.routes.docs.id.Grid.svelte.1a47554e26')}
		</button>
	</div>
{/if}

<style>
	.grid-container {
		flex: 1;
		overflow: auto;
		position: relative;
		outline: none;
		background-color: var(--color-bg-primary);
		user-select: none;
	}

	.grid-scroll {
		position: relative;
		min-width: 100%;
		min-height: 100%;
	}

	/* Corner cell */
	.corner-cell {
		position: sticky;
		top: 0;
		left: 0;
		z-index: 7;
		background-color: var(--color-bg-tertiary, #f8f9fa);
		border-right: 1px solid var(--color-border-secondary, #e2e8f0);
		border-bottom: 1px solid var(--color-border-secondary, #e2e8f0);
	}

	:global([data-theme='dark']) .corner-cell {
		background-color: var(--color-bg-tertiary, #1a1d2e);
	}

	/* Column headers */
	.col-header {
		position: sticky;
		top: 0;
		z-index: 2;
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 12px;
		font-weight: 500;
		color: var(--color-text-secondary);
		background-color: var(--color-bg-tertiary, #f8f9fa);
		border-right: 1px solid var(--color-border-secondary, #e2e8f0);
		border-bottom: 1px solid var(--color-border-secondary, #e2e8f0);
		user-select: none;
		position: absolute;
		top: 0;
		/* Override: make sticky */
	}

	/* Use a wrapper approach: col headers need to be absolutely positioned within a sticky row */
	.col-header {
		position: absolute;
		top: 0;
	}

	:global([data-theme='dark']) .col-header {
		background-color: var(--color-bg-tertiary, #1a1d2e);
	}

	.col-resize-handle {
		position: absolute;
		right: -2px;
		top: 0;
		width: 5px;
		height: 100%;
		cursor: col-resize;
		z-index: 1;
	}

	.col-resize-handle:hover {
		background-color: var(--color-accent);
		opacity: 0.4;
	}

	/* Row headers */
	.row-header {
		position: absolute;
		left: 0;
		z-index: 1;
		display: flex;
		align-items: center;
		justify-content: center;
		font-size: 12px;
		color: var(--color-text-secondary);
		background-color: var(--color-bg-tertiary, #f8f9fa);
		border-right: 1px solid var(--color-border-secondary, #e2e8f0);
		border-bottom: 1px solid var(--color-border-secondary, #e2e8f0);
		user-select: none;
	}

	:global([data-theme='dark']) .row-header {
		background-color: var(--color-bg-tertiary, #1a1d2e);
	}

	.row-resize-handle {
		position: absolute;
		left: 0;
		bottom: -2px;
		width: 100%;
		height: 5px;
		cursor: row-resize;
		z-index: 1;
	}

	.row-resize-handle:hover {
		background-color: var(--color-accent);
		opacity: 0.4;
	}

	/* Cells */
	.cell {
		box-sizing: border-box;
		position: absolute;
		display: flex;
		align-items: center;
		padding: 0 4px;
		font-size: 13px;
		color: var(--color-text-primary);
		border-right: 1px solid var(--color-border-secondary, #e2e8f0);
		border-bottom: 1px solid var(--color-border-secondary, #e2e8f0);
		overflow: hidden;
		cursor: cell;
		box-sizing: border-box;
	}

	.cell-selected {
		outline: 2px solid var(--color-accent);
		outline-offset: -1px;
		z-index: 1;
	}

	.cell-in-range {
		background-color: color-mix(in srgb, var(--color-accent) 10%, transparent) !important;
	}

	.range-border {
		position: absolute;
		pointer-events: none;
		border: 2px solid var(--color-accent);
		z-index: 2;
	}

	.grid-no-lines .cell {
		border-right-color: transparent;
		border-bottom-color: transparent;
	}
	.cell-data-bar {
		position: absolute;
		top: 2px;
		bottom: 2px;
		pointer-events: none;
	}
	.cell-text {
		position: relative;
		color: inherit;
		text-decoration: inherit;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		width: 100%;
	}

	.cell-edit-input {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		padding: 0 4px;
		border: 2px solid var(--color-accent);
		outline: none;
		font-size: 13px;
		font-family: inherit;
		color: var(--color-text-primary);
		background-color: var(--color-bg-primary);
		box-sizing: border-box;
		z-index: 2;
	}

	/* Sort context menu */
	.sort-menu {
		position: fixed;
		z-index: 100;
		min-width: 140px;
		padding: 4px 0;
		border-radius: 6px;
		border: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-primary);
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
	}

	:global([data-theme='dark']) .sort-menu {
		box-shadow: 0 4px 12px rgba(0, 0, 0, 0.4);
	}

	.sort-item {
		display: block;
		width: 100%;
		padding: 6px 12px;
		font-size: 13px;
		color: var(--color-text-primary);
		background: none;
		border: none;
		cursor: pointer;
		text-align: left;
	}

	.sort-item:hover {
		background-color: var(--color-bg-hover);
	}
</style>

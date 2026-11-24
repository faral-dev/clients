/**
 * Native menu bridge for Tauri editor windows.
 * Connects Rust-side native OS menus to JS editor callbacks.
 */
import { isTauri } from './platform.js';

type UnlistenFn = () => void;
let unlisten: UnlistenFn | null = null;

export interface DocMenuCallbacks {
	onNewDocument: () => void;
	onSaveVersion: () => void;
	onToggleVersions: () => void;
	onDownload: (format: string) => void;
	onPrint: () => void;
	onTrash: () => void;
	onUndo: () => void;
	onRedo: () => void;
	onSelectAll: () => void;
	onClearFormatting: () => void;
	onToggleOutline: () => void;
	onZoomIn: () => void;
	onZoomOut: () => void;
	onZoomReset: () => void;
	onSetPageSize: (id: string) => void;
	onSetMarginPreset: (id: string) => void;
	onSetLineSpacing: (value: string) => void;
	onPageBreak: () => void;
	onHorizontalRule: () => void;
}

export interface SheetMenuCallbacks {
	onSaveVersion: () => void;
	onToggleVersions: () => void;
	onImport: () => void;
	onExportXlsx: () => void;
	onExportCsv: () => void;
	onTrash: () => void;
	onUndo: () => void;
	onRedo: () => void;
	onSelectAll: () => void;
	onClearFormatting: () => void;
	onToggleFreezeRow: () => void;
	onInsertRowAbove: () => void;
	onInsertRowBelow: () => void;
	onInsertColLeft: () => void;
	onInsertColRight: () => void;
	onDeleteRow: () => void;
	onDeleteCol: () => void;
}

/** Set up native doc editor menu on the current child window. Returns true if active. */
export async function setupNativeDocMenu(callbacks: DocMenuCallbacks): Promise<boolean> {
	if (!isTauri()) return false;
	try {
		const { invoke } = await import('@tauri-apps/api/core');

		await invoke('setup_editor_menu', { editorType: 'doc' });

		const { listen } = await import('@tauri-apps/api/event');
		unlisten?.();
		unlisten = await listen<string>('menu-action', (event) => {
			handleDocAction(event.payload, callbacks);
		});
		return true;
	} catch (e) {
		console.warn('[native-menu] doc setup failed:', e);
		return false;
	}
}

/** Set up native sheet editor menu on the current child window. Returns true if active. */
export async function setupNativeSheetMenu(callbacks: SheetMenuCallbacks): Promise<boolean> {
	if (!isTauri()) return false;
	try {
		const { invoke } = await import('@tauri-apps/api/core');

		await invoke('setup_editor_menu', { editorType: 'sheet' });

		const { listen } = await import('@tauri-apps/api/event');
		unlisten?.();
		unlisten = await listen<string>('menu-action', (event) => {
			handleSheetAction(event.payload, callbacks);
		});
		return true;
	} catch (e) {
		console.warn('[native-menu] sheet setup failed:', e);
		return false;
	}
}

/** Clean up the menu event listener and restore the default app menu. */
export async function destroyNativeMenu(): Promise<void> {
	unlisten?.();
	unlisten = null;
	if (isTauri()) {
		try {
			const { invoke } = await import('@tauri-apps/api/core');
			await invoke('reset_default_menu');
		} catch {
			/* best effort */
		}
	}
}

/** Update a check menu item's state (for toggles and radio groups). */
export async function updateMenuCheck(itemId: string, checked: boolean): Promise<void> {
	if (!isTauri()) return;
	try {
		const { invoke } = await import('@tauri-apps/api/core');
		await invoke('update_menu_check', { itemId, checked });
	} catch {
		/* best effort */
	}
}

function handleDocAction(id: string, cb: DocMenuCallbacks): void {
	switch (id) {
		case 'doc:new-document':
			cb.onNewDocument();
			break;
		case 'doc:save-version':
			cb.onSaveVersion();
			break;
		case 'doc:version-history':
			cb.onToggleVersions();
			break;
		case 'doc:download-docx':
			cb.onDownload('docx');
			break;
		case 'doc:download-html':
			cb.onDownload('html');
			break;
		case 'doc:download-txt':
			cb.onDownload('txt');
			break;
		case 'doc:download-md':
			cb.onDownload('md');
			break;
		case 'doc:print':
			cb.onPrint();
			break;
		case 'doc:trash':
			cb.onTrash();
			break;
		case 'doc:undo':
			cb.onUndo();
			break;
		case 'doc:redo':
			cb.onRedo();
			break;
		case 'doc:select-all':
			cb.onSelectAll();
			break;
		case 'doc:clear-formatting':
			cb.onClearFormatting();
			break;
		case 'doc:toggle-outline':
			cb.onToggleOutline();
			break;
		case 'doc:zoom-in':
			cb.onZoomIn();
			break;
		case 'doc:zoom-out':
			cb.onZoomOut();
			break;
		case 'doc:zoom-reset':
			cb.onZoomReset();
			break;
		case 'doc:page-a3':
			cb.onSetPageSize('a3');
			break;
		case 'doc:page-a4':
			cb.onSetPageSize('a4');
			break;
		case 'doc:page-a5':
			cb.onSetPageSize('a5');
			break;
		case 'doc:margin-normal':
			cb.onSetMarginPreset('normal');
			break;
		case 'doc:margin-narrow':
			cb.onSetMarginPreset('narrow');
			break;
		case 'doc:margin-wide':
			cb.onSetMarginPreset('wide');
			break;
		case 'doc:margin-minimal':
			cb.onSetMarginPreset('minimal');
			break;
		case 'doc:line-spacing-1':
			cb.onSetLineSpacing('1');
			break;
		case 'doc:line-spacing-1.15':
			cb.onSetLineSpacing('1.15');
			break;
		case 'doc:line-spacing-1.5':
			cb.onSetLineSpacing('1.5');
			break;
		case 'doc:line-spacing-2':
			cb.onSetLineSpacing('2');
			break;
		case 'doc:page-break':
			cb.onPageBreak();
			break;
		case 'doc:horizontal-rule':
			cb.onHorizontalRule();
			break;
	}
}

function handleSheetAction(id: string, cb: SheetMenuCallbacks): void {
	switch (id) {
		case 'sheet:save-version':
			cb.onSaveVersion();
			break;
		case 'sheet:version-history':
			cb.onToggleVersions();
			break;
		case 'sheet:import':
			cb.onImport();
			break;
		case 'sheet:download-xlsx':
			cb.onExportXlsx();
			break;
		case 'sheet:download-csv':
			cb.onExportCsv();
			break;
		case 'sheet:trash':
			cb.onTrash();
			break;
		case 'sheet:undo':
			cb.onUndo();
			break;
		case 'sheet:redo':
			cb.onRedo();
			break;
		case 'sheet:select-all':
			cb.onSelectAll();
			break;
		case 'sheet:clear-formatting':
			cb.onClearFormatting();
			break;
		case 'sheet:freeze-first-row':
			cb.onToggleFreezeRow();
			break;
		case 'sheet:row-above':
			cb.onInsertRowAbove();
			break;
		case 'sheet:row-below':
			cb.onInsertRowBelow();
			break;
		case 'sheet:col-left':
			cb.onInsertColLeft();
			break;
		case 'sheet:col-right':
			cb.onInsertColRight();
			break;
		case 'sheet:delete-row':
			cb.onDeleteRow();
			break;
		case 'sheet:delete-col':
			cb.onDeleteCol();
			break;
	}
}

import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	tauri: true,
	invoke: vi.fn(async (..._args: unknown[]) => undefined),
	listeners: [] as Array<{
		handler: (e: { payload: string }) => void;
		unlisten: ReturnType<typeof vi.fn>;
	}>,
	listenFails: false
}));

vi.mock('./platform.js', () => ({ isTauri: () => h.tauri }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke }));
vi.mock('@tauri-apps/api/event', () => ({
	listen: vi.fn(async (event: string, handler: (e: { payload: string }) => void) => {
		if (h.listenFails) throw new Error('no ipc');
		expect(event).toBe('menu-action');
		const unlisten = vi.fn();
		h.listeners.push({ handler, unlisten });
		return unlisten;
	})
}));

import {
	destroyNativeMenu,
	setupNativeDocMenu,
	setupNativeSheetMenu,
	updateMenuCheck,
	type DocMenuCallbacks,
	type SheetMenuCallbacks
} from './native-menu';

function spies<T>(names: string[]): T {
	return Object.fromEntries(names.map((n) => [n, vi.fn()])) as T;
}

const DOC_CALLBACKS = [
	'onNewDocument',
	'onSaveVersion',
	'onToggleVersions',
	'onDownload',
	'onPrint',
	'onTrash',
	'onUndo',
	'onRedo',
	'onSelectAll',
	'onClearFormatting',
	'onToggleOutline',
	'onZoomIn',
	'onZoomOut',
	'onZoomReset',
	'onSetPageSize',
	'onSetMarginPreset',
	'onSetLineSpacing',
	'onPageBreak',
	'onHorizontalRule'
];
const SHEET_CALLBACKS = [
	'onSaveVersion',
	'onToggleVersions',
	'onImport',
	'onExportXlsx',
	'onExportCsv',
	'onTrash',
	'onUndo',
	'onRedo',
	'onSelectAll',
	'onClearFormatting',
	'onToggleFreezeRow',
	'onInsertRowAbove',
	'onInsertRowBelow',
	'onInsertColLeft',
	'onInsertColRight',
	'onDeleteRow',
	'onDeleteCol'
];

const fire = (payload: string) => h.listeners.at(-1)!.handler({ payload });

beforeEach(async () => {
	h.tauri = true;
	h.listenFails = false;
	h.invoke.mockReset();
	h.invoke.mockResolvedValue(undefined);
	await destroyNativeMenu();
	h.listeners = [];
	h.invoke.mockClear();
});

describe('doc editor menu', () => {
	it('asks the shell for the doc menu and maps every item to its callback', async () => {
		const cb = spies<DocMenuCallbacks>(DOC_CALLBACKS);
		await expect(setupNativeDocMenu(cb)).resolves.toBe(true);
		expect(h.invoke).toHaveBeenCalledWith('setup_editor_menu', { editorType: 'doc' });

		const simple: Array<[string, keyof DocMenuCallbacks]> = [
			['doc:new-document', 'onNewDocument'],
			['doc:save-version', 'onSaveVersion'],
			['doc:version-history', 'onToggleVersions'],
			['doc:print', 'onPrint'],
			['doc:trash', 'onTrash'],
			['doc:undo', 'onUndo'],
			['doc:redo', 'onRedo'],
			['doc:select-all', 'onSelectAll'],
			['doc:clear-formatting', 'onClearFormatting'],
			['doc:toggle-outline', 'onToggleOutline'],
			['doc:zoom-in', 'onZoomIn'],
			['doc:zoom-out', 'onZoomOut'],
			['doc:zoom-reset', 'onZoomReset'],
			['doc:page-break', 'onPageBreak'],
			['doc:horizontal-rule', 'onHorizontalRule']
		];
		for (const [id, name] of simple) {
			fire(id);
			expect(cb[name], id).toHaveBeenCalledTimes(1);
		}

		const withArg: Array<[string, keyof DocMenuCallbacks, string]> = [
			['doc:download-docx', 'onDownload', 'docx'],
			['doc:download-html', 'onDownload', 'html'],
			['doc:download-txt', 'onDownload', 'txt'],
			['doc:download-md', 'onDownload', 'md'],
			['doc:page-a3', 'onSetPageSize', 'a3'],
			['doc:page-a4', 'onSetPageSize', 'a4'],
			['doc:page-a5', 'onSetPageSize', 'a5'],
			['doc:margin-normal', 'onSetMarginPreset', 'normal'],
			['doc:margin-narrow', 'onSetMarginPreset', 'narrow'],
			['doc:margin-wide', 'onSetMarginPreset', 'wide'],
			['doc:margin-minimal', 'onSetMarginPreset', 'minimal'],
			['doc:line-spacing-1', 'onSetLineSpacing', '1'],
			['doc:line-spacing-1.15', 'onSetLineSpacing', '1.15'],
			['doc:line-spacing-1.5', 'onSetLineSpacing', '1.5'],
			['doc:line-spacing-2', 'onSetLineSpacing', '2']
		];
		for (const [id, name, arg] of withArg) {
			fire(id);
			expect(cb[name], id).toHaveBeenLastCalledWith(arg);
		}
	});

	it('ignores sheet and unknown items', async () => {
		const cb = spies<DocMenuCallbacks>(DOC_CALLBACKS);
		await setupNativeDocMenu(cb);
		fire('sheet:undo');
		fire('doc:does-not-exist');
		for (const name of DOC_CALLBACKS) {
			expect(cb[name as keyof DocMenuCallbacks]).not.toHaveBeenCalled();
		}
	});
});

describe('sheet editor menu', () => {
	it('asks the shell for the sheet menu and maps every item to its callback', async () => {
		const cb = spies<SheetMenuCallbacks>(SHEET_CALLBACKS);
		await expect(setupNativeSheetMenu(cb)).resolves.toBe(true);
		expect(h.invoke).toHaveBeenCalledWith('setup_editor_menu', { editorType: 'sheet' });

		const items: Array<[string, keyof SheetMenuCallbacks]> = [
			['sheet:save-version', 'onSaveVersion'],
			['sheet:version-history', 'onToggleVersions'],
			['sheet:import', 'onImport'],
			['sheet:download-xlsx', 'onExportXlsx'],
			['sheet:download-csv', 'onExportCsv'],
			['sheet:trash', 'onTrash'],
			['sheet:undo', 'onUndo'],
			['sheet:redo', 'onRedo'],
			['sheet:select-all', 'onSelectAll'],
			['sheet:clear-formatting', 'onClearFormatting'],
			['sheet:freeze-first-row', 'onToggleFreezeRow'],
			['sheet:row-above', 'onInsertRowAbove'],
			['sheet:row-below', 'onInsertRowBelow'],
			['sheet:col-left', 'onInsertColLeft'],
			['sheet:col-right', 'onInsertColRight'],
			['sheet:delete-row', 'onDeleteRow'],
			['sheet:delete-col', 'onDeleteCol']
		];
		for (const [id, name] of items) {
			fire(id);
			expect(cb[name], id).toHaveBeenCalledTimes(1);
		}
		fire('doc:undo');
		expect(cb.onUndo).toHaveBeenCalledTimes(1);
	});
});

describe('menu lifecycle', () => {
	it('replaces the previous listener when another editor sets up its menu', async () => {
		await setupNativeDocMenu(spies<DocMenuCallbacks>(DOC_CALLBACKS));
		const first = h.listeners[0];
		await setupNativeSheetMenu(spies<SheetMenuCallbacks>(SHEET_CALLBACKS));
		expect(first.unlisten).toHaveBeenCalledTimes(1);
	});

	it('destroy stops listening and restores the default app menu', async () => {
		await setupNativeDocMenu(spies<DocMenuCallbacks>(DOC_CALLBACKS));
		await destroyNativeMenu();
		expect(h.listeners[0].unlisten).toHaveBeenCalledTimes(1);
		expect(h.invoke).toHaveBeenLastCalledWith('reset_default_menu');

		// Twice is harmless: the listener is not released again.
		await destroyNativeMenu();
		expect(h.listeners[0].unlisten).toHaveBeenCalledTimes(1);
	});

	it('updates a check item', async () => {
		await updateMenuCheck('doc:toggle-outline', true);
		expect(h.invoke).toHaveBeenCalledWith('update_menu_check', {
			itemId: 'doc:toggle-outline',
			checked: true
		});
	});

	it('reports failure (so the editor shows its own menu) when the shell cannot set it up', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		h.invoke.mockRejectedValueOnce(new Error('unknown command'));
		await expect(setupNativeDocMenu(spies<DocMenuCallbacks>(DOC_CALLBACKS))).resolves.toBe(false);
		h.listenFails = true;
		await expect(setupNativeSheetMenu(spies<SheetMenuCallbacks>(SHEET_CALLBACKS))).resolves.toBe(
			false
		);
		expect(warn).toHaveBeenCalledTimes(2);
		warn.mockRestore();
	});

	it('best-effort calls swallow shell errors', async () => {
		h.invoke.mockRejectedValue(new Error('ipc down'));
		await expect(updateMenuCheck('x', false)).resolves.toBeUndefined();
		await expect(destroyNativeMenu()).resolves.toBeUndefined();
	});
});

describe('in a browser', () => {
	it('does nothing and reports the native menu as unavailable', async () => {
		h.tauri = false;
		await expect(setupNativeDocMenu(spies<DocMenuCallbacks>(DOC_CALLBACKS))).resolves.toBe(false);
		await expect(setupNativeSheetMenu(spies<SheetMenuCallbacks>(SHEET_CALLBACKS))).resolves.toBe(
			false
		);
		await updateMenuCheck('x', true);
		await destroyNativeMenu();
		expect(h.invoke).not.toHaveBeenCalled();
		expect(h.listeners).toEqual([]);
	});
});

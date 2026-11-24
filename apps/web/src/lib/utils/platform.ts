/**
 * Platform abstraction layer — the ONLY file that imports @tauri-apps/*.
 * All other code calls these functions and stays platform-agnostic.
 */

import { browser } from '$app/env';

/** Check at call time whether we're in a Tauri webview. */
export function isTauri(): boolean {
	return browser && '__TAURI_INTERNALS__' in window;
}

// Lazy-loaded Tauri modules
let WebviewWindow: any = null;
let getCurrentWebviewWindow: any = null;

let windowCounter = 0;

interface WindowOptions {
	title?: string;
	width?: number;
	height?: number;
}

/**
 * Open an internal app route in a new window.
 * - Tauri: creates a child WebviewWindow, passing auth tokens via URL query.
 * - Browser: opens a new tab via window.open.
 */
export async function openWindow(path: string, opts: WindowOptions = {}): Promise<void> {
	if (isTauri()) {
		if (!WebviewWindow) {
			try {
				const mod = await import('@tauri-apps/api/webviewWindow');
				WebviewWindow = mod.WebviewWindow;
				getCurrentWebviewWindow = mod.getCurrentWebviewWindow;
			} catch {
				window.open(path, '_blank');
				return;
			}
		}
		// Child windows share the Rust process and native secret manager —
		// tokens are loaded from Keychain automatically, no URL params needed.
		const label = `child-${++windowCounter}-${Date.now()}`;
		new WebviewWindow(label, {
			url: path,
			title: opts.title ?? 'Faral',
			width: opts.width ?? 1100,
			height: opts.height ?? 800,
			minWidth: 600,
			minHeight: 400
		});
	} else {
		window.open(path, '_blank');
	}
}

/**
 * The file types that may be shown instead of saved. The type of a file is named by whoever
 * uploaded or shared it, and a preview opens on the app's own origin: an HTML, SVG or XML file
 * shown there is a page of the app, with the app's storage. So the list names every type, and
 * a type that can carry script is never on it.
 */
const PREVIEW_TYPES =
	/^(?:application\/pdf|text\/plain|image\/(?:png|jpeg|gif|webp|avif|bmp)|video\/[\w.+-]+|audio\/[\w.+-]+)$/;

/** Whether a file of this type may be previewed. Parameters (`; charset=…`) are ignored. */
export function canPreview(mimeType: string): boolean {
	return PREVIEW_TYPES.test((mimeType.split(';')[0] ?? '').trim().toLowerCase());
}

/**
 * View a file in a new window or the file viewer overlay. A type that may not be previewed is
 * saved instead, whatever the caller checked.
 * - Tauri: blob URLs can't cross webview boundaries, so we dispatch
 *   a custom event that the FileViewer overlay (mounted in root layout) picks up.
 * - Browser: opens blob URL in a new tab, which gets no handle on this one.
 */
export function viewFile(blobUrl: string, mimeType: string, fileName: string): void {
	if (!canPreview(mimeType)) {
		void saveFile(blobUrl, fileName);
		return;
	}
	if (isTauri()) {
		window.dispatchEvent(
			new CustomEvent('faral:view-file', {
				detail: { url: blobUrl, mimeType, fileName }
			})
		);
	} else {
		window.open(blobUrl, '_blank', 'noopener');
	}
}

/**
 * Open a URL in the system browser (not the webview).
 * - Tauri: uses plugin-shell to launch the OS default browser.
 * - Browser: navigates the current page.
 */
export async function openExternal(url: string): Promise<void> {
	if (isTauri()) {
		const { open } = await import('@tauri-apps/plugin-shell');
		await open(url);
	} else {
		window.location.href = url;
	}
}

/**
 * Reset native menu to default app menu (Faral, Edit, Window).
 * Call when navigating away from editor pages.
 */
export async function resetNativeMenu(): Promise<void> {
	if (isTauri()) {
		try {
			const { invoke } = await import('@tauri-apps/api/core');
			await invoke('reset_default_menu');
		} catch {
			/* best effort */
		}
	}
}

/**
 * Download/save a file.
 * - Tauri: native Save dialog, writes to disk via fs plugin.
 * - Browser: standard <a download> trick.
 */
export async function saveFile(blobUrl: string, fileName: string): Promise<void> {
	if (isTauri()) {
		try {
			const { save } = await import('@tauri-apps/plugin-dialog');
			const ext = fileName.split('.').pop() ?? '';
			const path = await save({
				defaultPath: fileName,
				filters: ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : []
			});
			if (path) {
				// Fetch blob data from the object URL, write to selected path
				const resp = await fetch(blobUrl);
				const buffer = await resp.arrayBuffer();
				const { writeFile } = await import('@tauri-apps/plugin-fs');
				await writeFile(path, new Uint8Array(buffer));
			}
			return;
		} catch {
			// Fall through to web method
		}
	}
	const a = document.createElement('a');
	a.href = blobUrl;
	a.download = fileName;
	document.body.appendChild(a);
	a.click();
	document.body.removeChild(a);
}

export interface FilePickerOptions {
	/** Display name for the filter (e.g. "Images") */
	filterName?: string;
	/** Allowed extensions without dot (e.g. ["png", "jpg"]) */
	extensions?: string[];
	/** Allow selecting multiple files */
	multiple?: boolean;
}

export interface PickedFile {
	name: string;
	data: Uint8Array;
}

/**
 * Open a native file picker dialog.
 * - Tauri: native Open dialog.
 * - Browser: hidden <input type="file">.
 * Returns null if user cancels.
 */
export async function pickFile(opts: FilePickerOptions = {}): Promise<PickedFile[] | null> {
	if (isTauri()) {
		try {
			const { open } = await import('@tauri-apps/plugin-dialog');
			const selected = await open({
				multiple: opts.multiple ?? false,
				filters: opts.extensions
					? [{ name: opts.filterName ?? 'Files', extensions: opts.extensions }]
					: []
			});
			if (!selected) return null;
			const paths = Array.isArray(selected) ? selected : [selected];
			const { readFile } = await import('@tauri-apps/plugin-fs');
			const files: PickedFile[] = [];
			for (const path of paths) {
				const data = await readFile(path);
				// The last segment of a POSIX or Windows path. (split('/').pop() never returns
				// undefined, so a backslash fallback after it never ran.)
				const name = path.split(/[\\/]/).pop() || 'file';
				files.push({ name, data });
			}
			return files.length > 0 ? files : null;
		} catch {
			return null;
		}
	}

	// Browser fallback
	return new Promise((resolve) => {
		const input = document.createElement('input');
		input.type = 'file';
		if (opts.multiple) input.multiple = true;
		if (opts.extensions) {
			input.accept = opts.extensions.map((e) => `.${e}`).join(',');
		}
		input.onchange = async () => {
			if (!input.files?.length) {
				resolve(null);
				return;
			}
			const files: PickedFile[] = [];
			for (const f of input.files) {
				const data = new Uint8Array(await f.arrayBuffer());
				files.push({ name: f.name, data });
			}
			resolve(files);
		};
		input.click();
	});
}

/**
 * Close the current window (child window or tab).
 * - Tauri child window: close via Tauri API.
 * - Browser tab opened via window.open: window.close().
 * - Fallback: navigate to the given fallback route.
 */
export async function closeWindow(fallbackRoute: string): Promise<void> {
	if (isTauri()) {
		if (!getCurrentWebviewWindow) {
			try {
				const mod = await import('@tauri-apps/api/webviewWindow');
				getCurrentWebviewWindow = mod.getCurrentWebviewWindow;
			} catch {
				/* fall through */
			}
		}
		if (getCurrentWebviewWindow) {
			const win = getCurrentWebviewWindow();
			if (win.label !== 'main') {
				await win.close();
				return;
			}
		}
	}

	if (window.opener) {
		window.close();
	} else {
		const { goto } = await import('$app/navigation');
		goto(fallbackRoute);
	}
}

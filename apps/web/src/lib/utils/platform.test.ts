// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	windows: [] as Array<{ label: string; opts: Record<string, unknown> }>,
	currentLabel: 'main',
	closeWin: vi.fn(async () => {}),
	shellOpen: vi.fn(async (_url: string) => {}),
	invoke: vi.fn(async (..._a: unknown[]) => undefined),
	save: vi.fn(async (_o: unknown): Promise<string | null> => '/Users/me/report.pdf'),
	dialogOpen: vi.fn(async (_o: unknown): Promise<string | string[] | null> => null),
	writeFile: vi.fn(async (_p: string, _d: Uint8Array) => {}),
	readFile: vi.fn(async (p: string) => new TextEncoder().encode(`data:${p}`)),
	goto: vi.fn(async (_r: string) => {})
}));

vi.mock('$app/env', () => ({ browser: true }));
vi.mock('$app/navigation', () => ({ goto: h.goto }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({
	WebviewWindow: class {
		constructor(label: string, opts: Record<string, unknown>) {
			h.windows.push({ label, opts });
		}
	},
	getCurrentWebviewWindow: () => ({ label: h.currentLabel, close: h.closeWin })
}));
vi.mock('@tauri-apps/plugin-shell', () => ({ open: h.shellOpen }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: h.invoke }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ save: h.save, open: h.dialogOpen }));
vi.mock('@tauri-apps/plugin-fs', () => ({ writeFile: h.writeFile, readFile: h.readFile }));

async function freshPlatform(tauri: boolean) {
	vi.resetModules();
	if (tauri) (window as any).__TAURI_INTERNALS__ = {};
	else delete (window as any).__TAURI_INTERNALS__;
	return import('./platform');
}

let opened: Array<[string | URL | undefined, string | undefined]>;
let location: { href: string };

beforeEach(() => {
	vi.clearAllMocks();
	h.windows = [];
	h.currentLabel = 'main';
	opened = [];
	vi.spyOn(window, 'open').mockImplementation((url, target) => {
		opened.push([url, target]);
		return null;
	});
	location = { href: 'http://localhost/mail' };
	Object.defineProperty(window, 'location', { configurable: true, value: location });
	Object.defineProperty(window, 'opener', { configurable: true, writable: true, value: null });
});

afterEach(() => {
	delete (window as any).__TAURI_INTERNALS__;
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe('isTauri', () => {
	it('is true only inside the desktop webview', async () => {
		expect((await freshPlatform(false)).isTauri()).toBe(false);
		expect((await freshPlatform(true)).isTauri()).toBe(true);
	});
});

describe('openWindow', () => {
	it('opens a new tab in the browser', async () => {
		const p = await freshPlatform(false);
		await p.openWindow('/docs/1');
		expect(opened).toEqual([['/docs/1', '_blank']]);
	});

	it('opens a uniquely labelled child window on desktop, with defaults and overrides', async () => {
		const p = await freshPlatform(true);
		await p.openWindow('/docs/1');
		await p.openWindow('/sheets/2', { title: 'Budget', width: 900, height: 700 });

		expect(h.windows).toHaveLength(2);
		expect(h.windows[0].opts).toMatchObject({
			url: '/docs/1',
			title: 'Faral',
			width: 1100,
			height: 800,
			minWidth: 600,
			minHeight: 400
		});
		expect(h.windows[1].opts).toMatchObject({
			url: '/sheets/2',
			title: 'Budget',
			width: 900,
			height: 700
		});
		expect(h.windows[0].label).not.toBe(h.windows[1].label);
		expect(h.windows[0].label.startsWith('child-')).toBe(true);
		expect(opened).toEqual([]);
	});
});

describe('viewFile', () => {
	it('opens the blob in a new tab in the browser, with no handle on this tab', async () => {
		const p = await freshPlatform(false);
		p.viewFile('blob:x', 'application/pdf', 'a.pdf');
		expect(opened).toEqual([['blob:x', '_blank']]);
		expect(vi.mocked(window.open).mock.calls[0][2]).toBe('noopener');
	});

	it.each([
		'text/html',
		'image/svg+xml',
		'text/xml',
		'application/xhtml+xml',
		'text/html; charset=utf-8',
		'TEXT/HTML',
		''
	])('saves a %s file instead of opening it as a page of the app', async (mime) => {
		for (const tauri of [false, true]) {
			const p = await freshPlatform(tauri);
			const seen: unknown[] = [];
			const listener = (e: Event) => seen.push(e);
			window.addEventListener('faral:view-file', listener);
			p.viewFile('blob:x', mime, 'page.html');
			window.removeEventListener('faral:view-file', listener);
			expect(opened).toEqual([]);
			expect(seen).toEqual([]);
		}
	});
});

describe('canPreview', () => {
	it('allows only types that cannot carry script', async () => {
		const p = await freshPlatform(false);
		for (const ok of [
			'application/pdf',
			'text/plain',
			'text/plain; charset=utf-8',
			'image/png',
			'image/jpeg',
			'IMAGE/PNG',
			'video/mp4',
			'audio/mpeg'
		]) {
			expect(p.canPreview(ok), ok).toBe(true);
		}
		for (const no of [
			'text/html',
			'image/svg+xml',
			'text/xml',
			'text/css',
			'text/javascript',
			'application/xml',
			'application/octet-stream',
			'image/',
			'text/plainx',
			'x-text/plain'
		]) {
			expect(p.canPreview(no), no).toBe(false);
		}
	});

	it('hands the blob to the in-app viewer on desktop (blob URLs cannot cross webviews)', async () => {
		const p = await freshPlatform(true);
		const seen: unknown[] = [];
		const listener = (e: Event) => seen.push((e as CustomEvent).detail);
		window.addEventListener('faral:view-file', listener);
		p.viewFile('blob:x', 'image/png', 'photo.png');
		window.removeEventListener('faral:view-file', listener);
		expect(seen).toEqual([{ url: 'blob:x', mimeType: 'image/png', fileName: 'photo.png' }]);
		expect(opened).toEqual([]);
	});
});

describe('openExternal', () => {
	it('navigates in the browser', async () => {
		const p = await freshPlatform(false);
		await p.openExternal('https://example.test/');
		expect(location.href).toBe('https://example.test/');
	});

	it('opens the system browser on desktop', async () => {
		const p = await freshPlatform(true);
		await p.openExternal('https://example.test/');
		expect(h.shellOpen).toHaveBeenCalledWith('https://example.test/');
		expect(location.href).toBe('http://localhost/mail');
	});
});

describe('resetNativeMenu', () => {
	it('restores the default menu on desktop and does nothing in the browser', async () => {
		await (await freshPlatform(false)).resetNativeMenu();
		expect(h.invoke).not.toHaveBeenCalled();
		await (await freshPlatform(true)).resetNativeMenu();
		expect(h.invoke).toHaveBeenCalledWith('reset_default_menu');
		h.invoke.mockRejectedValueOnce(new Error('ipc'));
		await expect((await freshPlatform(true)).resetNativeMenu()).resolves.toBeUndefined();
	});
});

describe('saveFile', () => {
	function captureAnchorClicks() {
		const clicks: Array<{ href: string; download: string }> = [];
		vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
			this: HTMLAnchorElement
		) {
			clicks.push({ href: this.getAttribute('href') ?? '', download: this.download });
		});
		return clicks;
	}

	it('downloads through a temporary link in the browser', async () => {
		const clicks = captureAnchorClicks();
		const p = await freshPlatform(false);
		await p.saveFile('blob:abc', 'report.pdf');
		expect(clicks).toEqual([{ href: 'blob:abc', download: 'report.pdf' }]);
		expect(document.querySelectorAll('a').length).toBe(0);
	});

	it('writes to the path chosen in the native save dialog on desktop', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(new Uint8Array([1, 2, 3])))
		);
		const p = await freshPlatform(true);
		await p.saveFile('blob:abc', 'report.pdf');
		expect(h.save).toHaveBeenCalledWith({
			defaultPath: 'report.pdf',
			filters: [{ name: 'PDF', extensions: ['pdf'] }]
		});
		expect(h.writeFile).toHaveBeenCalledWith('/Users/me/report.pdf', new Uint8Array([1, 2, 3]));
	});

	it('writes nothing when the save dialog is cancelled', async () => {
		h.save.mockResolvedValueOnce(null);
		const clicks = captureAnchorClicks();
		const p = await freshPlatform(true);
		await p.saveFile('blob:abc', 'report.pdf');
		expect(h.writeFile).not.toHaveBeenCalled();
		expect(clicks).toEqual([]);
	});

	it('falls back to a browser download when the native save fails', async () => {
		h.save.mockRejectedValueOnce(new Error('dialog unavailable'));
		const clicks = captureAnchorClicks();
		const p = await freshPlatform(true);
		await p.saveFile('blob:abc', 'notes');
		expect(clicks).toEqual([{ href: 'blob:abc', download: 'notes' }]);
	});
});

describe('pickFile', () => {
	it('reads the files picked in the native dialog on desktop', async () => {
		h.dialogOpen.mockResolvedValueOnce(['/home/me/a.png', 'C:\\Users\\me\\b.jpg']);
		const p = await freshPlatform(true);
		const files = await p.pickFile({
			filterName: 'Images',
			extensions: ['png', 'jpg'],
			multiple: true
		});
		expect(h.dialogOpen).toHaveBeenCalledWith({
			multiple: true,
			filters: [{ name: 'Images', extensions: ['png', 'jpg'] }]
		});
		// A Windows path gives the file name too, not the whole path.
		expect(files?.map((f) => f.name)).toEqual(['a.png', 'b.jpg']);
		expect(new TextDecoder().decode(files![0].data)).toBe('data:/home/me/a.png');
	});

	it('accepts a single path and defaults to any file', async () => {
		h.dialogOpen.mockResolvedValueOnce('/tmp/x.txt');
		const p = await freshPlatform(true);
		const files = await p.pickFile();
		expect(h.dialogOpen).toHaveBeenCalledWith({ multiple: false, filters: [] });
		expect(files?.map((f) => f.name)).toEqual(['x.txt']);
	});

	it('returns null when the dialog is cancelled or fails', async () => {
		const p = await freshPlatform(true);
		h.dialogOpen.mockResolvedValueOnce(null);
		expect(await p.pickFile()).toBeNull();
		h.dialogOpen.mockResolvedValueOnce([]);
		expect(await p.pickFile()).toBeNull();
		h.dialogOpen.mockRejectedValueOnce(new Error('denied'));
		expect(await p.pickFile()).toBeNull();
	});

	it('uses a hidden file input in the browser', async () => {
		let input: HTMLInputElement | null = null;
		vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (
			this: HTMLInputElement
		) {
			input = this;
		});
		const p = await freshPlatform(false);
		const pending = p.pickFile({ extensions: ['csv', 'xlsx'], multiple: true });
		await vi.waitFor(() => expect(input).not.toBeNull());
		const el = input as unknown as HTMLInputElement;
		expect(el.type).toBe('file');
		expect(el.multiple).toBe(true);
		expect(el.accept).toBe('.csv,.xlsx');

		const file = new File(['a,b'], 'data.csv');
		(file as any).arrayBuffer ??= async () => new TextEncoder().encode('a,b').buffer;
		Object.defineProperty(el, 'files', { value: [file] });
		el.onchange!(new Event('change'));
		const files = await pending;
		expect(files?.map((f) => f.name)).toEqual(['data.csv']);
		expect(new TextDecoder().decode(files![0].data)).toBe('a,b');
	});

	it('resolves null in the browser when nothing was chosen', async () => {
		let input: HTMLInputElement | null = null;
		vi.spyOn(HTMLInputElement.prototype, 'click').mockImplementation(function (
			this: HTMLInputElement
		) {
			input = this;
		});
		const p = await freshPlatform(false);
		const pending = p.pickFile();
		await vi.waitFor(() => expect(input).not.toBeNull());
		const el = input as unknown as HTMLInputElement;
		expect(el.multiple).toBe(false);
		expect(el.accept).toBe('');
		Object.defineProperty(el, 'files', { value: [] });
		el.onchange!(new Event('change'));
		expect(await pending).toBeNull();
	});
});

describe('closeWindow', () => {
	it('closes a desktop child window', async () => {
		h.currentLabel = 'child-1-123';
		const p = await freshPlatform(true);
		await p.closeWindow('/drive');
		expect(h.closeWin).toHaveBeenCalled();
		expect(h.goto).not.toHaveBeenCalled();
	});

	it('never closes the desktop main window: it navigates instead', async () => {
		const p = await freshPlatform(true);
		await p.closeWindow('/drive');
		expect(h.closeWin).not.toHaveBeenCalled();
		expect(h.goto).toHaveBeenCalledWith('/drive');
	});

	it('closes a browser tab the app opened, and navigates otherwise', async () => {
		const close = vi.spyOn(window, 'close').mockImplementation(() => {});
		const p = await freshPlatform(false);
		(window as any).opener = {};
		await p.closeWindow('/drive');
		expect(close).toHaveBeenCalled();
		expect(h.goto).not.toHaveBeenCalled();

		(window as any).opener = null;
		await p.closeWindow('/docs');
		expect(h.goto).toHaveBeenCalledWith('/docs');
	});
});

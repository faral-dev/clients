// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/env', () => ({ browser: true }));
vi.mock('$app/navigation', () => ({ goto: vi.fn() }));

type Item = { id: string; name: string; is_folder: boolean };

// A stand-in for the drive store holding just the state the shortcuts read and the actions they call.
const h = vi.hoisted(() => {
	const store = {
		items: [] as Item[],
		focusedFileId: null as string | null,
		breadcrumbs: [] as { id: string; name: string }[],
		currentFolderId: null as string | null,
		focusFile: vi.fn((id: string | null) => {
			store.focusedFileId = id;
		}),
		setActiveNav: vi.fn(),
		navigateToFolder: vi.fn(async () => {}),
		loadRecent: vi.fn(async () => {}),
		loadFavorites: vi.fn(async () => {}),
		loadFolder: vi.fn(async () => {}),
		selectAll: vi.fn(),
		clearSelection: vi.fn(),
		toggleSelect: vi.fn()
	};
	return { store };
});

vi.mock('$lib/stores/drive.svelte.js', () => ({ driveStore: h.store }));

import {
	destroyDriveShortcuts,
	initDriveShortcuts,
	driveShortcutGroups
} from './driveShortcuts.svelte.js';

const commands: string[] = [];
let modalToggles = 0;
const onCommand = (e: Event) => commands.push((e as CustomEvent).detail.command);
const onModal = () => modalToggles++;

function press(key: string, mods: Partial<KeyboardEventInit> = {}) {
	const e = new KeyboardEvent('keydown', { key, cancelable: true, ...mods });
	window.dispatchEvent(e);
	return e;
}

const items: Item[] = [
	{ id: 'f1', name: 'Projects', is_folder: true },
	{ id: 'a', name: 'a.txt', is_folder: false },
	{ id: 'b', name: 'b.txt', is_folder: false }
];

beforeEach(() => {
	vi.useFakeTimers();
	globalThis.requestAnimationFrame = (cb: FrameRequestCallback) => {
		cb(0);
		return 0;
	};
	Object.assign(h.store, {
		items: [...items],
		focusedFileId: null,
		breadcrumbs: [],
		currentFolderId: null
	});
	for (const v of Object.values(h.store)) if (vi.isMockFunction(v)) v.mockClear();
	commands.length = 0;
	modalToggles = 0;
	window.addEventListener('drive-command', onCommand);
	window.addEventListener('toggle-shortcuts-modal', onModal);
	document.body.innerHTML = '';
	initDriveShortcuts();
});

afterEach(() => {
	destroyDriveShortcuts();
	window.removeEventListener('drive-command', onCommand);
	window.removeEventListener('toggle-shortcuts-modal', onModal);
	vi.useRealTimers();
});

describe('focus movement', () => {
	it('j/k and the arrows move focus, stopping at both ends', () => {
		press('j');
		expect(h.store.focusedFileId).toBe('f1');
		press('ArrowDown');
		press('j');
		press('j');
		expect(h.store.focusedFileId).toBe('b');
		press('k');
		expect(h.store.focusedFileId).toBe('a');
		press('ArrowUp');
		press('ArrowUp');
		expect(h.store.focusedFileId).toBe('f1');
	});

	it('scrolls the focused row into view', () => {
		const row = document.createElement('div');
		row.dataset.fileId = 'f1';
		row.scrollIntoView = vi.fn();
		document.body.appendChild(row);
		press('j');
		expect(row.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
	});

	it('does nothing in an empty folder', () => {
		h.store.items = [];
		press('j');
		expect(h.store.focusFile).not.toHaveBeenCalled();
	});
});

describe('actions', () => {
	it('Enter opens a focused folder and asks the view to open a focused file', () => {
		h.store.focusedFileId = 'f1';
		press('Enter');
		expect(h.store.navigateToFolder).toHaveBeenCalledWith('f1', 'Projects');

		h.store.focusedFileId = 'a';
		press('Enter');
		expect(commands).toEqual(['open']);
	});

	it('Enter without focus does nothing', () => {
		press('Enter');
		expect(h.store.navigateToFolder).not.toHaveBeenCalled();
		expect(commands).toEqual([]);
	});

	it('Backspace goes to the parent folder, and to the root from a top-level folder', () => {
		h.store.breadcrumbs = [
			{ id: 'f1', name: 'Projects' },
			{ id: 'f2', name: '2026' }
		];
		press('Backspace');
		expect(h.store.navigateToFolder).toHaveBeenLastCalledWith('f1', 'Projects');

		h.store.breadcrumbs = [{ id: 'f1', name: 'Projects' }];
		press('Backspace');
		expect(h.store.navigateToFolder).toHaveBeenLastCalledWith(null, undefined);
	});

	it('Escape clears selection and focus; x toggles the focused item', () => {
		h.store.focusedFileId = 'a';
		press('x');
		expect(h.store.toggleSelect).toHaveBeenCalledWith('a');
		press('Escape');
		expect(h.store.clearSelection).toHaveBeenCalled();
		expect(h.store.focusedFileId).toBeNull();
	});

	it('Ctrl/Cmd+A selects all and keeps the browser from selecting the page', () => {
		const e = press('a', { metaKey: true });
		expect(h.store.selectAll).toHaveBeenCalled();
		expect(e.defaultPrevented).toBe(true);
		press('a', { ctrlKey: true });
		expect(h.store.selectAll).toHaveBeenCalledTimes(2);
	});

	it('dispatches view commands', () => {
		h.store.focusedFileId = 'a';
		press('n');
		press('u');
		press('Delete');
		press('#');
		press('r');
		press('/');
		expect(commands).toEqual(['new-folder', 'upload', 'trash', 'trash', 'rename', 'focus-search']);
	});

	it('r without a focused item does not rename', () => {
		press('r');
		expect(commands).toEqual([]);
	});

	it('? opens the shortcuts list', () => {
		press('?');
		expect(modalToggles).toBe(1);
	});

	it('ignores other modifier combinations, so browser shortcuts keep working', () => {
		press('n', { ctrlKey: true });
		press('j', { altKey: true });
		expect(commands).toEqual([]);
		expect(h.store.focusFile).not.toHaveBeenCalled();
	});
});

describe('g chords', () => {
	it.each([
		['d', 'my-drive'],
		['r', 'recent'],
		['f', 'favorites'],
		['t', 'trash']
	])('g then %s goes to %s', (key, nav) => {
		press('g');
		press(key);
		expect(h.store.setActiveNav).toHaveBeenCalledWith(nav);
		// The second key is used up by the chord.
		expect(commands).toEqual([]);
	});

	it('g then d goes to the root of My Drive', () => {
		press('g');
		press('d');
		expect(h.store.navigateToFolder).toHaveBeenCalledWith(null);
	});

	it('the chord expires after a second', () => {
		press('g');
		vi.advanceTimersByTime(1001);
		press('r');
		expect(h.store.setActiveNav).not.toHaveBeenCalled();
		expect(commands).toEqual([]);
	});

	it('an unknown second key ends the chord without acting', () => {
		press('g');
		press('z');
		press('n');
		expect(h.store.setActiveNav).not.toHaveBeenCalled();
		expect(commands).toEqual(['new-folder']);
	});
});

describe('typing in a field', () => {
	it.each(['input', 'textarea', 'select'])('is left alone in a %s', (tag) => {
		const el = document.createElement(tag);
		document.body.appendChild(el);
		el.focus();
		press('j');
		press('n');
		expect(h.store.focusFile).not.toHaveBeenCalled();
		expect(commands).toEqual([]);
	});
});

describe("the app's own dropdown", () => {
	it('is left alone', () => {
		const el = document.createElement('button');
		el.setAttribute('role', 'combobox');
		document.body.appendChild(el);
		el.focus();
		press('j');
		expect(h.store.focusFile).not.toHaveBeenCalled();
	});
});

describe('lifecycle and help', () => {
	it('stops listening once destroyed', () => {
		destroyDriveShortcuts();
		press('n');
		expect(commands).toEqual([]);
	});

	it('lists every handled shortcut in the help groups', () => {
		const keys = driveShortcutGroups.flatMap((g) => g.shortcuts.map((s) => s.keys.join(' ')));
		for (const k of [
			'j ↓',
			'k ↑',
			'Enter',
			'Backspace',
			'Esc',
			'/',
			'g d',
			'g r',
			'g f',
			'g t',
			'n',
			'u',
			'x',
			'#',
			'r',
			'?'
		]) {
			expect(keys).toContain(k);
		}
	});
});

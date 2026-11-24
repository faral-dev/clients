// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/env', () => ({ browser: true }));

import {
	destroyDocsEditorShortcuts,
	destroyDocsShortcuts,
	docsEditorShortcutGroups,
	initDocsEditorShortcuts,
	initDocsShortcuts
} from './docsShortcuts.svelte.js';

const commands: string[] = [];
let modalToggles = 0;
const onCommand = (e: Event) => commands.push((e as CustomEvent).detail.command);
const onModal = () => modalToggles++;

function press(key: string, mods: Partial<KeyboardEventInit> = {}) {
	const e = new KeyboardEvent('keydown', { key, cancelable: true, ...mods });
	window.dispatchEvent(e);
	return e;
}

function focusEditable() {
	const el = document.createElement('div');
	el.contentEditable = 'true';
	el.tabIndex = 0;
	document.body.appendChild(el);
	el.focus();
	// jsdom does not implement isContentEditable.
	Object.defineProperty(el, 'isContentEditable', { value: true });
	return el;
}

beforeEach(() => {
	commands.length = 0;
	modalToggles = 0;
	document.body.innerHTML = '';
	window.addEventListener('docs-command', onCommand);
	window.addEventListener('toggle-shortcuts-modal', onModal);
});

afterEach(() => {
	destroyDocsShortcuts();
	destroyDocsEditorShortcuts();
	window.removeEventListener('docs-command', onCommand);
	window.removeEventListener('toggle-shortcuts-modal', onModal);
});

describe('document list', () => {
	it('? opens the shortcuts list, but not while typing in a field', () => {
		initDocsShortcuts();
		press('?');
		expect(modalToggles).toBe(1);

		const input = document.createElement('input');
		document.body.appendChild(input);
		input.focus();
		press('?');
		expect(modalToggles).toBe(1);
	});

	it('stops listening once destroyed', () => {
		initDocsShortcuts();
		destroyDocsShortcuts();
		press('?');
		expect(modalToggles).toBe(0);
	});
});

describe('editor', () => {
	beforeEach(() => initDocsEditorShortcuts());

	it('Ctrl/Cmd+Shift+O and H toggle the outline and version history, even while typing', () => {
		focusEditable();
		const outline = press('O', { metaKey: true, shiftKey: true });
		const history = press('h', { ctrlKey: true, shiftKey: true });
		expect(commands).toEqual(['toggle-outline', 'toggle-versions']);
		expect(outline.defaultPrevented).toBe(true);
		expect(history.defaultPrevented).toBe(true);
	});

	it('leaves other Ctrl/Cmd+Shift combinations to the editor', () => {
		const e = press('X', { metaKey: true, shiftKey: true });
		expect(commands).toEqual([]);
		expect(e.defaultPrevented).toBe(false);
	});

	it('needs the modifier: a plain O does nothing', () => {
		press('O', { shiftKey: true });
		expect(commands).toEqual([]);
	});

	// In the editor, ? is a character the user is typing.
	it('? opens the shortcuts list only outside the editor', () => {
		press('?');
		expect(modalToggles).toBe(1);
		focusEditable();
		press('?');
		expect(modalToggles).toBe(1);
	});

	it('lists the commands it handles in the help groups', () => {
		const descs = docsEditorShortcutGroups.flatMap((g) => g.shortcuts.map((s) => s.desc));
		expect(descs).toEqual(
			expect.arrayContaining(['Toggle outline', 'Version history', 'Shortcuts'])
		);
	});
});

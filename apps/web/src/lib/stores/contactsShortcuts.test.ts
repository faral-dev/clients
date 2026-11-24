// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = { id: string };

const h = vi.hoisted(() => {
	const state = {
		list: [] as { id: string }[],
		selectedContactId: null as string | null,
		selectedGroupFilter: 'all'
	};
	return {
		state,
		goto: vi.fn(),
		toggleFavorite: vi.fn(),
		contacts: {
			get filteredContacts() {
				return state.list;
			},
			get selectedContactId() {
				return state.selectedContactId;
			},
			get selectedContact() {
				return state.list.find((c) => c.id === state.selectedContactId) ?? null;
			},
			get selectedGroupFilter() {
				return state.selectedGroupFilter;
			},
			selectContact(id: string | null) {
				state.selectedContactId = id;
			},
			toggleFavorite: (id: string) => h.toggleFavorite(id)
		}
	};
});

vi.mock('$app/env', () => ({ browser: true }));
vi.mock('$app/navigation', () => ({ goto: h.goto }));
vi.mock('$lib/stores/contacts.svelte.js', () => ({ contacts: h.contacts }));

import {
	contactsShortcutGroups,
	destroyContactsShortcuts,
	initContactsShortcuts
} from './contactsShortcuts.svelte.js';

let commands: string[] = [];
let modalToggles = 0;
const onCommand = (e: Event) => commands.push((e as CustomEvent).detail.command);
const onModal = () => modalToggles++;

function press(key: string, mods: KeyboardEventInit = {}) {
	const e = new KeyboardEvent('keydown', { key, cancelable: true, ...mods });
	window.dispatchEvent(e);
	return e;
}

function rows(...ids: string[]): Row[] {
	return ids.map((id) => ({ id }));
}

function focusInput() {
	const input = document.createElement('input');
	document.body.appendChild(input);
	input.focus();
	return input;
}

beforeEach(() => {
	commands = [];
	modalToggles = 0;
	h.state.list = rows('c-1', 'c-2', 'c-3');
	h.state.selectedContactId = null;
	h.state.selectedGroupFilter = 'all';
	h.goto.mockClear();
	h.toggleFavorite.mockClear();
	window.addEventListener('contact-command', onCommand);
	window.addEventListener('toggle-shortcuts-modal', onModal);
	initContactsShortcuts();
});

afterEach(() => {
	destroyContactsShortcuts();
	window.removeEventListener('contact-command', onCommand);
	window.removeEventListener('toggle-shortcuts-modal', onModal);
	document.body.innerHTML = '';
	vi.useRealTimers();
});

describe('moving through the list', () => {
	it('j and ArrowDown select the next contact, starting at the top', () => {
		press('j');
		expect(h.state.selectedContactId).toBe('c-1');
		press('ArrowDown');
		expect(h.state.selectedContactId).toBe('c-2');
	});

	it('k and ArrowUp select the previous contact', () => {
		h.state.selectedContactId = 'c-3';
		press('k');
		expect(h.state.selectedContactId).toBe('c-2');
		press('ArrowUp');
		expect(h.state.selectedContactId).toBe('c-1');
	});

	it('stops at both ends of the list instead of wrapping', () => {
		h.state.selectedContactId = 'c-3';
		press('j');
		expect(h.state.selectedContactId).toBe('c-3');

		h.state.selectedContactId = 'c-1';
		press('k');
		expect(h.state.selectedContactId).toBe('c-1');
	});

	it('does nothing on an empty list', () => {
		h.state.list = [];
		press('j');
		expect(h.state.selectedContactId).toBeNull();
	});

	it('keeps the arrow keys from scrolling the page', () => {
		expect(press('ArrowDown').defaultPrevented).toBe(true);
	});

	it('scrolls the newly selected row into view', async () => {
		const row = document.createElement('div');
		row.dataset.contactId = 'c-1';
		row.scrollIntoView = vi.fn();
		document.body.appendChild(row);

		press('j');
		await new Promise((r) => requestAnimationFrame(() => r(null)));

		expect(row.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
	});
});

describe('acting on the selected contact', () => {
	it('Enter opens the selected contact', () => {
		h.state.selectedContactId = 'c-2';
		press('Enter');
		expect(commands).toEqual(['open']);
	});

	it('Enter does nothing with no selection or an unsaved new contact', () => {
		press('Enter');
		h.state.selectedContactId = '__new__';
		press('Enter');
		expect(commands).toEqual([]);
	});

	it('e edits the selected contact, and only when there is one', () => {
		press('e');
		expect(commands).toEqual([]);

		h.state.selectedContactId = 'c-1';
		press('e');
		expect(commands).toEqual(['edit']);
	});

	it('s toggles the selected contact’s favourite', () => {
		h.state.selectedContactId = 'c-2';
		press('s');
		expect(h.toggleFavorite).toHaveBeenCalledWith('c-2');
	});

	it('s does nothing without a saved contact selected', () => {
		press('s');
		h.state.selectedContactId = '__new__';
		press('s');
		expect(h.toggleFavorite).not.toHaveBeenCalled();
	});

	it('n starts a new contact', () => {
		press('n');
		expect(h.state.selectedContactId).toBe('__new__');
	});

	it('x and a check one or all contacts', () => {
		press('x');
		press('a');
		expect(commands).toEqual(['toggle-check', 'select-all']);
	});

	it.each(['#', 'Delete'])('%s deletes in the All and Favourites views', (key) => {
		press(key);
		h.state.selectedGroupFilter = 'favorites';
		press(key);
		expect(commands).toEqual(['delete', 'delete']);
	});

	it('# inside a group removes from the group rather than deleting', () => {
		h.state.selectedGroupFilter = 'Work';
		press('#');
		expect(commands).toEqual(['remove-from-group']);
	});

	it.each(['Delete', 'Backspace'])('Alt+%s always deletes, even inside a group', (key) => {
		h.state.selectedGroupFilter = 'Work';
		const e = press(key, { altKey: true });
		expect(commands).toEqual(['delete']);
		expect(e.defaultPrevented).toBe(true);
	});

	it('Escape is passed to the page', () => {
		press('Escape');
		expect(commands).toEqual(['escape']);
	});
});

describe('saving', () => {
	it('Cmd/Ctrl+Enter saves while typing in the form', () => {
		focusInput();
		const e = press('Enter', { metaKey: true });
		press('Enter', { ctrlKey: true });
		expect(commands).toEqual(['save', 'save']);
		expect(e.defaultPrevented).toBe(true);
	});

	// The form keeps the shortcut working after the user clicks away from a field (a select
	// that closed, the photo, empty space): the modal promises ⌘ Enter saves the contact.
	it('Cmd/Ctrl+Enter saves when focus has left the fields', () => {
		press('Enter', { metaKey: true });
		expect(commands).toEqual(['save']);
	});
});

describe('go-to chords', () => {
	it.each([
		['c', '/contacts'],
		['i', '/mail'],
		['a', '/calendar']
	])('g then %s goes to %s', (key, path) => {
		press('g');
		press(key);
		expect(h.goto).toHaveBeenCalledWith(path);
		// The second key is consumed by the chord, not run as its own shortcut.
		expect(commands).toEqual([]);
	});

	it('an unknown second key ends the chord without doing anything', () => {
		press('g');
		press('z');
		press('a');
		expect(h.goto).not.toHaveBeenCalled();
		expect(commands).toEqual(['select-all']);
	});

	it('the chord expires after a second', () => {
		vi.useFakeTimers();
		press('g');
		vi.advanceTimersByTime(1001);
		press('a');
		expect(h.goto).not.toHaveBeenCalled();
		expect(commands).toEqual(['select-all']);
	});
});

describe('other keys', () => {
	it('/ focuses the search box', () => {
		const search = document.createElement('input');
		search.id = 'search-input';
		document.body.appendChild(search);

		const e = press('/');
		expect(document.activeElement).toBe(search);
		expect(e.defaultPrevented).toBe(true);
	});

	it('? toggles the shortcuts list', () => {
		press('?');
		expect(modalToggles).toBe(1);
	});

	it('stays out of the way while typing', () => {
		focusInput();
		h.state.selectedContactId = 'c-1';
		press('j');
		press('#');
		press('Escape');
		expect(h.state.selectedContactId).toBe('c-1');
		expect(commands).toEqual([]);
	});

	it("stays out of the way while the app's own dropdown or an editable area has the focus", () => {
		const dropdown = document.createElement('button');
		dropdown.setAttribute('role', 'combobox');
		document.body.appendChild(dropdown);
		dropdown.focus();
		press('x');

		const editor = document.createElement('div');
		editor.tabIndex = 0;
		Object.defineProperty(editor, 'isContentEditable', { value: true });
		document.body.appendChild(editor);
		editor.focus();
		press('x');

		expect(commands).toEqual([]);
	});

	it('ignores keys pressed with Ctrl or Cmd, which belong to the browser', () => {
		press('a', { metaKey: true });
		press('n', { ctrlKey: true });
		expect(commands).toEqual([]);
		expect(h.state.selectedContactId).toBeNull();
	});

	it('stops listening once destroyed', () => {
		destroyContactsShortcuts();
		press('x');
		expect(commands).toEqual([]);
	});
});

// The shortcuts modal is the user's only documentation. Each key combination it lists has to
// be one the handler actually acts on.
describe('the shortcuts list', () => {
	const MOD: Record<string, keyof KeyboardEventInit> = { '⌘': 'metaKey', '⌥': 'altKey' };
	const KEY: Record<string, string> = { Esc: 'Escape' };

	const advertised = contactsShortcutGroups
		.filter((g) => g.title !== 'Go to' && g.title !== 'Drag & Drop')
		.flatMap((g) => g.shortcuts);

	it.each(advertised.map((s) => [s.keys.join('+'), s] as const))('%s does something', (_, s) => {
		// The middle row, so both j and k have somewhere to go.
		h.state.selectedContactId = 'c-2';
		const mods: KeyboardEventInit = {};
		let key = '';
		for (const k of s.keys) {
			if (MOD[k]) (mods as Record<string, boolean>)[MOD[k]] = true;
			else key = KEY[k] ?? k;
		}
		const before = h.state.selectedContactId;
		const search = document.createElement('input');
		search.id = 'search-input';
		document.body.appendChild(search);

		press(key, mods);

		const acted =
			commands.length > 0 ||
			modalToggles > 0 ||
			h.toggleFavorite.mock.calls.length > 0 ||
			h.state.selectedContactId !== before ||
			document.activeElement === search;
		expect(acted).toBe(true);
	});
});

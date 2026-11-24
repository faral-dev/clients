// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ requestNewEvent: vi.fn() }));

vi.mock('$app/env', () => ({ browser: true }));
vi.mock('$lib/stores/calendar.svelte.js', () => ({
	calendar: { requestNewEvent: h.requestNewEvent }
}));

import {
	calendarShortcutGroups,
	destroyCalendarShortcuts,
	initCalendarShortcuts
} from './calendarShortcuts.svelte.js';

let commands: Record<string, unknown>[] = [];
let modalToggles = 0;
const onCommand = (e: Event) => commands.push((e as CustomEvent).detail);
const onModal = () => modalToggles++;

function press(key: string, mods: KeyboardEventInit = {}) {
	window.dispatchEvent(new KeyboardEvent('keydown', { key, ...mods }));
}

beforeEach(() => {
	commands = [];
	modalToggles = 0;
	h.requestNewEvent.mockClear();
	window.addEventListener('calendar-command', onCommand);
	window.addEventListener('toggle-shortcuts-modal', onModal);
	initCalendarShortcuts();
});

afterEach(() => {
	destroyCalendarShortcuts();
	window.removeEventListener('calendar-command', onCommand);
	window.removeEventListener('toggle-shortcuts-modal', onModal);
	document.body.innerHTML = '';
});

// Every key the shortcuts modal advertises, and what the calendar page must be told.
describe('calendar shortcuts', () => {
	it.each([
		['t', { command: 'today' }],
		['j', { command: 'move-period', delta: 1 }],
		['n', { command: 'move-period', delta: 1 }],
		['k', { command: 'move-period', delta: -1 }],
		['p', { command: 'move-period', delta: -1 }],
		['d', { command: 'set-view', mode: 'day' }],
		['x', { command: 'set-view', mode: '3day' }],
		['w', { command: 'set-view', mode: 'week' }],
		['m', { command: 'set-view', mode: 'month' }],
		['Escape', { command: 'escape' }]
	])('%s sends %o', (key, detail) => {
		press(key);
		expect(commands).toEqual([detail]);
	});

	it('c opens a new event', () => {
		press('c');
		expect(h.requestNewEvent).toHaveBeenCalledTimes(1);
		expect(commands).toEqual([]);
	});

	it('? toggles the shortcuts list', () => {
		press('?');
		expect(modalToggles).toBe(1);
	});

	it('every advertised key does something', () => {
		const advertised = calendarShortcutGroups
			.flatMap((g) => g.shortcuts)
			.map((s) => (s.keys[0] === 'Esc' ? 'Escape' : s.keys[0]));
		for (const key of advertised) {
			commands = [];
			modalToggles = 0;
			h.requestNewEvent.mockClear();
			press(key);
			const acted = commands.length + modalToggles + h.requestNewEvent.mock.calls.length;
			expect(acted, `key ${key}`).toBe(1);
		}
	});

	// The browser's own shortcuts (Cmd+T new tab, Cmd+W close tab, Ctrl+D bookmark) must not
	// also switch the calendar view.
	it.each(['ctrlKey', 'metaKey', 'altKey'] as const)('ignores keys pressed with %s', (mod) => {
		press('w', { [mod]: true });
		press('c', { [mod]: true });
		expect(commands).toEqual([]);
		expect(h.requestNewEvent).not.toHaveBeenCalled();
	});

	it.each(['input', 'textarea', 'select'])('stays out of the way while typing in a %s', (tag) => {
		const el = document.createElement(tag);
		document.body.appendChild(el);
		el.focus();

		press('m');
		press('Escape');
		expect(commands).toEqual([]);
	});

	it("stays out of the way while the app's own dropdown has focus", () => {
		const el = document.createElement('button');
		el.setAttribute('role', 'combobox');
		document.body.appendChild(el);
		el.focus();
		press('m');
		expect(commands).toEqual([]);
	});

	it('stays out of the way in an editable region', () => {
		const el = document.createElement('div');
		el.contentEditable = 'true';
		// jsdom does not implement isContentEditable.
		Object.defineProperty(el, 'isContentEditable', { value: true });
		el.tabIndex = 0;
		document.body.appendChild(el);
		el.focus();

		press('t');
		expect(commands).toEqual([]);
	});

	it('stops listening once destroyed', () => {
		destroyCalendarShortcuts();
		press('t');
		expect(commands).toEqual([]);
	});
});

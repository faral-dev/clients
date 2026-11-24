import { browser } from '$app/env';
import { calendar } from '$lib/stores/calendar.svelte.js';

function isInputFocused(): boolean {
	const el = document.activeElement;
	if (!el) return false;
	const tag = el.tagName.toLowerCase();
	if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
	// The app's own dropdown (@faral/ui Select): typed letters move through its options.
	if (el.getAttribute('role') === 'combobox') return true;
	if ((el as HTMLElement).isContentEditable) return true;
	return false;
}

function dispatch(command: string, detail?: Record<string, unknown>) {
	window.dispatchEvent(new CustomEvent('calendar-command', { detail: { command, ...detail } }));
}

function handleKeydown(e: KeyboardEvent) {
	if (isInputFocused()) return;

	if (e.key === 'Escape') {
		dispatch('escape');
		return;
	}

	if (e.ctrlKey || e.metaKey || e.altKey) return;

	const key = e.key;

	switch (key) {
		case 'c':
			calendar.requestNewEvent();
			break;
		case 't':
			dispatch('today');
			break;
		case 'd':
			dispatch('set-view', { mode: 'day' });
			break;
		case 'w':
			dispatch('set-view', { mode: 'week' });
			break;
		case 'm':
			dispatch('set-view', { mode: 'month' });
			break;
		case 'x':
			dispatch('set-view', { mode: '3day' });
			break;
		case 'j':
		case 'n':
			dispatch('move-period', { delta: 1 });
			break;
		case 'k':
		case 'p':
			dispatch('move-period', { delta: -1 });
			break;
		case '?':
			window.dispatchEvent(new CustomEvent('toggle-shortcuts-modal'));
			break;
	}
}

export function initCalendarShortcuts() {
	if (browser) {
		window.addEventListener('keydown', handleKeydown);
	}
}

export function destroyCalendarShortcuts() {
	if (browser) {
		window.removeEventListener('keydown', handleKeydown);
	}
}

export const calendarShortcutGroups = [
	{
		title: 'Navigation',
		shortcuts: [
			{ keys: ['t'], desc: 'Go to today' },
			{ keys: ['j'], desc: 'Next period' },
			{ keys: ['k'], desc: 'Previous period' },
			{ keys: ['Esc'], desc: 'Close popup' }
		]
	},
	{
		title: 'Views',
		shortcuts: [
			{ keys: ['d'], desc: 'Day view' },
			{ keys: ['x'], desc: '3 Day view' },
			{ keys: ['w'], desc: 'Week view' },
			{ keys: ['m'], desc: 'Month view' }
		]
	},
	{
		title: 'Actions',
		shortcuts: [
			{ keys: ['c'], desc: 'New event' },
			{ keys: ['?'], desc: 'Shortcuts' }
		]
	}
];

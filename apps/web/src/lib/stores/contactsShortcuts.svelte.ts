import { browser } from '$app/env';
import { goto } from '$app/navigation';
import { contacts } from '$lib/stores/contacts.svelte.js';

let gPending = false;
let gTimeout: ReturnType<typeof setTimeout> | null = null;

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

function dispatch(command: string) {
	window.dispatchEvent(new CustomEvent('contact-command', { detail: { command } }));
}

function scrollToSelected() {
	const id = contacts.selectedContactId;
	if (!id) return;
	const el = document.querySelector(`[data-contact-id="${id}"]`);
	el?.scrollIntoView({ block: 'nearest' });
}

function selectByOffset(delta: number) {
	const list = contacts.filteredContacts;
	if (list.length === 0) return;
	const currentId = contacts.selectedContactId;
	const idx = currentId ? list.findIndex((c) => c.id === currentId) : -1;
	const next = Math.max(0, Math.min(list.length - 1, idx + delta));
	contacts.selectContact(list[next].id);
	// scroll after DOM updates
	requestAnimationFrame(scrollToSelected);
}

function handleKeydown(e: KeyboardEvent) {
	// Ctrl/Cmd+Enter — save the contact being edited. It has to work from inside a field and
	// from anywhere else on the form; the page ignores it when no form is open.
	if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
		dispatch('save');
		e.preventDefault();
		return;
	}

	if (isInputFocused()) return;

	// Escape — context-dependent
	if (e.key === 'Escape') {
		dispatch('escape');
		return;
	}

	// "g" prefix chord handling
	if (gPending) {
		gPending = false;
		if (gTimeout) clearTimeout(gTimeout);
		gTimeout = null;

		switch (e.key) {
			case 'c':
				goto('/contacts');
				return;
			case 'i':
				goto('/mail');
				return;
			case 'a':
				goto('/calendar');
				return;
		}
		return;
	}

	// Alt+Delete/Backspace — always permanently delete
	if (e.altKey && (e.key === 'Delete' || e.key === 'Backspace')) {
		e.preventDefault();
		dispatch('delete');
		return;
	}

	if (e.ctrlKey || e.metaKey || e.altKey) return;

	switch (e.key) {
		case 'j':
		case 'ArrowDown':
			e.preventDefault();
			selectByOffset(1);
			break;

		case 'k':
		case 'ArrowUp':
			e.preventDefault();
			selectByOffset(-1);
			break;

		case 'Enter':
			// Open selected contact detail (already selected, just ensure it shows)
			if (contacts.selectedContactId && contacts.selectedContactId !== '__new__') {
				dispatch('open');
			}
			break;

		case 'x':
			dispatch('toggle-check');
			break;

		case 'a':
			e.preventDefault();
			dispatch('select-all');
			break;

		case 'n':
			contacts.selectContact('__new__');
			break;

		case 'e':
			if (contacts.selectedContact) {
				dispatch('edit');
			}
			break;

		case 's':
			if (contacts.selectedContactId && contacts.selectedContactId !== '__new__') {
				contacts.toggleFavorite(contacts.selectedContactId);
			}
			break;

		case 'Delete':
		case '#': {
			const group = contacts.selectedGroupFilter;
			if (group !== 'all' && group !== 'favorites') {
				dispatch('remove-from-group');
			} else {
				dispatch('delete');
			}
			break;
		}

		case 'g':
			gPending = true;
			gTimeout = setTimeout(() => {
				gPending = false;
			}, 1000);
			break;

		case '/':
			e.preventDefault();
			document.getElementById('search-input')?.focus();
			break;

		case '?':
			window.dispatchEvent(new CustomEvent('toggle-shortcuts-modal'));
			break;
	}
}

export function initContactsShortcuts() {
	if (browser) {
		window.addEventListener('keydown', handleKeydown);
	}
}

export function destroyContactsShortcuts() {
	if (browser) {
		window.removeEventListener('keydown', handleKeydown);
		if (gTimeout) clearTimeout(gTimeout);
		gPending = false;
	}
}

export const contactsShortcutGroups = [
	{
		title: 'Navigation',
		shortcuts: [
			{ keys: ['j'], desc: 'Next contact' },
			{ keys: ['k'], desc: 'Previous contact' },
			{ keys: ['Enter'], desc: 'Open contact' },
			{ keys: ['x'], desc: 'Toggle select' },
			{ keys: ['a'], desc: 'Select all' },
			{ keys: ['Esc'], desc: 'Close / deselect' },
			{ keys: ['/'], desc: 'Search' }
		]
	},
	{
		title: 'Go to',
		shortcuts: [
			{ keys: ['g', 'c'], desc: 'Go to Contacts' },
			{ keys: ['g', 'i'], desc: 'Go to Inbox' },
			{ keys: ['g', 'a'], desc: 'Go to Calendar' }
		]
	},
	{
		title: 'Actions',
		shortcuts: [
			{ keys: ['n'], desc: 'New contact' },
			{ keys: ['e'], desc: 'Edit contact' },
			{ keys: ['\u2318', 'Enter'], desc: 'Save contact' },
			{ keys: ['s'], desc: 'Toggle favorite' },
			{ keys: ['#'], desc: 'Delete / remove from group' },
			{ keys: ['\u2325', 'Delete'], desc: 'Delete permanently' },
			{ keys: ['?'], desc: 'Shortcuts' }
		]
	},
	{
		title: 'Drag & Drop',
		shortcuts: [
			{ keys: ['Drag'], desc: 'Move to group' },
			{ keys: ['\u2325', 'Drag'], desc: 'Copy to group (keep in source)' }
		]
	}
];

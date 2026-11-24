import { browser } from '$app/env';
import { driveStore } from '$lib/stores/drive.svelte.js';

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
	window.dispatchEvent(new CustomEvent('drive-command', { detail: { command } }));
}

function scrollToFocused() {
	const id = driveStore.focusedFileId;
	if (!id) return;
	const el = document.querySelector(`[data-file-id="${id}"]`);
	el?.scrollIntoView({ block: 'nearest' });
}

function focusByOffset(delta: number) {
	const list = driveStore.items;
	if (list.length === 0) return;
	const currentId = driveStore.focusedFileId;
	const idx = currentId ? list.findIndex((i) => i.id === currentId) : -1;
	const next = Math.max(0, Math.min(list.length - 1, idx + delta));
	driveStore.focusFile(list[next].id);
	requestAnimationFrame(scrollToFocused);
}

function handleKeydown(e: KeyboardEvent) {
	if (isInputFocused()) return;

	// "g" prefix chord handling
	if (gPending) {
		gPending = false;
		if (gTimeout) clearTimeout(gTimeout);
		gTimeout = null;

		switch (e.key) {
			case 'd':
				driveStore.setActiveNav('my-drive');
				void driveStore.navigateToFolder(null);
				return;
			case 'r':
				driveStore.setActiveNav('recent');
				void driveStore.loadRecent();
				return;
			case 'f':
				driveStore.setActiveNav('favorites');
				void driveStore.loadFavorites();
				return;
			case 't':
				driveStore.setActiveNav('trash');
				void driveStore.loadFolder();
				return;
		}
		return;
	}

	// Ctrl/Cmd+A — select all
	if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
		e.preventDefault();
		driveStore.selectAll();
		return;
	}

	if (e.ctrlKey || e.metaKey || e.altKey) return;

	switch (e.key) {
		case 'j':
		case 'ArrowDown':
			e.preventDefault();
			focusByOffset(1);
			break;

		case 'k':
		case 'ArrowUp':
			e.preventDefault();
			focusByOffset(-1);
			break;

		case 'Enter': {
			const id = driveStore.focusedFileId;
			if (!id) break;
			const item = driveStore.items.find((i) => i.id === id);
			if (!item) break;
			if (item.is_folder) {
				// Folder — navigate into it
				void driveStore.navigateToFolder(item.id, item.name);
			} else {
				// File — dispatch open
				dispatch('open');
			}
			break;
		}

		case 'Backspace':
			e.preventDefault();
			if (driveStore.breadcrumbs.length > 0) {
				const parent = driveStore.breadcrumbs[driveStore.breadcrumbs.length - 2];
				void driveStore.navigateToFolder(parent?.id ?? null, parent?.name);
			} else if (driveStore.currentFolderId) {
				void driveStore.navigateToFolder(null);
			}
			break;

		case 'Escape':
			driveStore.clearSelection();
			driveStore.focusFile(null);
			break;

		case 'x': {
			const fid = driveStore.focusedFileId;
			if (fid) driveStore.toggleSelect(fid);
			break;
		}

		case 'n':
			dispatch('new-folder');
			break;

		case 'u':
			dispatch('upload');
			break;

		case 'Delete':
		case '#':
			dispatch('trash');
			break;

		case 'r': {
			const rid = driveStore.focusedFileId;
			if (rid) dispatch('rename');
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
			dispatch('focus-search');
			break;

		case '?':
			window.dispatchEvent(new CustomEvent('toggle-shortcuts-modal'));
			break;
	}
}

export function initDriveShortcuts() {
	if (browser) {
		window.addEventListener('keydown', handleKeydown);
	}
}

export function destroyDriveShortcuts() {
	if (browser) {
		window.removeEventListener('keydown', handleKeydown);
		if (gTimeout) clearTimeout(gTimeout);
		gPending = false;
	}
}

export const driveShortcutGroups = [
	{
		title: 'Navigation',
		shortcuts: [
			{ keys: ['j', '\u2193'], desc: 'Focus next item' },
			{ keys: ['k', '\u2191'], desc: 'Focus previous item' },
			{ keys: ['Enter'], desc: 'Open folder / file' },
			{ keys: ['Backspace'], desc: 'Parent folder' },
			{ keys: ['Esc'], desc: 'Clear selection' },
			{ keys: ['/'], desc: 'Search' }
		]
	},
	{
		title: 'Go to',
		shortcuts: [
			{ keys: ['g', 'd'], desc: 'Go to My Drive' },
			{ keys: ['g', 'r'], desc: 'Go to Recent' },
			{ keys: ['g', 'f'], desc: 'Go to Favorites' },
			{ keys: ['g', 't'], desc: 'Go to Trash' }
		]
	},
	{
		title: 'Actions',
		shortcuts: [
			{ keys: ['n'], desc: 'New folder' },
			{ keys: ['u'], desc: 'Upload file' },
			{ keys: ['x'], desc: 'Toggle select focused item' },
			{ keys: ['\u2318', 'A'], desc: 'Select all' },
			{ keys: ['#'], desc: 'Trash selected' },
			{ keys: ['r'], desc: 'Rename focused item' },
			{ keys: ['?'], desc: 'Shortcuts' }
		]
	}
];

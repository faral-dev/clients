import { browser } from '$app/env';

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

// --- Docs overview (list page) shortcuts ---

function handleOverviewKeydown(e: KeyboardEvent) {
	if (isInputFocused()) return;

	if (e.key === '?') {
		window.dispatchEvent(new CustomEvent('toggle-shortcuts-modal'));
		return;
	}
}

export function initDocsShortcuts() {
	if (browser) window.addEventListener('keydown', handleOverviewKeydown);
}

export function destroyDocsShortcuts() {
	if (browser) window.removeEventListener('keydown', handleOverviewKeydown);
}

export const docsShortcutGroups = [
	{
		title: 'Documents',
		shortcuts: [{ keys: ['?'], desc: 'Show shortcuts' }]
	}
];

// --- Docs editor shortcuts ---

function isEditorFocused(): boolean {
	const el = document.activeElement;
	if (!el) return false;
	return (el as HTMLElement).isContentEditable;
}

function dispatch(command: string) {
	window.dispatchEvent(new CustomEvent('docs-command', { detail: { command } }));
}

function handleEditorKeydown(e: KeyboardEvent) {
	const mod = e.metaKey || e.ctrlKey;

	// Cmd/Ctrl+Shift combos — work even when editor is focused
	if (mod && e.shiftKey) {
		switch (e.key.toUpperCase()) {
			case 'O':
				e.preventDefault();
				dispatch('toggle-outline');
				return;
			case 'H':
				e.preventDefault();
				dispatch('toggle-versions');
				return;
		}
	}

	// ? only when editor is NOT focused
	if (!isEditorFocused() && e.key === '?') {
		window.dispatchEvent(new CustomEvent('toggle-shortcuts-modal'));
		return;
	}
}

export function initDocsEditorShortcuts() {
	if (browser) window.addEventListener('keydown', handleEditorKeydown);
}

export function destroyDocsEditorShortcuts() {
	if (browser) window.removeEventListener('keydown', handleEditorKeydown);
}

const isMac = browser && navigator.platform.includes('Mac');
const mod = isMac ? '⌘' : 'Ctrl';
const shift = isMac ? '⇧' : 'Shift';

export const docsEditorShortcutGroups = [
	{
		title: 'Editing',
		shortcuts: [
			{ keys: [`${mod}+B`], desc: 'Bold' },
			{ keys: [`${mod}+I`], desc: 'Italic' },
			{ keys: [`${mod}+U`], desc: 'Underline' },
			{ keys: [`${mod}+${shift}+X`], desc: 'Strikethrough' },
			{ keys: [`${mod}+E`], desc: 'Code' },
			{ keys: [`${mod}+Z`], desc: 'Undo' },
			{ keys: [`${mod}+${shift}+Z`], desc: 'Redo' },
			{ keys: [`${mod}+A`], desc: 'Select all' }
		]
	},
	{
		title: 'Formatting',
		shortcuts: [
			{ keys: [`${mod}+${shift}+1`], desc: 'Heading 1' },
			{ keys: [`${mod}+${shift}+2`], desc: 'Heading 2' },
			{ keys: [`${mod}+${shift}+3`], desc: 'Heading 3' },
			{ keys: [`${mod}+${shift}+8`], desc: 'Bullet list' },
			{ keys: [`${mod}+${shift}+7`], desc: 'Numbered list' },
			{ keys: [`${mod}+\\`], desc: 'Clear formatting' }
		]
	},
	{
		title: 'Document',
		shortcuts: [
			{ keys: [`${mod}+S`], desc: 'Save version' },
			{ keys: [`${mod}+P`], desc: 'Print' },
			{ keys: [`${mod}+Enter`], desc: 'Page break' },
			{ keys: [`${mod}+=`], desc: 'Zoom in' },
			{ keys: [`${mod}+-`], desc: 'Zoom out' },
			{ keys: [`${mod}+0`], desc: 'Reset zoom' },
			{ keys: [`${mod}+${shift}+O`], desc: 'Toggle outline' },
			{ keys: [`${mod}+${shift}+H`], desc: 'Version history' },
			{ keys: ['?'], desc: 'Shortcuts' }
		]
	}
];

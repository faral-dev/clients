import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const h = vi.hoisted(() => ({
	purge: vi.fn(async (_id: string) => ({})),
	empty: vi.fn(async () => ({})),
	purgeVault: vi.fn(async () => {})
}));
vi.mock('$lib/api/drive.js', () => ({
	listTrash: async () => [
		{ id: 'f1', name: 'Budget.xlsx', is_folder: false, mime_type: 'text/plain' },
		{ id: 'f2', name: 'Notes.txt', is_folder: false, mime_type: 'text/plain' }
	],
	listVaultTrash: async () => ({ files: [] }),
	purgeTrashItem: h.purge,
	emptyTrash: h.empty,
	shownSize: () => 0
}));
vi.mock('$lib/stores/drive.svelte.js', () => ({
	driveStore: { purgeVaultFile: h.purgeVault, restoreItem: vi.fn(), restoreVaultFile: vi.fn() }
}));
vi.mock('$lib/stores/toast.svelte.js', () => ({
	toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() }
}));

import TrashView from './TrashView.svelte';

let component: ReturnType<typeof mount>;

beforeEach(() => {
	vi.clearAllMocks();
	HTMLDialogElement.prototype.showModal = function () {
		this.setAttribute('open', '');
	};
	HTMLDialogElement.prototype.close = function () {
		this.removeAttribute('open');
	};
});
afterEach(async () => {
	await unmount(component);
	document.body.innerHTML = '';
});

const dialog = () => document.querySelector('dialog');
const dialogButton = (name: string) =>
	[...document.querySelectorAll('dialog button')].find(
		(b) => b.textContent?.trim() === name
	) as HTMLButtonElement;

async function mounted() {
	component = mount(TrashView, { target: document.body });
	await vi.waitFor(() => expect(document.body.textContent).toContain('Budget.xlsx'));
}

function press(key: string, init: KeyboardEventInit = {}) {
	window.dispatchEvent(
		new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
	);
	flushSync();
}

it('Backspace on a selection asks first, names the files, and deletes nothing until confirmed', async () => {
	await mounted();
	press('a', { ctrlKey: true });
	press('Backspace');

	expect(h.purge).not.toHaveBeenCalled();
	expect(dialog()?.textContent).toContain('Budget.xlsx');
	expect(dialog()?.textContent).toContain('Notes.txt');
	expect(dialog()?.textContent).toContain('cannot be undone');

	dialogButton('Delete forever').click();
	await vi.waitFor(() => expect(h.purge).toHaveBeenCalledTimes(2));
	expect(h.purge.mock.calls.map((c) => c[0]).sort()).toEqual(['f1', 'f2']);
});

it('cancelling keeps every file', async () => {
	await mounted();
	press('a', { ctrlKey: true });
	press('Delete');
	expect(dialog()).not.toBeNull();

	dialogButton('Cancel').click();
	flushSync();
	await new Promise((r) => setTimeout(r, 10));
	expect(h.purge).not.toHaveBeenCalled();
	expect(dialog()).toBeNull();
});

it('emptying the trash asks first', async () => {
	await mounted();
	const empty = [...document.querySelectorAll('button')].find((b) =>
		/empty trash/i.test(b.textContent ?? '')
	) as HTMLButtonElement;
	empty.click();
	flushSync();
	expect(h.empty).not.toHaveBeenCalled();
	expect(dialog()?.textContent).toContain('Everything in the trash');
	dialogButton('Delete forever').click();
	await vi.waitFor(() => expect(h.empty).toHaveBeenCalledOnce());
});

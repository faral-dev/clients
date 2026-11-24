import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount, unmount } from 'svelte';
const h = vi.hoisted(() => ({ open: vi.fn(), fetch: vi.fn(), create: vi.fn(), window: vi.fn() }));
vi.mock('./open-spreadsheet.js', async (original) => ({
	...(await original<typeof import('./open-spreadsheet.js')>()),
	openDriveSpreadsheet: h.open
}));
vi.mock('$lib/stores/drive.svelte.js', () => ({
	driveStore: {
		selectedIds: new Set(),
		favorites: [],
		focusedFileId: null,
		fetchDecryptedFile: h.fetch
	}
}));
vi.mock('$lib/stores/docs.svelte.js', () => ({ docsStore: {} }));
vi.mock('$lib/stores/toast.svelte.js', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('$lib/api/docs.js', () => ({ createDocument: h.create }));
vi.mock('$lib/utils/platform.js', () => ({ openWindow: h.window }));
vi.mock('$lib/components/MoveToFolderDialog.svelte', () => ({ default: () => {} }));
import FileRow from './FileRow.svelte';
import FileCard from './FileCard.svelte';
let component: ReturnType<typeof mount>;
beforeEach(() => {
	vi.clearAllMocks();
	h.create.mockResolvedValue({ id: 'word' });
});
afterEach(async () => {
	await unmount(component);
	document.body.innerHTML = '';
});
it.each([
	['list', FileRow],
	['grid', FileCard]
] as const)(
	'%s view opens XLSX in Faral instead of the generic file viewer',
	async (_, Component) => {
		const item = { id: 'file', name: 'Budget.XLSX', isFolder: false };
		component = mount(Component, { target: document.body, props: { item } });
		document
			.querySelector('[role="button"]')!
			.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
		expect(h.open).toHaveBeenCalledWith(item);
		expect(h.fetch).not.toHaveBeenCalled();
		expect(h.create).not.toHaveBeenCalled();
	}
);
it.each([
	['list', FileRow],
	['grid', FileCard]
] as const)('%s view retains the Word conversion path', async (_, Component) => {
	component = mount(Component, {
		target: document.body,
		props: { item: { id: 'file', name: 'Notes.docx', isFolder: false } }
	});
	document
		.querySelector('[role="button"]')!
		.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
	await vi.waitFor(() =>
		expect(h.window).toHaveBeenCalledWith('/docs/word?import=file', { title: 'Notes' })
	);
	expect(h.open).not.toHaveBeenCalled();
});

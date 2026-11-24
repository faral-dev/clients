// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { utils, write } from 'xlsx';
const h = vi.hoisted(() => ({ fetch: vi.fn(), create: vi.fn(), open: vi.fn(), error: vi.fn() }));
vi.mock('$lib/stores/drive.svelte.js', () => ({ driveStore: { fetchDecryptedFile: h.fetch } }));
vi.mock('$lib/stores/docs.svelte.js', () => ({ docsStore: { createDocument: h.create } }));
vi.mock('$lib/stores/toast.svelte.js', () => ({ toast: { error: h.error } }));
vi.mock('$lib/utils/platform.js', () => ({ openWindow: h.open }));
import { isSpreadsheetFile, openDriveSpreadsheet } from './open-spreadsheet.js';
beforeEach(() => {
	vi.resetAllMocks();
	h.create.mockResolvedValue({ id: 'sheet-id' });
});
it.each(['budget.xlsx', 'Budget.XLSX', 'budget.xls'])('recognises %s', (name) =>
	expect(isSpreadsheetFile(name)).toBe(true)
);
it('recognises MIME types without misrouting documents', () => {
	expect(
		isSpreadsheetFile('budget', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
	).toBe(true);
	expect(isSpreadsheetFile('budget', 'application/vnd.ms-excel')).toBe(true);
	expect(isSpreadsheetFile('notes.docx')).toBe(false);
	expect(isSpreadsheetFile('budget.fxls')).toBe(false);
});
it('decrypts and imports before creating through the encrypted document store, then opens the saved sheet', async () => {
	const book = utils.book_new();
	utils.book_append_sheet(book, utils.aoa_to_sheet([['Hello', 42]]), 'Data');
	h.fetch.mockResolvedValue({
		arrayBuffer: async () => write(book, { type: 'array', bookType: 'xlsx' })
	});
	await openDriveSpreadsheet({ id: 'uploaded', name: 'Budget.XLSX' });
	expect(h.fetch).toHaveBeenCalledWith('uploaded', 'application/octet-stream');
	expect(h.create).toHaveBeenCalledWith(
		'Budget',
		false,
		'spreadsheet',
		expect.objectContaining({ type: 'spreadsheet' })
	);
	expect(h.create.mock.calls[0][3].sheets[0].cells.B1.v).toBe(42);
	expect(h.open).toHaveBeenCalledWith('/docs/sheet-id', { title: 'Budget' });
});
it('does not create or open a blank document when decryption fails', async () => {
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	h.fetch.mockRejectedValue(new Error('decryption failed'));
	await openDriveSpreadsheet({ id: 'uploaded', name: 'Budget.xlsx' });
	expect(h.create).not.toHaveBeenCalled();
	expect(h.open).not.toHaveBeenCalled();
	expect(h.error).toHaveBeenCalled();
	log.mockRestore();
});
it('does not open an editor when encrypted creation fails', async () => {
	const book = utils.book_new();
	utils.book_append_sheet(book, utils.aoa_to_sheet([[1]]), 'Data');
	h.fetch.mockResolvedValue({
		arrayBuffer: async () => write(book, { type: 'array', bookType: 'xlsx' })
	});
	h.create.mockResolvedValue(null);
	await openDriveSpreadsheet({ id: 'uploaded', name: 'Budget.xlsx' });
	expect(h.open).not.toHaveBeenCalled();
});
it('does not create a document for a corrupt workbook', async () => {
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	h.fetch.mockResolvedValue({ arrayBuffer: async () => new Uint8Array([0x50, 0x4b, 3, 4]).buffer });
	await openDriveSpreadsheet({ id: 'uploaded', name: 'broken.xlsx' });
	expect(h.create).not.toHaveBeenCalled();
	expect(h.open).not.toHaveBeenCalled();
	expect(h.error).toHaveBeenCalled();
	log.mockRestore();
});

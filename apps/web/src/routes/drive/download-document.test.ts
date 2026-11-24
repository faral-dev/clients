import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	saveFile: vi.fn(),
	info: vi.fn(),
	error: vi.fn(),
	exportDocumentFile: vi.fn()
}));
vi.mock('$lib/utils/platform.js', () => ({ saveFile: h.saveFile }));
vi.mock('$lib/stores/toast.svelte.js', () => ({ toast: { info: h.info, error: h.error } }));
vi.mock('../docs/[id]/export-document.js', () => ({
	exportDocumentFile: h.exportDocumentFile,
	docxFileName: (name: string) => name.replace(/\.fdoc$/, '') + '.docx'
}));

import { downloadFaralFile } from './download-document.js';

beforeEach(() => {
	vi.clearAllMocks();
	globalThis.URL.createObjectURL = vi.fn(() => 'blob:x');
	globalThis.URL.revokeObjectURL = vi.fn();
	h.exportDocumentFile.mockResolvedValue({ blob: new Blob(['docx']), missingImages: 0 });
});

describe('downloadFaralFile', () => {
	it('saves a Faral document as a Word file', async () => {
		expect(
			await downloadFaralFile({
				id: 'f1',
				name: 'Plan.fdoc',
				mimeType: 'application/vnd.faral.doc'
			})
		).toBe(true);
		expect(h.exportDocumentFile).toHaveBeenCalledWith('f1');
		expect(h.saveFile).toHaveBeenCalledWith('blob:x', 'Plan.docx');
		expect(h.error).not.toHaveBeenCalled();
	});

	it('says how many images the Word file lacks', async () => {
		h.exportDocumentFile.mockResolvedValue({ blob: new Blob(['docx']), missingImages: 2 });
		await downloadFaralFile({ id: 'f1', name: 'Plan.fdoc' });
		expect(h.saveFile).toHaveBeenCalled();
		expect(h.error).toHaveBeenCalledWith('2 images could not be added to the Word file.');
	});

	it('says the document could not be downloaded, and saves nothing, when the export fails', async () => {
		h.exportDocumentFile.mockRejectedValue(new Error('decrypt'));
		vi.spyOn(console, 'error').mockImplementation(() => {});
		expect(await downloadFaralFile({ id: 'f1', name: 'Plan.fdoc' })).toBe(true);
		expect(h.saveFile).not.toHaveBeenCalled();
		expect(h.error).toHaveBeenCalledWith('The document could not be downloaded.');
	});

	it('points a spreadsheet to the export in its editor', async () => {
		expect(await downloadFaralFile({ id: 's1', name: 'Budget.fxls' })).toBe(true);
		expect(h.info).toHaveBeenCalled();
		expect(h.exportDocumentFile).not.toHaveBeenCalled();
	});

	it('leaves any other file to the normal download', async () => {
		expect(await downloadFaralFile({ id: 'p1', name: 'photo.png', mimeType: 'image/png' })).toBe(
			false
		);
		expect(await downloadFaralFile({ id: 'w1', name: 'Letter.docx' })).toBe(false);
		expect(h.exportDocumentFile).not.toHaveBeenCalled();
	});
});

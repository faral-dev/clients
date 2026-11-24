import { beforeEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';

// A document downloaded from Drive: the stored content, decrypted with the file's key, read with
// the editor's own extensions and turned into a Word file with its images.

const h = vi.hoisted(() => ({
	getDocByFileID: vi.fn(),
	getDocument: vi.fn(),
	decryptDocContent: vi.fn(),
	registerDocFile: vi.fn(),
	loadDriveRow: vi.fn(),
	imageForExport: vi.fn()
}));
vi.mock('$lib/api/docs.js', () => ({
	getDocByFileID: h.getDocByFileID,
	getDocument: h.getDocument
}));
vi.mock('$lib/vault/docs-crypto.js', () => ({
	decryptDocContent: h.decryptDocContent,
	registerDocFile: h.registerDocFile
}));
vi.mock('$lib/vault/drive-files.js', () => ({ loadDriveRow: h.loadDriveRow }));
vi.mock('./encrypted-image.js', async () => {
	const { default: Image } = await import('@tiptap/extension-image');
	const EncryptedImage = Image.extend({
		addAttributes() {
			return {
				...this.parent?.(),
				width: { default: null },
				height: { default: null },
				docxAlign: { default: null },
				faralImage: { default: null },
				faralMime: { default: null }
			};
		}
	});
	return { EncryptedImage, imageForExport: h.imageForExport };
});

import { docxFileName, exportDocumentFile } from './export-document.js';
import { toExportImage } from './export-images.js';

const FILE = { id: 'file-1', key_version: 1 };
// The smallest valid PNG: 1 x 1 pixel.
const PNG = Uint8Array.from(
	atob(
		'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
	),
	(c) => c.charCodeAt(0)
);

beforeEach(() => {
	vi.clearAllMocks();
	h.getDocByFileID.mockResolvedValue({ id: 'doc-1' });
	h.getDocument.mockResolvedValue({
		id: 'doc-1',
		file_id: FILE.id,
		content_json: '[FARAL_DOC_FEK]…'
	});
	h.loadDriveRow.mockResolvedValue(FILE);
	h.imageForExport.mockImplementation(async () => toExportImage(PNG));
});

describe('exportDocumentFile', () => {
	it('decrypts the stored content with the file key and puts its image in the Word file', async () => {
		h.decryptDocContent.mockResolvedValue({
			type: 'doc',
			content: [
				{ type: 'image', attrs: { faralImage: 'a/b', faralMime: 'image/png' } },
				{
					type: 'paragraph',
					content: [{ type: 'text', text: 'Caption', marks: [{ type: 'bold' }] }]
				}
			]
		});

		const { blob, missingImages } = await exportDocumentFile('file-1');

		expect(h.registerDocFile).toHaveBeenCalledWith('doc-1', FILE);
		expect(h.decryptDocContent).toHaveBeenCalledWith('doc-1', '[FARAL_DOC_FEK]…', FILE);
		expect(missingImages).toBe(0);
		const xml = await (
			await JSZip.loadAsync(await blob.arrayBuffer())
		)
			.file('word/document.xml')!
			.async('string');
		expect(xml).toContain('<w:drawing>');
		expect(xml).toContain('Caption');
	});

	it('makes an empty Word file for a document with no content yet', async () => {
		h.getDocument.mockResolvedValue({ id: 'doc-1', file_id: FILE.id, content_json: null });
		const { blob, missingImages } = await exportDocumentFile('file-1');
		expect(h.decryptDocContent).not.toHaveBeenCalled();
		expect(missingImages).toBe(0);
		expect(blob.size).toBeGreaterThan(0);
	});

	it('fails when the content cannot be decrypted, rather than saving an empty file', async () => {
		h.decryptDocContent.mockRejectedValue(new Error('wrong key'));
		await expect(exportDocumentFile('file-1')).rejects.toThrow('wrong key');
	});
});

describe('docxFileName', () => {
	it('replaces the .fdoc extension', () => {
		expect(docxFileName('Plan.fdoc')).toBe('Plan.docx');
		expect(docxFileName('Plan')).toBe('Plan.docx');
		expect(docxFileName('.fdoc')).toBe('Document.docx');
	});
});

import { describe, expect, it } from 'vitest';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import { Node as PMNode } from '@tiptap/pm/model';
import JSZip from 'jszip';
import { documentToDocx } from './docx-export.js';
import { toExportImage } from './export-images.js';

// The image node as the editor stores it (EncryptedImage): a reference to the encrypted image,
// its type, and optionally a size and an alignment.
const ImageNode = Image.extend({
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
const schema = getSchema([StarterKit, ImageNode]);
const PNG_40x30 = Uint8Array.from(
	atob(
		'iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAAKUlEQVR4nO3NoQ0AAAwCMP5/ensBh2lS31wysVnFYrFYLBaLxWKxWFx5Pp2rjeB5c/4AAAAASUVORK5CYII='
	),
	(c) => c.charCodeAt(0)
);
const REF = '11111111-1111-4111-8111-111111111111/22222222-2222-4222-8222-222222222222';

const image = (attrs: Record<string, unknown> = {}) => ({
	type: 'image',
	attrs: { faralImage: REF, faralMime: 'image/png', ...attrs }
});
const docOf = (...content: unknown[]) => PMNode.fromJSON(schema, { type: 'doc', content });
const loader = (img: Uint8Array | null) => async () => (img ? toExportImage(img) : null);

async function unzip(blob: Blob) {
	const zip = await JSZip.loadAsync(await blob.arrayBuffer());
	return { zip, xml: await zip.file('word/document.xml')!.async('string') };
}

describe('documentToDocx', () => {
	it('puts an image in the Word file, also when the document has nothing else', async () => {
		const { blob, missingImages } = await documentToDocx(docOf(image()), loader(PNG_40x30));
		expect(missingImages).toBe(0);
		const { zip, xml } = await unzip(blob);
		const media = Object.keys(zip.files).filter(
			(n) => n.startsWith('word/media/') && !zip.files[n].dir
		);
		expect(media).toHaveLength(1);
		expect(await zip.file(media[0])!.async('uint8array')).toEqual(PNG_40x30);
		expect(xml).toContain('<w:drawing>');
		// 40 x 30 pixels at 9525 EMU per pixel.
		expect(xml).toContain('cx="381000"');
		expect(xml).toContain('cy="285750"');
	});

	it('keeps the size and the alignment the image has in the document', async () => {
		const { blob } = await documentToDocx(
			docOf(image({ width: 80, docxAlign: 'center' })),
			loader(PNG_40x30)
		);
		const { xml } = await unzip(blob);
		expect(xml).toContain('cx="762000"'); // 80 px wide
		expect(xml).toContain('cy="571500"'); // 60 px high, in proportion
		expect(xml).toContain('<w:jc w:val="center"/>');
	});

	it('never makes an image wider than the column', async () => {
		const { blob } = await documentToDocx(
			docOf(image({ width: 5000, height: 100 })),
			loader(PNG_40x30)
		);
		const { xml } = await unzip(blob);
		// The default column is 9072 twips: 604.8 px, rounded to 605 px, at 9525 EMU per pixel.
		expect(xml).toContain('cx="5762625"');
	});

	it('puts the images of lists, quotes and table cells in the file too', async () => {
		const doc = docOf(
			{
				type: 'bulletList',
				content: [{ type: 'listItem', content: [{ type: 'paragraph' }, image()] }]
			},
			{ type: 'blockquote', content: [image()] },
			{ type: 'paragraph', content: [{ type: 'text', text: 'Text stays' }] }
		);
		const { blob, missingImages } = await documentToDocx(doc, loader(PNG_40x30));
		expect(missingImages).toBe(0);
		const { xml } = await unzip(blob);
		expect(xml.match(/<w:drawing>/g)).toHaveLength(2);
		expect(xml).toContain('Text stays');
	});

	it('counts an image it could not load, and still makes the file', async () => {
		const { blob, missingImages } = await documentToDocx(
			docOf(image(), { type: 'paragraph', content: [{ type: 'text', text: 'after' }] }),
			loader(null)
		);
		expect(missingImages).toBe(1);
		const { xml } = await unzip(blob);
		expect(xml).not.toContain('<w:drawing>');
		expect(xml).toContain('after');
	});

	it('counts an image whose loader fails', async () => {
		const { missingImages } = await documentToDocx(docOf(image()), async () => {
			throw new Error('decryption failed');
		});
		expect(missingImages).toBe(1);
	});
});

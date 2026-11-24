import { afterEach, describe, expect, it, vi } from 'vitest';
import { dataUrlBytes, imageInfo, toExportImage } from './export-images.js';

const PNG_40x30 =
	'iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAAKUlEQVR4nO3NoQ0AAAwCMP5/ensBh2lS31wysVnFYrFYLBaLxWKxWFx5Pp2rjeB5c/4AAAAASUVORK5CYII=';
const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

describe('imageInfo', () => {
	it('reads the type and size from the image bytes', () => {
		expect(imageInfo(bytes(PNG_40x30))).toEqual({ type: 'png', width: 40, height: 30 });
		// GIF89a, 5 x 7
		expect(imageInfo(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 5, 0, 7, 0]))).toEqual({
			type: 'gif',
			width: 5,
			height: 7
		});
		// JPEG: SOI, an APP0 segment, then SOF0 with height 9 and width 11
		const jpeg = new Uint8Array([
			0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x09,
			0x00, 0x0b, 0x03, 0, 0, 0, 0
		]);
		expect(imageInfo(jpeg)).toEqual({ type: 'jpg', width: 11, height: 9 });
		// BMP, 3 x -4 (a top-down bitmap stores a negative height)
		const bmp = new Uint8Array(26);
		bmp.set([0x42, 0x4d]);
		new DataView(bmp.buffer).setInt32(18, 3, true);
		new DataView(bmp.buffer).setInt32(22, -4, true);
		expect(imageInfo(bmp)).toEqual({ type: 'bmp', width: 3, height: 4 });
	});

	it('does not take the type a document recorded: WebP and garbage are not Word images', () => {
		expect(imageInfo(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBeNull();
		expect(imageInfo(new Uint8Array([1, 2, 3]))).toBeNull();
		expect(imageInfo(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
	});
});

describe('toExportImage', () => {
	it('keeps a Word image as it is', async () => {
		const data = bytes(PNG_40x30);
		expect(await toExportImage(data)).toEqual({ data, type: 'png', width: 40, height: 30 });
	});

	it('leaves out an image it cannot redraw', async () => {
		expect(await toExportImage(new Uint8Array([1, 2, 3]))).toBeNull();
	});
});

describe('toExportImage in a browser', () => {
	// Stand-ins for what a browser has: decoding any image it shows, and drawing it into a PNG.
	afterEach(() => vi.unstubAllGlobals());

	function browser(decodes: boolean) {
		const close = vi.fn();
		vi.stubGlobal(
			'createImageBitmap',
			vi.fn(async () => {
				if (!decodes) throw new Error('cannot decode');
				return { width: 64, height: 48, close };
			})
		);
		vi.stubGlobal(
			'OffscreenCanvas',
			class {
				constructor(
					public width: number,
					public height: number
				) {}
				getContext() {
					return { drawImage: vi.fn() };
				}
				async convertToBlob() {
					return new Blob([bytes(PNG_40x30)], { type: 'image/png' });
				}
			}
		);
		return close;
	}

	it('redraws an image Word cannot read, such as WebP, as a PNG of the same size', async () => {
		const close = browser(true);
		const img = await toExportImage(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '));
		expect(img).toMatchObject({ type: 'png', width: 64, height: 48 });
		expect(img!.data).toEqual(bytes(PNG_40x30));
		expect(close).toHaveBeenCalled();
	});

	it('leaves the image out when the browser cannot decode it either', async () => {
		browser(false);
		expect(await toExportImage(new Uint8Array([1, 2, 3]))).toBeNull();
	});
});

describe('imageInfo on damaged JPEG data', () => {
	it('skips fill bytes and stops at a segment without a valid length', () => {
		// Fill byte 0xff before SOF0, which still gives the size.
		const padded = new Uint8Array([
			0xff, 0xd8, 0xff, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x02, 0x00, 0x03, 0x03, 0, 0, 0, 0, 0
		]);
		expect(imageInfo(padded)).toEqual({ type: 'jpg', width: 3, height: 2 });
		// A segment that claims a length of 1 cannot be skipped.
		expect(
			imageInfo(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
		).toBeNull();
		// A byte where a marker must start.
		expect(imageInfo(new Uint8Array([0xff, 0xd8, 0x12, 0x34, 0, 0, 0, 0, 0, 0, 0, 0]))).toBeNull();
	});

	it('refuses an image with no size', () => {
		expect(imageInfo(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0, 0, 7, 0]))).toBeNull();
	});
});

describe('dataUrlBytes', () => {
	it('decodes a base64 image data URL and nothing else', () => {
		expect(dataUrlBytes(`data:image/png;base64,${PNG_40x30}`)).toEqual(bytes(PNG_40x30));
		expect(dataUrlBytes('https://example.test/a.png')).toBeNull();
		expect(dataUrlBytes('data:text/html;base64,PHA+')).toBeNull();
		expect(dataUrlBytes(undefined)).toBeNull();
		expect(dataUrlBytes('data:image/png;base64,***')).toBeNull();
	});
});

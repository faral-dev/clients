/**
 * Images for a Word export. Word takes PNG, JPEG, GIF and BMP; the type and the size in pixels
 * are read from the image's own bytes, not from the type the document recorded. Another format
 * (WebP, AVIF) is drawn into a PNG where the browser can do that, and is left out otherwise.
 */

export type DocxImageType = 'png' | 'jpg' | 'gif' | 'bmp';

export interface ExportImage {
	data: Uint8Array;
	type: DocxImageType;
	width: number;
	height: number;
}

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);
const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u32be = (b: Uint8Array, i: number) =>
	((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
const i32le = (b: Uint8Array, i: number) =>
	b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24);

/** The type and pixel size of a PNG, JPEG, GIF or BMP image; null for any other data. */
export function imageInfo(
	b: Uint8Array
): { type: DocxImageType; width: number; height: number } | null {
	if (startsWith(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) && b.length >= 24) {
		// IHDR is the first chunk: width and height at bytes 16 and 20.
		return valid('png', u32be(b, 16), u32be(b, 20));
	}
	if (startsWith(b, [0x47, 0x49, 0x46, 0x38]) && b.length >= 10) {
		return valid('gif', u16le(b, 6), u16le(b, 8));
	}
	if (startsWith(b, [0x42, 0x4d]) && b.length >= 26) {
		return valid('bmp', i32le(b, 18), Math.abs(i32le(b, 22)));
	}
	if (startsWith(b, [0xff, 0xd8])) return jpegInfo(b);
	return null;
}

function valid(type: DocxImageType, width: number, height: number) {
	return width > 0 && height > 0 ? { type, width, height } : null;
}

/** A JPEG's size is in its start-of-frame segment (SOF0 to SOF15, except DHT, JPG and DAC). */
function jpegInfo(b: Uint8Array) {
	let i = 2;
	while (i + 9 < b.length) {
		if (b[i] !== 0xff) return null;
		const marker = b[i + 1];
		if (marker === 0xff) {
			i++;
			continue;
		}
		const length = u16be(b, i + 2);
		if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
			return valid('jpg', u16be(b, i + 7), u16be(b, i + 5));
		}
		if (length < 2) return null;
		i += 2 + length;
	}
	return null;
}

/**
 * The image as Word can take it: as it is when Word reads its format, otherwise drawn into a PNG.
 * Null when neither works, so the export leaves the image out and says so.
 */
export async function toExportImage(data: Uint8Array): Promise<ExportImage | null> {
	const info = imageInfo(data);
	if (info) return { data, ...info };
	return redrawAsPng(data);
}

async function redrawAsPng(data: Uint8Array): Promise<ExportImage | null> {
	if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return null;
	try {
		const bitmap = await createImageBitmap(new Blob([data.slice().buffer as ArrayBuffer]));
		const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
		canvas.getContext('2d')?.drawImage(bitmap, 0, 0);
		const png = new Uint8Array(
			await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()
		);
		const { width, height } = bitmap;
		bitmap.close();
		return width > 0 && height > 0 ? { data: png, type: 'png', width, height } : null;
	} catch {
		return null;
	}
}

/** The bytes of a `data:` image URL; null for any other URL. */
export function dataUrlBytes(src: unknown): Uint8Array | null {
	if (typeof src !== 'string') return null;
	const m = src.match(/^data:image\/[a-z0-9.+-]+;base64,([a-z0-9+/=\s]+)$/i);
	if (!m) return null;
	try {
		return Uint8Array.from(atob(m[1].replace(/\s/g, '')), (c) => c.charCodeAt(0));
	} catch {
		return null;
	}
}

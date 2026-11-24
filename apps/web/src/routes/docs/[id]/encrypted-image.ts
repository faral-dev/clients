/**
 * Images in documents are end-to-end encrypted like the document itself: with the document
 * file's node key, as FSK1 blobs that name the file in their header (Drive key tree), so the
 * server only stores ciphertext and can't swap in another file's image. The image node keeps a
 * reference to the stored image ("<docId>/<imageId>") and its MIME type in the (encrypted)
 * document content; the editor fetches, decrypts and shows it through a blob URL.
 *
 * Images from before the key tree are encrypted with the user's per-user drive key (no FSK1
 * header) and still decrypt with it. Images inserted before image encryption are plain `src`
 * URLs and still render as they are; both move to the file key before the document is shared.
 */

import Image from '@tiptap/extension-image';
import { authFetch } from '$lib/api/client.js';
import * as docsApi from '$lib/api/docs.js';
import {
	decryptData,
	decryptNodeContent,
	encryptData,
	encryptNodeContent,
	keyedBlobHeader
} from '$lib/vault/drive-crypto.js';
import { isKeyConflict, nodeKey } from '$lib/vault/drive-keys.js';
import { refreshDocFile, registeredDocFile } from '$lib/vault/docs-crypto.js';
import { dataUrlBytes, toExportImage, type ExportImage } from './export-images.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ImageRef = { docId: string; imageId: string };

/**
 * Parse a stored image reference. Only well-formed "<uuid>/<uuid>" references are accepted, so
 * a crafted document can't point the authenticated fetch at another path or origin.
 */
export function parseImageRef(value: unknown): ImageRef | null {
	if (typeof value !== 'string') return null;
	const [docId, imageId, ...rest] = value.split('/');
	if (rest.length > 0 || !UUID.test(docId ?? '') || !UUID.test(imageId ?? '')) return null;
	return { docId, imageId };
}

/** Attributes for an encrypted image node. */
export type EncryptedImageAttrs = { src: string; faralImage: string; faralMime: string };

/** Encrypt an image and upload it to the document. Returns the attributes for the image node. */
export async function uploadEncryptedImage(
	docId: string,
	file: File
): Promise<EncryptedImageAttrs> {
	if (!file.type.startsWith('image/')) throw new Error('Only images can be inserted');
	const data = await file.arrayBuffer();
	// Neither the file name nor the type goes to the server.
	const upload = async () =>
		docsApi.uploadDocImage(
			docId,
			new File([await encryptImage(docId, data)], 'image.bin', { type: 'application/octet-stream' })
		);
	let img;
	try {
		img = await upload();
	} catch (err) {
		// The document got a new key since it was opened: encrypt under the new one.
		if (!isKeyConflict(err, 'key_version_changed') || !(await refreshDocFile(docId))) throw err;
		img = await upload();
	}
	return {
		src: docsApi.getDocImageUrl(docId, img.id),
		faralImage: `${docId}/${img.id}`,
		faralMime: file.type
	};
}

/**
 * Encrypt an image for a document: under its file's key when the file has one, otherwise (a
 * legacy document not yet on its file key) under the per-user drive key.
 */
export async function encryptImage(docId: string, data: ArrayBuffer): Promise<Blob> {
	const file = registeredDocFile(docId);
	if (file?.key_version != null) {
		return encryptNodeContent(file.id, file.key_version, await nodeKey(file), data);
	}
	return encryptData(new Uint8Array(data));
}

/**
 * Decrypt a document image. An FSK1 image decrypts only with the document's own file key, and only
 * if its header names that file; one without the header is from before the key tree.
 */
export async function decryptImage(docId: string, data: ArrayBuffer): Promise<Uint8Array> {
	const header = keyedBlobHeader(data);
	if (!header) return decryptData(data);
	const file = registeredDocFile(docId);
	if (!file || header.nodeId !== file.id.toLowerCase())
		throw new Error('This image belongs to another file');
	const key = await nodeKey(
		file.key_version === header.version ? file : { id: file.id, key_version: header.version }
	);
	return new Uint8Array(
		await (await decryptNodeContent(data, file.id, header.version, key)).arrayBuffer()
	);
}

const loaded = new Map<string, Promise<string>>();

/** Fetch and decrypt an image. Returns a blob URL, cached per image for the session. */
export function loadEncryptedImage(ref: ImageRef, mime: string | null): Promise<string> {
	const key = `${ref.docId}/${ref.imageId}`;
	let url = loaded.get(key);
	if (!url) {
		url = (async () => {
			const res = await authFetch(docsApi.getDocImageUrl(ref.docId, ref.imageId));
			if (!res.ok) throw new Error(`Image download failed (${res.status})`);
			const plain = await decryptImage(ref.docId, await res.arrayBuffer());
			const type = mime && mime.startsWith('image/') ? mime : '';
			return URL.createObjectURL(new Blob([plain.slice().buffer as ArrayBuffer], { type }));
		})();
		// A failed load is retried the next time the image is rendered.
		url.catch(() => loaded.delete(key));
		loaded.set(key, url);
	}
	return url;
}

/**
 * An image of the document for a Word export: an encrypted image fetched and decrypted as the
 * editor shows it, or a `data:` image. Another URL is not fetched: the export would tell that
 * server the document was exported. Null when the image cannot be used.
 */
export async function imageForExport(attrs: Record<string, unknown>): Promise<ExportImage | null> {
	const ref = parseImageRef(attrs.faralImage);
	let bytes: Uint8Array | null;
	if (ref) {
		const url = await loadEncryptedImage(
			ref,
			typeof attrs.faralMime === 'string' ? attrs.faralMime : null
		);
		bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
	} else {
		bytes = dataUrlBytes(attrs.src);
	}
	return bytes ? toExportImage(bytes) : null;
}

/** The editor's image node: TipTap's Image plus decryption of encrypted images. */
export const EncryptedImage = Image.extend({
	addOptions() {
		return {
			inline: false,
			resize: false,
			HTMLAttributes: {},
			...this.parent?.(),
			allowBase64: true
		};
	},
	addAttributes() {
		return {
			...this.parent?.(),
			width: {
				default: null,
				parseHTML: (el: HTMLElement) => Number(el.getAttribute('width')) || null
			},
			height: {
				default: null,
				parseHTML: (el: HTMLElement) => Number(el.getAttribute('height')) || null
			},
			docxAlign: {
				default: null,
				parseHTML: (el: HTMLElement) => el.dataset.docxAlign ?? null,
				renderHTML: (attrs: Record<string, unknown>) =>
					attrs.docxAlign ? { 'data-docx-align': attrs.docxAlign } : {}
			},
			faralImage: {
				default: null,
				parseHTML: (el: HTMLElement) => el.getAttribute('data-faral-image'),
				renderHTML: (attrs: Record<string, unknown>) =>
					attrs.faralImage ? { 'data-faral-image': attrs.faralImage } : {}
			},
			faralMime: {
				default: null,
				parseHTML: (el: HTMLElement) => el.getAttribute('data-faral-mime'),
				renderHTML: (attrs: Record<string, unknown>) =>
					attrs.faralMime ? { 'data-faral-mime': attrs.faralMime } : {}
			}
		};
	},

	addNodeView() {
		return ({ node, HTMLAttributes }) => {
			const img = document.createElement('img');
			for (const [name, value] of Object.entries(HTMLAttributes)) {
				if (name !== 'src' && value != null) img.setAttribute(name, String(value));
			}
			img.style.maxWidth = '100%';
			img.style.height = 'auto';
			if (node.attrs.docxAlign === 'center') {
				img.style.display = 'block';
				img.style.marginInline = 'auto';
			} else if (node.attrs.docxAlign === 'right') {
				img.style.display = 'block';
				img.style.marginLeft = 'auto';
			}
			const ref = parseImageRef(node.attrs.faralImage);
			if (ref) {
				img.setAttribute('aria-busy', 'true');
				loadEncryptedImage(ref, node.attrs.faralMime)
					.then((url) => {
						img.src = url;
					})
					.catch(() => {
						img.alt = node.attrs.alt || 'Image could not be decrypted';
					})
					.finally(() => img.removeAttribute('aria-busy'));
			} else if (isInlineImageSource(node.attrs.src)) {
				img.src = node.attrs.src;
			} else if (node.attrs.src) {
				// An image at an outside address is not fetched: opening the document would
				// tell that server who reads it and when.
				img.alt = node.attrs.alt || 'Image not loaded: it is stored outside this document';
			}
			return { dom: img };
		};
	}
});

/**
 * Whether an image source needs no request to an outside server: a raster `data:` image, a
 * `blob:` the app made itself, or a path on the app's own origin. Everything else in a
 * document is an encrypted image.
 */
export function isInlineImageSource(src: unknown): src is string {
	return (
		typeof src === 'string' &&
		/^(?:blob:|data:image\/(?:png|jpe?g|gif|webp|bmp|avif);|\/(?![/\\]))/i.test(src.trim())
	);
}

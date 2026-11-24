// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';

const DOC = '11111111-1111-4111-8111-111111111111';
const IMG = '22222222-2222-4222-8222-222222222222';

// drive-crypto is tested on its own (FSK1 included). Here reversible stand-ins show which bytes
// cross the wire and which key they were made for: legacy images XOR 0x5a; images on a file key
// are "FSK1" + the 36-character file id + the version digit + the XORed bytes, the same facts the
// real header carries.
const h = vi.hoisted(() => {
	const xor = (b: Uint8Array) => b.map((x) => x ^ 0x5a);
	const enc = new TextEncoder();
	const dec = new TextDecoder();
	return {
		uploadDocImage: vi.fn(),
		authFetch: vi.fn(),
		xor,
		docFiles: new Map<string, { id: string; key_version: number }>(),
		keyRequests: [] as Array<{ id: string; key_version?: number | null }>,
		fsk1: (id: string, version: number, data: Uint8Array) =>
			new Uint8Array([...enc.encode(`FSK1${id}${version}`), ...xor(data)]),
		header: (buf: ArrayBuffer) => {
			const text = dec.decode(new Uint8Array(buf).slice(0, 41));
			return text.startsWith('FSK1')
				? { nodeId: text.slice(4, 40), version: Number(text[40]) }
				: null;
		}
	};
});

vi.mock('$lib/api/docs.js', () => ({
	uploadDocImage: h.uploadDocImage,
	getDocImageUrl: (docId: string, imageId: string) => `/api/docs/${docId}/images/${imageId}`
}));
vi.mock('$lib/api/client.js', () => ({ authFetch: h.authFetch }));
vi.mock('$lib/vault/drive-crypto.js', () => ({
	encryptData: async (data: Uint8Array) => new Blob([h.xor(data)]),
	decryptData: async (buf: ArrayBuffer) => h.xor(new Uint8Array(buf)),
	encryptNodeContent: async (id: string, version: number, _key: unknown, data: ArrayBuffer) =>
		new Blob([h.fsk1(id, version, new Uint8Array(data))]),
	keyedBlobHeader: (buf: ArrayBuffer) => h.header(buf),
	decryptNodeContent: async (buf: ArrayBuffer, id: string, version: number) => {
		const named = h.header(buf)!;
		if (named.nodeId !== id || named.version !== version)
			throw new Error('This blob belongs to another file');
		return new Blob([h.xor(new Uint8Array(buf).slice(41))]);
	}
}));
vi.mock('$lib/vault/drive-keys.js', () => ({
	nodeKey: async (node: { id: string; key_version?: number | null }) => {
		h.keyRequests.push(node);
		return {};
	},
	isKeyConflict: (err: unknown, code: string) => err instanceof Error && err.message === code
}));
vi.mock('$lib/vault/docs-crypto.js', () => ({
	registeredDocFile: (id: string) => h.docFiles.get(id),
	// After a rotation the reloaded row carries the next key version.
	refreshDocFile: async (id: string) => {
		const file = h.docFiles.get(id);
		if (!file) return undefined;
		const fresh = { ...file, key_version: file.key_version + 1 };
		h.docFiles.set(id, fresh);
		return fresh;
	}
}));

import {
	EncryptedImage,
	imageForExport,
	isInlineImageSource,
	loadEncryptedImage,
	parseImageRef,
	uploadEncryptedImage
} from './encrypted-image.js';

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const created: Blob[] = [];

function serveImage(bytes: Uint8Array, status = 200) {
	h.authFetch.mockResolvedValue(new Response(status === 200 ? h.xor(bytes) : null, { status }));
}

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
	h.docFiles.clear();
	h.keyRequests.length = 0;
	h.uploadDocImage.mockReset();
	h.authFetch.mockReset();
	created.length = 0;
	let n = 0;
	URL.createObjectURL = vi.fn((b: Blob) => {
		created.push(b);
		return `blob:test/${++n}`;
	});
});

describe('parseImageRef', () => {
	it('accepts a document/image id pair', () => {
		expect(parseImageRef(`${DOC}/${IMG}`)).toEqual({ docId: DOC, imageId: IMG });
	});

	// The reference comes from document content; it decides which URL gets the bearer token.
	it.each([
		['missing', null],
		['not a string', 42],
		['one id', DOC],
		['extra segment', `${DOC}/${IMG}/x`],
		['path traversal', `../../auth/${IMG}`],
		['other origin', `https://evil.example/${IMG}`],
		['not uuids', 'a/b']
	])('rejects %s', (_label, value) => {
		expect(parseImageRef(value)).toBeNull();
	});
});

describe('uploadEncryptedImage', () => {
	it('uploads only ciphertext, without the name or type, and returns the node attributes', async () => {
		h.uploadDocImage.mockResolvedValue({ id: IMG });
		const attrs = await uploadEncryptedImage(
			DOC,
			new File([PNG], 'payslip.png', { type: 'image/png' })
		);

		const [docId, sent] = h.uploadDocImage.mock.calls[0] as [string, File];
		expect(docId).toBe(DOC);
		expect(sent.name).toBe('image.bin');
		expect(sent.type).toBe('application/octet-stream');
		expect(new Uint8Array(await sent.arrayBuffer())).toEqual(h.xor(PNG));

		expect(attrs).toEqual({
			src: `/api/docs/${DOC}/images/${IMG}`,
			faralImage: `${DOC}/${IMG}`,
			faralMime: 'image/png'
		});
	});

	// The document got a new key since it was opened: the image goes up again under the new one.
	it('encrypts again under the new key when the document rotated', async () => {
		const FILE = '33333333-3333-4333-8333-333333333333';
		h.docFiles.set(DOC, { id: FILE, key_version: 1 });
		h.uploadDocImage
			.mockRejectedValueOnce(new Error('key_version_changed'))
			.mockResolvedValue({ id: IMG });
		await uploadEncryptedImage(DOC, new File([PNG], 'p.png', { type: 'image/png' }));
		const retried = h.uploadDocImage.mock.calls[1][1] as File;
		expect(h.header(await retried.arrayBuffer())).toEqual({ nodeId: FILE, version: 2 });

		// Any other refusal, or no file to reload, passes on.
		h.uploadDocImage.mockReset();
		h.uploadDocImage.mockRejectedValue(new Error('boom'));
		await expect(
			uploadEncryptedImage(DOC, new File([PNG], 'p.png', { type: 'image/png' }))
		).rejects.toThrow('boom');
		h.docFiles.clear();
		h.uploadDocImage.mockRejectedValue(new Error('key_version_changed'));
		await expect(
			uploadEncryptedImage(DOC, new File([PNG], 'p.png', { type: 'image/png' }))
		).rejects.toThrow('key_version_changed');
	});

	it('refuses files that are not images', async () => {
		await expect(
			uploadEncryptedImage(DOC, new File(['x'], 'a.txt', { type: 'text/plain' }))
		).rejects.toThrow('Only images');
		expect(h.uploadDocImage).not.toHaveBeenCalled();
	});
});

// A document on its file's key encrypts images as FSK1 blobs naming that file, and decrypts an
// FSK1 image only if it names that file: the server can't swap in another file's image.
describe('images on the file key', () => {
	const FILE = '88888888-8888-4888-8888-888888888888';

	it('encrypts as FSK1 under the document file key and reads it back', async () => {
		h.docFiles.set(DOC, { id: FILE, key_version: 1 });
		h.uploadDocImage.mockResolvedValue({ id: IMG });
		await uploadEncryptedImage(DOC, new File([PNG], 'p.png', { type: 'image/png' }));
		const sent = new Uint8Array(await (h.uploadDocImage.mock.calls[0][1] as File).arrayBuffer());
		expect(h.header(sent.buffer)).toEqual({ nodeId: FILE, version: 1 });
		expect(h.keyRequests[0]).toEqual({ id: FILE, key_version: 1 });

		h.authFetch.mockResolvedValue(new Response(sent));
		await loadEncryptedImage(
			{ docId: DOC, imageId: '99999999-9999-4999-8999-999999999999' },
			'image/png'
		);
		expect(new Uint8Array(await created[0].arrayBuffer())).toEqual(PNG);
	});

	// After a rotation an older image names an older key version: the key for that version is
	// asked for, not the current one.
	it('decrypts an image under the key version its header names', async () => {
		h.docFiles.set(DOC, { id: FILE, key_version: 2 });
		h.authFetch.mockResolvedValue(new Response(h.fsk1(FILE, 1, PNG)));
		await loadEncryptedImage(
			{ docId: DOC, imageId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' },
			'image/png'
		);
		expect(h.keyRequests.at(-1)).toEqual({ id: FILE, key_version: 1 });
	});

	it("refuses an FSK1 image naming another file, or a document whose file isn't known", async () => {
		const bytes = h.fsk1('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 1, PNG);
		h.docFiles.set(DOC, { id: FILE, key_version: 1 });
		h.authFetch.mockResolvedValue(new Response(bytes));
		await expect(
			loadEncryptedImage(
				{ docId: DOC, imageId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
				'image/png'
			)
		).rejects.toThrow('another file');

		h.docFiles.clear();
		h.authFetch.mockResolvedValue(new Response(bytes));
		await expect(
			loadEncryptedImage(
				{ docId: DOC, imageId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
				'image/png'
			)
		).rejects.toThrow('another file');
	});
});

describe('loadEncryptedImage', () => {
	it('fetches the image from the API, decrypts it and returns a typed blob URL', async () => {
		serveImage(PNG);
		const ref = { docId: DOC, imageId: '33333333-3333-4333-8333-333333333333' };
		const url = await loadEncryptedImage(ref, 'image/png');

		expect(h.authFetch).toHaveBeenCalledWith(`/api/docs/${DOC}/images/${ref.imageId}`);
		expect(url).toMatch(/^blob:/);
		expect(created[0].type).toBe('image/png');
		expect(new Uint8Array(await created[0].arrayBuffer())).toEqual(PNG);

		// Rendering the same image again reuses the decrypted copy.
		expect(await loadEncryptedImage(ref, 'image/png')).toBe(url);
		expect(h.authFetch).toHaveBeenCalledTimes(1);
	});

	it('drops a non-image MIME type rather than serving the blob as something else', async () => {
		serveImage(PNG);
		await loadEncryptedImage(
			{ docId: DOC, imageId: '44444444-4444-4444-8444-444444444444' },
			'text/html'
		);
		expect(created[0].type).toBe('');
	});

	it('fails on an HTTP error and tries again next time', async () => {
		const ref = { docId: DOC, imageId: '55555555-5555-4555-8555-555555555555' };
		serveImage(PNG, 404);
		await expect(loadEncryptedImage(ref, 'image/png')).rejects.toThrow('404');
		await settle();

		serveImage(PNG);
		await expect(loadEncryptedImage(ref, 'image/png')).resolves.toMatch(/^blob:/);
		expect(h.authFetch).toHaveBeenCalledTimes(2);
	});
});

describe('EncryptedImage in the editor', () => {
	function editorWith(content: unknown) {
		return new Editor({
			element: document.createElement('div'),
			extensions: [StarterKit, EncryptedImage],
			content: content as never
		});
	}

	it('does not fetch an image at an outside address, and keeps it in the saved content', () => {
		const attrs = { src: 'https://tracker.example/pixel.png' };
		const editor = editorWith({ type: 'doc', content: [{ type: 'image', attrs }] });
		const img = editor.view.dom.querySelector('img')!;
		expect(img.hasAttribute('src')).toBe(false);
		expect(img.getAttribute('alt')).toContain('not loaded');
		expect(editor.getJSON().content?.[0].attrs).toMatchObject(attrs);
		editor.destroy();
	});

	it('shows an image that is inside the document itself', () => {
		const src = 'data:image/png;base64,AAAA';
		const editor = editorWith({ type: 'doc', content: [{ type: 'image', attrs: { src } }] });
		expect(editor.view.dom.querySelector('img')!.getAttribute('src')).toBe(src);
		editor.destroy();
	});

	it('names what needs no request: raster data images and blobs, nothing else', () => {
		for (const ok of [
			'data:image/png;base64,AA',
			'data:image/jpeg;base64,AA',
			'blob:https://app.example/1',
			'/api/docs/1/images/2'
		])
			expect(isInlineImageSource(ok), ok).toBe(true);
		for (const no of [
			'https://x.example/a.png',
			'//x.example/a.png',
			'/\\\\x.example/a.png',
			'data:image/svg+xml;base64,AA',
			'data:text/html,x',
			'',
			null,
			undefined
		])
			expect(isInlineImageSource(no), String(no)).toBe(false);
	});

	it('shows an encrypted image decrypted, and keeps its reference in the saved content', async () => {
		serveImage(PNG);
		const imageId = '66666666-6666-4666-8666-666666666666';
		const attrs = {
			src: `/api/docs/${DOC}/images/${imageId}`,
			faralImage: `${DOC}/${imageId}`,
			faralMime: 'image/png'
		};
		const editor = editorWith({ type: 'doc', content: [{ type: 'image', attrs }] });
		await settle();
		await settle();

		const img = editor.view.dom.querySelector('img')!;
		expect(img.getAttribute('src')).toMatch(/^blob:test\//);
		expect(img.getAttribute('data-faral-image')).toBe(`${DOC}/${imageId}`);
		expect(img.hasAttribute('aria-busy')).toBe(false);
		expect(editor.getJSON().content?.[0].attrs).toMatchObject(attrs);
		editor.destroy();
	});

	it('reads the reference back from HTML (copy and paste)', () => {
		const editor = editorWith(
			`<img src="/x" data-faral-image="${DOC}/${IMG}" data-faral-mime="image/jpeg">`
		);
		expect(editor.getJSON().content?.[0].attrs).toMatchObject({
			faralImage: `${DOC}/${IMG}`,
			faralMime: 'image/jpeg'
		});
		expect(editor.getHTML()).toContain(`data-faral-image="${DOC}/${IMG}"`);
		editor.destroy();
	});

	it("shows an older plain image on the app's own origin by its path, without an authenticated fetch", () => {
		const editor = editorWith({
			type: 'doc',
			content: [{ type: 'image', attrs: { src: '/legacy/a.png' } }]
		});
		expect(editor.view.dom.querySelector('img')!.getAttribute('src')).toBe('/legacy/a.png');
		expect(h.authFetch).not.toHaveBeenCalled();
		editor.destroy();
	});

	it('never fetches a malformed reference', () => {
		const editor = editorWith({
			type: 'doc',
			content: [
				{ type: 'image', attrs: { src: '/fallback.png', faralImage: 'https://evil.example/x' } }
			]
		});
		expect(h.authFetch).not.toHaveBeenCalled();
		expect(editor.view.dom.querySelector('img')!.getAttribute('src')).toBe('/fallback.png');
		editor.destroy();
	});

	it('says so when an image cannot be decrypted', async () => {
		h.authFetch.mockResolvedValue(new Response(null, { status: 500 }));
		const imageId = '77777777-7777-4777-8777-777777777777';
		const editor = editorWith({
			type: 'doc',
			content: [
				{
					type: 'image',
					attrs: { src: '/x', faralImage: `${DOC}/${imageId}`, faralMime: 'image/png' }
				}
			]
		});
		await settle();
		await settle();
		const img = editor.view.dom.querySelector('img')!;
		expect(img.getAttribute('alt')).toBe('Image could not be decrypted');
		expect(img.hasAttribute('src')).toBe(false);
		editor.destroy();
	});
});

describe('imageForExport', () => {
	// A whole 1 x 1 PNG: the export reads its type and size from these bytes.
	const REAL_PNG = Uint8Array.from(
		atob(
			'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
		),
		(c) => c.charCodeAt(0)
	);

	it('decrypts an encrypted image as the editor does and hands over its bytes', async () => {
		serveImage(REAL_PNG);
		// A blob URL resolves to the blob it was made for (blob:test/<n> is the n-th one this test made).
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => ({
				arrayBuffer: () => created[Number(url.split('/').pop()) - 1].arrayBuffer()
			}))
		);
		try {
			const img = await imageForExport({
				faralImage: `${DOC}/e4a7c2d1-0b6f-4e3a-9c58-7d2f1a6b3e90`,
				faralMime: 'image/png'
			});
			expect(img).toMatchObject({ type: 'png', width: 1, height: 1 });
			expect(img!.data).toEqual(REAL_PNG);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('takes a data: image, and does not fetch any other address', async () => {
		const b64 = btoa(String.fromCharCode(...REAL_PNG));
		expect(await imageForExport({ src: `data:image/png;base64,${b64}` })).toMatchObject({
			type: 'png'
		});
		expect(await imageForExport({ src: 'https://tracker.example.test/pixel.png' })).toBeNull();
		expect(h.authFetch).not.toHaveBeenCalled();
	});
});

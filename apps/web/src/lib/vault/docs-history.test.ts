import { beforeEach, describe, expect, it, vi } from 'vitest';

// Moving a document's history to its file key before it is shared. The crypto is tested in
// drive-crypto and docs-crypto; here reversible stand-ins show what gets re-encrypted and which
// key each piece ends up under: legacy content is 'aes:<json>', file-key content 'fek:<file>:<json>',
// legacy images are XOR 0x5a, file-key images 'FSK1' + bytes.
const DOC = '11111111-1111-4111-8111-111111111111';
const FILE = { id: 'ffffffff-ffff-4fff-8fff-ffffffffffff', key_version: 1 };
const IMG_LEGACY = '22222222-2222-4222-8222-222222222222';
const IMG_KEYED = '33333333-3333-4333-8333-333333333333';
const IMG_PLAIN = '44444444-4444-4444-8444-444444444444';

const h = vi.hoisted(() => ({
	versions: [] as Array<{ id: string; content_json: unknown }>,
	images: new Map<string, { data: Uint8Array; type: string }>(),
	replacedVersions: new Map<string, unknown>(),
	replacedImages: new Map<string, Uint8Array>(),
	savedContent: [] as unknown[],
	bases: [] as number[],
	doc: null as null | { id: string; content_json: unknown },
	fileRow: null as null | { id: string; key_version: number | null; parent_id?: string | null },
	rekeyed: [] as unknown[][],
	xor: (b: Uint8Array) => b.map((x) => x ^ 0x5a)
}));

vi.mock('$lib/api/docs.js', () => ({
	listVersions: async () => h.versions.map((v) => ({ id: v.id })),
	getVersion: async (_d: string, id: string) => h.versions.find((v) => v.id === id),
	replaceVersionContent: async (_d: string, id: string, c: unknown) =>
		void h.replacedVersions.set(id, c),
	replaceDocImageContent: async (_d: string, id: string, b: Blob) =>
		void h.replacedImages.set(id, new Uint8Array(await b.arrayBuffer())),
	updateDocumentContent: async (_d: string, c: unknown, base: number) => {
		h.savedContent.push(c);
		h.bases.push(base);
		return { status: 'ok', revision: base + 1 };
	},
	getDocImageUrl: (d: string, i: string) => `/api/docs/${d}/images/${i}`,
	getDocByFileID: async () => h.doc,
	rekeyDocument: async (...args: unknown[]) => {
		h.rekeyed.push(args);
		return { key_version: 1 };
	}
}));
vi.mock('./drive-files.js', () => ({ loadDriveRow: async () => ({ ...h.fileRow }) }));
vi.mock('$lib/api/client.js', () => ({
	authFetch: async (url: string) => {
		const img = h.images.get(url.split('/').at(-1)!);
		return img
			? new Response(img.data.slice(), { headers: { 'Content-Type': img.type } })
			: new Response(null, { status: 404 });
	}
}));
vi.mock('./drive-crypto.js', () => ({
	decryptData: async (buf: ArrayBuffer) => h.xor(new Uint8Array(buf)),
	encryptNodeContent: async (_id: string, _v: number, _k: unknown, data: ArrayBuffer) =>
		new Blob([new TextEncoder().encode('FSK1'), new Uint8Array(data)]),
	keyedBlobHeader: (buf: ArrayBuffer) =>
		new TextDecoder().decode(new Uint8Array(buf).slice(0, 4)) === 'FSK1'
			? { nodeId: FILE.id, version: 1 }
			: null
}));
vi.mock('./drive-keys.js', () => ({
	nodeKey: async () => ({}),
	folderPlacement: async () => null,
	generateNodeKey: async () => ({ key: {}, tree_row: { holder_type: 'root' }, remember: () => {} }),
	isKeyConflict: () => false
}));
vi.mock('./docs-crypto.js', () => ({
	docContentMarker: (c: unknown) => {
		const e = (c as { _e?: string } | null)?._e;
		return typeof e !== 'string' ? null : e.startsWith('fek:') ? 'file' : 'legacy';
	},
	decryptDocContent: async (_d: string, c: { _e: string }) =>
		JSON.parse(c._e.startsWith('fek:') ? c._e.split(':').slice(2).join(':') : c._e.slice(4)),
	encryptDocContentForFile: async (c: unknown, fileId: string) => ({
		_e: `fek:${fileId}:${JSON.stringify(c)}`
	})
}));

import { moveDocHistoryToFileKey, prepareDocForSharing } from './docs-history.js';

const image = (attrs: Record<string, unknown>) => ({ type: 'image', attrs });
const docWith = (...nodes: unknown[]) => ({
	type: 'doc',
	content: [{ type: 'paragraph' }, ...nodes]
});

beforeEach(() => {
	h.versions = [];
	h.images.clear();
	h.replacedVersions.clear();
	h.replacedImages.clear();
	h.savedContent = [];
	h.bases = [];
	h.rekeyed = [];
	h.doc = null;
	h.fileRow = null;
});

describe('prepareDocForSharing', () => {
	// Everything a member will read has to be on the file key first: the content, then the history.
	it('keys a legacy document, then moves its history', async () => {
		h.doc = { id: DOC, content_json: { _e: 'aes:' + JSON.stringify(docWith()) } };
		h.fileRow = { id: FILE.id, key_version: null };
		h.versions = [{ id: 'v1', content_json: { _e: 'aes:' + JSON.stringify(docWith()) } }];
		await prepareDocForSharing(FILE.id);
		expect(h.rekeyed).toHaveLength(1);
		expect((h.rekeyed[0][1] as { _e: string })._e.startsWith(`fek:${FILE.id}:`)).toBe(true);
		expect([...h.replacedVersions.keys()]).toEqual(['v1']);
	});

	it('re-saves content still on the per-user key of a keyed file', async () => {
		h.doc = {
			id: DOC,
			content_json: { _e: 'aes:' + JSON.stringify(docWith()) },
			revision: 3
		} as never;
		h.fileRow = { id: FILE.id, key_version: 1 };
		await prepareDocForSharing(FILE.id);
		expect(h.rekeyed).toHaveLength(0);
		expect(h.savedContent).toHaveLength(1);
		expect(h.bases, 'saved on top of the revision the document was at').toEqual([3]);
	});

	it('leaves a document already on its file key as it is', async () => {
		h.doc = { id: DOC, content_json: { _e: `fek:${FILE.id}:` + JSON.stringify(docWith()) } };
		h.fileRow = { id: FILE.id, key_version: 1 };
		await prepareDocForSharing(FILE.id);
		expect(h.rekeyed).toHaveLength(0);
		expect(h.savedContent).toHaveLength(0);
	});

	it('keys an empty document too', async () => {
		h.doc = { id: DOC, content_json: null };
		h.fileRow = { id: FILE.id, key_version: null };
		await prepareDocForSharing(FILE.id);
		expect(h.rekeyed).toHaveLength(1);
	});
});

describe('moveDocHistoryToFileKey', () => {
	it('re-encrypts legacy versions and legacy images, and leaves what is on the file key', async () => {
		const legacyVersion = docWith(image({ faralImage: `${DOC}/${IMG_LEGACY}` }));
		h.versions = [
			{ id: 'v-legacy', content_json: { _e: 'aes:' + JSON.stringify(legacyVersion) } },
			{ id: 'v-keyed', content_json: { _e: `fek:${FILE.id}:` + JSON.stringify(docWith()) } }
		];
		h.images.set(IMG_LEGACY, {
			data: h.xor(new Uint8Array([1, 2, 3])),
			type: 'application/octet-stream'
		});
		h.images.set(IMG_KEYED, {
			data: new Uint8Array([...new TextEncoder().encode('FSK1'), 9]),
			type: 'application/octet-stream'
		});
		const current = docWith(
			image({ faralImage: `${DOC}/${IMG_KEYED}` }),
			image({ faralImage: `${DOC}/${IMG_LEGACY}` })
		);

		const moved = await moveDocHistoryToFileKey(DOC, FILE, current, 5);

		expect(moved).toMatchObject({ versions: 1, images: 1 });
		expect([...h.replacedVersions.keys()]).toEqual(['v-legacy']);
		expect(
			(h.replacedVersions.get('v-legacy') as { _e: string })._e.startsWith(`fek:${FILE.id}:`)
		).toBe(true);
		expect([...h.replacedImages.keys()]).toEqual([IMG_LEGACY]);
		expect(h.replacedImages.get(IMG_LEGACY)).toEqual(
			new Uint8Array([...new TextEncoder().encode('FSK1'), 1, 2, 3])
		);
		// Nothing in the content itself changed, so it isn't saved.
		expect(h.savedContent).toEqual([]);
	});

	// Images from before image encryption are shown by URL and stored in the clear. They are
	// encrypted once, and every content showing them, versions included, points at them encrypted.
	it('encrypts plain images once and points the document and its versions at them', async () => {
		const plainNode = () => image({ src: `/api/docs/${DOC}/images/${IMG_PLAIN}` });
		h.versions = [
			{ id: 'v1', content_json: { _e: `fek:${FILE.id}:` + JSON.stringify(docWith(plainNode())) } }
		];
		h.images.set(IMG_PLAIN, { data: new Uint8Array([7, 7]), type: 'image/jpeg' });
		const current = docWith(plainNode(), image({ src: 'https://elsewhere.example/x.png' }));

		const moved = await moveDocHistoryToFileKey(DOC, FILE, current, 5);

		expect(moved.images).toBe(1);
		expect(h.replacedImages.get(IMG_PLAIN)).toEqual(
			new Uint8Array([...new TextEncoder().encode('FSK1'), 7, 7])
		);
		const attrs = (moved.content as { content: Array<{ attrs?: Record<string, unknown> }> })
			.content[1].attrs!;
		expect(attrs).toMatchObject({ faralImage: `${DOC}/${IMG_PLAIN}`, faralMime: 'image/jpeg' });
		expect(h.savedContent).toHaveLength(1);
		const saved = (h.savedContent[0] as { _e: string })._e;
		expect(saved).toContain(`"faralImage":"${DOC}/${IMG_PLAIN}"`);
		expect((h.replacedVersions.get('v1') as { _e: string })._e).toContain(
			`"faralImage":"${DOC}/${IMG_PLAIN}"`
		);
		// An image on another site is left alone.
		expect(saved).toContain('elsewhere.example');
		// The document itself was saved (plain images now encrypted), based on revision 5.
		expect(h.bases).toEqual([5]);
		expect(moved.revision).toBe(6);
	});

	it('refuses a document without its own key, and stops when an image cannot be fetched', async () => {
		await expect(
			moveDocHistoryToFileKey(DOC, { id: FILE.id, key_version: null }, docWith(), 0)
		).rejects.toThrow('no key');
		await expect(
			moveDocHistoryToFileKey(DOC, FILE, docWith(image({ faralImage: `${DOC}/${IMG_LEGACY}` })), 0)
		).rejects.toThrow('404');
		// A reference to another document's image is not this document's to move.
		await expect(
			moveDocHistoryToFileKey(DOC, FILE, docWith(image({ faralImage: `other/${IMG_LEGACY}` })), 0)
		).resolves.toMatchObject({ images: 0 });
	});
});

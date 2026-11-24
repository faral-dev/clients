import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	get: vi.fn().mockResolvedValue({}),
	post: vi.fn().mockResolvedValue({}),
	put: vi.fn().mockResolvedValue({}),
	patch: vi.fn().mockResolvedValue({}),
	del: vi.fn().mockResolvedValue({}),
	authFetch: vi.fn()
}));

vi.mock('./client.js', () => ({
	api: { get: h.get, post: h.post, put: h.put, patch: h.patch, delete: h.del },
	request: vi.fn(),
	authFetch: h.authFetch
}));
vi.mock('$lib/config.js', () => ({ API_URL: '' }));
// A new document's Drive file is a keyed node; the key tree itself is tested in drive-keys.
const ROW = { holder_type: 'root', holder_id: 'owner', holder_key_version: 1, wrapped_key: 'AQ==' };
vi.mock('$lib/vault/drive-keys.js', () => ({
	newNodeKey: vi.fn(async () => ({ key: {}, tree_row: ROW }))
}));

import * as docs from './docs.js';

beforeEach(() => vi.clearAllMocks());

describe('documents', () => {
	it('lists with only the query parameters that are set', async () => {
		await docs.listDocuments();
		await docs.listDocuments({ filter: 'trash' });
		await docs.listDocuments({ filter: 'owned', limit: 20, offset: 40 });
		expect(h.get.mock.calls.map((c) => c[0])).toEqual([
			'/docs',
			'/docs?filter=trash',
			'/docs?filter=owned&limit=20&offset=40'
		]);
	});

	it('sends content as given (the caller encrypts it), with a keyed file node', async () => {
		const envelope = { _encrypted: '[FARAL_DOC_AES]abc' };
		await docs.createDocument({ title: 'T', doc_type: 'spreadsheet', content_json: envelope });
		await docs.updateDocumentContent('d1', envelope, 4);
		const sent = h.post.mock.calls[0][1];
		expect(h.post.mock.calls[0][0]).toBe('/docs');
		expect(sent).toMatchObject({
			title: 'T',
			doc_type: 'spreadsheet',
			content_json: envelope,
			tree_row: ROW
		});
		expect(sent.file_id).toMatch(/^[0-9a-f-]{36}$/);
		expect(h.put).toHaveBeenCalledWith('/docs/d1', { content_json: envelope, base_revision: 4 });
	});

	it('uses the right routes for the document lifecycle', async () => {
		await docs.getDocument('d1');
		await docs.getDocByFileID('f1');
		await docs.renameDocument('d1', 'New');
		await docs.trashDocument('d1');
		await docs.restoreDocument('d1');
		await docs.restoreDocument('d2', ROW as never);
		await docs.permanentlyDeleteDocument('d1');
		expect(h.get).toHaveBeenCalledWith('/docs/d1');
		expect(h.get).toHaveBeenCalledWith('/docs/by-file/f1');
		expect(h.patch).toHaveBeenCalledWith('/docs/d1/title', { title: 'New' });
		expect(h.del).toHaveBeenCalledWith('/docs/d1');
		expect(h.post).toHaveBeenCalledWith('/docs/d1/restore', undefined);
		expect(h.post).toHaveBeenCalledWith('/docs/d2/restore', { tree_row: ROW });
		expect(h.del).toHaveBeenCalledWith('/docs/d1/purge');
	});

	it('uses the routes that move a document to its file key', async () => {
		await docs.rekeyDocument('d1', { _encrypted: 'x' }, ROW as never);
		await docs.replaceVersionContent('d1', 'v1', { _encrypted: 'y' });
		expect(h.post).toHaveBeenCalledWith('/docs/d1/rekey', {
			content_json: { _encrypted: 'x' },
			tree_row: ROW
		});
		expect(h.put).toHaveBeenCalledWith('/docs/d1/versions/v1/content', {
			content_json: { _encrypted: 'y' }
		});

		h.authFetch.mockResolvedValue(new Response(null, { status: 200 }));
		await docs.replaceDocImageContent('d1', 'i1', new Blob(['FSK1']));
		const [url, init] = h.authFetch.mock.calls.at(-1)!;
		expect(url).toBe('/api/docs/d1/images/i1/content');
		expect(init.method).toBe('PUT');
		h.authFetch.mockResolvedValue(
			new Response(JSON.stringify({ error: 'the image must be encrypted' }), { status: 400 })
		);
		await expect(docs.replaceDocImageContent('d1', 'i1', new Blob(['x']))).rejects.toThrow(
			'the image must be encrypted'
		);
	});

	it('creates with a node the caller already made', async () => {
		await docs.createDocument({ title: 'T' }, { file_id: 'f1', tree_row: ROW as never });
		expect(h.post).toHaveBeenCalledWith('/docs', { title: 'T', file_id: 'f1', tree_row: ROW });
	});

	it('uses the version routes', async () => {
		await docs.createVersion('d1', { name: 'v1.0' });
		await docs.listVersions('d1');
		await docs.getVersion('d1', 'v1');
		await docs.restoreVersion('d1', 'v1');
		expect(h.post).toHaveBeenCalledWith('/docs/d1/versions', { name: 'v1.0' });
		expect(h.get).toHaveBeenCalledWith('/docs/d1/versions');
		expect(h.get).toHaveBeenCalledWith('/docs/d1/versions/v1');
		expect(h.post).toHaveBeenCalledWith('/docs/d1/versions/v1/restore');
	});
});

describe('images', () => {
	it('uploads the image as multipart form data and returns the record', async () => {
		h.authFetch.mockResolvedValue(new Response(JSON.stringify({ id: 'img1' }), { status: 201 }));
		const img = await docs.uploadDocImage('d1', new File(['x'], 'image.bin'));

		expect(img).toEqual({ id: 'img1' });
		const [url, init] = h.authFetch.mock.calls[0] as [string, RequestInit];
		expect(url).toBe('/api/docs/d1/images');
		expect(init.method).toBe('POST');
		expect([...(init.body as FormData).keys()]).toEqual(['file']);
	});

	it('surfaces the server error, or the status text without one', async () => {
		h.authFetch.mockResolvedValueOnce(
			new Response(JSON.stringify({ error: 'document not found' }), { status: 404 })
		);
		await expect(docs.uploadDocImage('d1', new File(['x'], 'a'))).rejects.toThrow(
			'document not found'
		);
		h.authFetch.mockResolvedValueOnce(
			new Response('<html>', { status: 502, statusText: 'Bad Gateway' })
		);
		await expect(docs.uploadDocImage('d1', new File(['x'], 'a'))).rejects.toThrow('Bad Gateway');
	});

	it('builds the image URL under the API base', () => {
		expect(docs.getDocImageUrl('d1', 'img1')).toBe('/api/docs/d1/images/img1');
	});
});

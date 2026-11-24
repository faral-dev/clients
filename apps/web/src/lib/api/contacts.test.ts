import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	get: vi.fn().mockResolvedValue({}),
	post: vi.fn().mockResolvedValue({}),
	patch: vi.fn().mockResolvedValue({}),
	del: vi.fn().mockResolvedValue({}),
	authFetch: vi.fn()
}));

vi.mock('./client.js', () => ({
	api: { get: h.get, post: h.post, patch: h.patch, delete: h.del },
	authFetch: h.authFetch
}));
vi.mock('$lib/config.js', () => ({ API_URL: '' }));

import * as contactsApi from './contacts.js';

afterEach(() => {
	vi.clearAllMocks();
});

function lastPath(fn: typeof h.get): string {
	return fn.mock.calls.at(-1)![0] as string;
}

describe('contact requests', () => {
	it('lists address books and the tenant directory', async () => {
		await contactsApi.getAddressBooks();
		expect(h.get).toHaveBeenLastCalledWith('/addressbooks');

		await contactsApi.getDirectory();
		expect(h.get).toHaveBeenLastCalledWith('/directory');
	});

	it('queries contacts with the address book, search and page', async () => {
		await contactsApi.queryContacts('ab-1', 'ann & co', 100, 50);

		const url = new URL(lastPath(h.get), 'http://x');
		expect(url.pathname).toBe('/contacts');
		expect(Object.fromEntries(url.searchParams)).toEqual({
			addressBookId: 'ab-1',
			search: 'ann & co',
			position: '100',
			limit: '50'
		});
	});

	it('leaves out the filters it was not given', async () => {
		await contactsApi.queryContacts();

		const url = new URL(lastPath(h.get), 'http://x');
		expect(Object.fromEntries(url.searchParams)).toEqual({ position: '0', limit: '500' });
	});

	it('escapes contact ids in the path', async () => {
		await contactsApi.getContact('a/b?c');
		expect(lastPath(h.get)).toBe('/contacts/a%2Fb%3Fc');

		await contactsApi.updateContact('a/b', { isFavorite: true });
		expect(h.patch).toHaveBeenLastCalledWith('/contacts/a%2Fb', { isFavorite: true });

		await contactsApi.deleteContact('a/b');
		expect(lastPath(h.del)).toBe('/contacts/a%2Fb');
	});

	it('creates a contact with the body as given', async () => {
		const req = { firstName: 'Ann', lastName: 'Lee', email: 'ann@example.com' };
		await contactsApi.createContact(req);
		expect(h.post).toHaveBeenLastCalledWith('/contacts', req);
	});

	it('deletes several contacts in one request', async () => {
		await contactsApi.batchDeleteContacts(['c-1', 'c-2']);
		expect(h.post).toHaveBeenLastCalledWith('/contacts/batch/delete', { ids: ['c-1', 'c-2'] });
	});

	it('escapes the sync state when asking for changes', async () => {
		await contactsApi.getContactChanges('s/1+2');
		expect(lastPath(h.get)).toBe('/contacts/changes?sinceState=s%2F1%2B2');
	});

	it('searches for autocomplete with an escaped query and a limit', async () => {
		await contactsApi.searchContacts('bob&limit=1000');

		const url = new URL(lastPath(h.get), 'http://x');
		expect(url.pathname).toBe('/contacts/search');
		expect(url.searchParams.get('q')).toBe('bob&limit=1000');
		expect(url.searchParams.getAll('limit')).toEqual(['5']);

		await contactsApi.searchContacts('bob', 8);
		expect(new URL(lastPath(h.get), 'http://x').searchParams.get('limit')).toBe('8');
	});
});

describe('contact photos', () => {
	it('builds an escaped photo URL', () => {
		expect(contactsApi.contactPhotoUrl('blob/1')).toBe('/api/blobs/blob%2F1/photo');
	});

	it('uploads a photo as multipart form data', async () => {
		h.authFetch.mockResolvedValue(new Response(JSON.stringify({ blobId: 'b-9' }), { status: 200 }));
		const file = new File([new Uint8Array([1, 2, 3])], 'me.jpg', { type: 'image/jpeg' });

		await expect(contactsApi.uploadContactPhoto(file)).resolves.toEqual({ blobId: 'b-9' });

		const [url, init] = h.authFetch.mock.calls[0];
		expect(url).toBe('/api/blobs/upload');
		expect(init.method).toBe('POST');
		const sent = (init.body as FormData).get('file') as File;
		expect(sent.name).toBe('me.jpg');
	});

	it('fails when the upload is rejected', async () => {
		h.authFetch.mockResolvedValue(new Response('too large', { status: 413 }));
		const file = new File([new Uint8Array([1])], 'me.jpg', { type: 'image/jpeg' });

		await expect(contactsApi.uploadContactPhoto(file)).rejects.toThrow('Upload failed');
	});
});

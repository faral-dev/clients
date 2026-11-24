import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from './api.js';

// The request helper: the verb and body it sends, and that a failure keeps its HTTP status.
// Key trust needs the status to tell "nothing published" (404) from a failed read.

afterEach(() => vi.unstubAllGlobals());

function stubFetch(status: number, body: unknown) {
	const text = body === undefined ? '' : JSON.stringify(body);
	const fetchMock = vi.fn(async () => ({
		ok: status < 400,
		status,
		statusText: 'Status ' + status,
		json: async () => JSON.parse(text),
		text: async () => text
	}));
	vi.stubGlobal('fetch', fetchMock);
	return fetchMock;
}

describe('the admin API helper', () => {
	it('sends a PUT with a JSON body', async () => {
		const fetchMock = stubFetch(200, { ok: true });
		await api.put('/kms/keys/certifications', { master_public_key: 'M' });
		const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe('/api/kms/keys/certifications');
		expect(init.method).toBe('PUT');
		expect(JSON.parse(init.body as string)).toEqual({ master_public_key: 'M' });

		await api.put('/x');
		expect((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body).toBeUndefined();
	});

	// Storing a certification answers 204 with no body. Reading that as JSON threw, and the
	// portal then reported a key as not certified although the server had stored it.
	it('treats an answer without a body as success', async () => {
		stubFetch(204, undefined);
		await expect(
			api.put('/kms/keys/certifications', { certifications: [] })
		).resolves.toBeUndefined();
		stubFetch(200, { ok: true });
		await expect(api.get('/admin/x')).resolves.toEqual({ ok: true });
	});

	it('keeps the HTTP status on the error it throws', async () => {
		stubFetch(404, { error: 'no certifications published' });
		const err = (await api.get('/kms/keys/certifications/a@b.c').catch((e) => e)) as Error & {
			status?: number;
		};
		expect(err).toBeInstanceOf(Error);
		expect(err.message).toBe('no certifications published');
		expect(err.status).toBe(404);

		stubFetch(500, {});
		expect(((await api.get('/x').catch((e) => e)) as { status?: number }).status).toBe(500);
	});
});

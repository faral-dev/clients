import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('$lib/api/client.js', () => ({ authFetch: h.authFetch }));

import { deleteSignature, listSignatures, upsertSignature } from './signatures.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const lastCall = () => h.authFetch.mock.calls.at(-1) as [string, RequestInit | undefined];

beforeEach(() => h.authFetch.mockReset());

describe('signatures API', () => {
	it('lists signatures', async () => {
		const sigs = [{ id: 's1', aliasId: null, encryptedData: 'enc' }];
		h.authFetch.mockResolvedValueOnce(json(sigs));
		expect(await listSignatures()).toEqual(sigs);
		expect(lastCall()[0]).toBe('/api/signatures');
	});

	it('saves the default signature (no alias) and an alias signature, encrypted', async () => {
		h.authFetch.mockImplementation(async () => json({ id: 's1' }));

		await upsertSignature(null, 'enc-default');
		expect(lastCall()[1]?.method).toBe('PUT');
		expect(JSON.parse(lastCall()[1]!.body as string)).toEqual({
			aliasId: null,
			encryptedData: 'enc-default'
		});

		await upsertSignature('a1', 'enc-alias');
		expect(JSON.parse(lastCall()[1]!.body as string)).toEqual({
			aliasId: 'a1',
			encryptedData: 'enc-alias'
		});
	});

	it('deletes a signature by id, kept inside its path segment', async () => {
		h.authFetch.mockResolvedValueOnce(json({}));
		await deleteSignature('s/1');
		expect(lastCall()[0]).toBe('/api/signatures/s%2F1');
		expect(lastCall()[1]?.method).toBe('DELETE');
	});

	it('throws when the server refuses', async () => {
		h.authFetch.mockResolvedValue(new Response('', { status: 403 }));
		await expect(listSignatures()).rejects.toThrow('Failed to list signatures');
		await expect(upsertSignature(null, 'x')).rejects.toThrow('Failed to save signature');
		await expect(deleteSignature('s1')).rejects.toThrow('Failed to delete signature');
	});
});

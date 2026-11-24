import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('$lib/api/client.js', () => ({ authFetch: h.authFetch }));

import { createAlias, deleteAlias, listAliases, listMailDomains } from './aliases.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const lastCall = () => h.authFetch.mock.calls.at(-1) as [string, RequestInit | undefined];

beforeEach(() => h.authFetch.mockReset());

describe('aliases API', () => {
	it('lists aliases', async () => {
		const aliases = [{ id: 'a1', alias: 'sales@acme.test', displayName: 'Sales', createdAt: '' }];
		h.authFetch.mockResolvedValueOnce(json(aliases));
		expect(await listAliases()).toEqual(aliases);
		expect(lastCall()[0]).toBe('/api/aliases');
	});

	it('creates an alias', async () => {
		h.authFetch.mockResolvedValueOnce(json({ id: 'a1', alias: 'sales@acme.test' }));
		expect(await createAlias('sales@acme.test', 'Sales')).toMatchObject({ id: 'a1' });
		expect(lastCall()[1]?.method).toBe('POST');
		expect(JSON.parse(lastCall()[1]!.body as string)).toEqual({
			alias: 'sales@acme.test',
			displayName: 'Sales'
		});
	});

	it('shows why an alias was refused (taken, foreign domain), or a generic message', async () => {
		h.authFetch.mockResolvedValueOnce(json({ error: 'address already in use' }, 409));
		await expect(createAlias('x@acme.test', '')).rejects.toThrow('address already in use');

		h.authFetch.mockResolvedValueOnce(new Response('<html>', { status: 502 }));
		await expect(createAlias('x@acme.test', '')).rejects.toThrow('Failed to create alias');

		h.authFetch.mockResolvedValueOnce(json({}, 400));
		await expect(createAlias('x@acme.test', '')).rejects.toThrow('Failed to create alias');
	});

	it('deletes an alias by id, kept inside its path segment', async () => {
		h.authFetch.mockResolvedValueOnce(json({}));
		await deleteAlias('a/1');
		expect(lastCall()[0]).toBe('/api/aliases/a%2F1');
		expect(lastCall()[1]?.method).toBe('DELETE');
	});

	it('lists the domains the tenant may take addresses on', async () => {
		h.authFetch.mockResolvedValueOnce(json({ domains: ['faralmail.com', 'acme.test'] }));
		expect(await listMailDomains()).toEqual(['faralmail.com', 'acme.test']);
		h.authFetch.mockResolvedValueOnce(json({}));
		expect(await listMailDomains()).toEqual([]);
	});

	it('throws on failed reads and deletes', async () => {
		h.authFetch.mockResolvedValue(new Response('', { status: 500 }));
		await expect(listAliases()).rejects.toThrow('Failed to list aliases');
		await expect(deleteAlias('a1')).rejects.toThrow('Failed to delete alias');
		await expect(listMailDomains()).rejects.toThrow('Failed to list mail domains');
	});
});

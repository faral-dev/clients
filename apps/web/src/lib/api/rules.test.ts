import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('$lib/api/client.js', () => ({ authFetch: h.authFetch }));

import {
	compileAndPush,
	createBlockedSender,
	createRule,
	deleteBlockedSender,
	deleteRule,
	getActiveSieve,
	getCustomSieve,
	listBlockedSenders,
	listRules,
	reorderRules,
	saveCustomSieve,
	updateRule
} from './rules.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const lastCall = () => h.authFetch.mock.calls.at(-1) as [string, RequestInit | undefined];

beforeEach(() => h.authFetch.mockReset());

describe('rules API', () => {
	it('lists rules', async () => {
		const rules = [
			{ id: 'r1', name: 'Newsletters', priority: 0, enabled: true, encryptedData: 'x' }
		];
		h.authFetch.mockResolvedValueOnce(json(rules));
		expect(await listRules()).toEqual(rules);
		expect(lastCall()[0]).toBe('/api/rules');
	});

	it('creates a rule with its encrypted definition', async () => {
		h.authFetch.mockResolvedValueOnce(json({ id: 'r1' }));
		expect(await createRule('Newsletters', 2, 'ciphertext')).toEqual({ id: 'r1' });
		const [url, init] = lastCall();
		expect(url).toBe('/api/rules');
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init!.body as string)).toEqual({
			name: 'Newsletters',
			priority: 2,
			encryptedData: 'ciphertext'
		});
	});

	it('updates and deletes a rule by its id, kept inside its path segment', async () => {
		h.authFetch.mockResolvedValue(json({}));
		await updateRule('r/1?x', 'N', 1, false, 'c');
		expect(lastCall()[0]).toBe('/api/rules/r%2F1%3Fx');
		expect(lastCall()[1]?.method).toBe('PUT');
		expect(JSON.parse(lastCall()[1]!.body as string)).toEqual({
			name: 'N',
			priority: 1,
			enabled: false,
			encryptedData: 'c'
		});

		await deleteRule('../aliases/a1');
		expect(lastCall()[0]).toBe('/api/rules/..%2Faliases%2Fa1');
		expect(lastCall()[1]?.method).toBe('DELETE');
	});

	it('reorders by id list', async () => {
		h.authFetch.mockResolvedValueOnce(json({}));
		await reorderRules(['b', 'a']);
		expect(lastCall()[0]).toBe('/api/rules/reorder');
		expect(JSON.parse(lastCall()[1]!.body as string)).toEqual({ ids: ['b', 'a'] });
	});

	it('throws on every failed write so the settings page can say so', async () => {
		h.authFetch.mockResolvedValue(new Response('', { status: 500 }));
		await expect(listRules()).rejects.toThrow('Failed to list rules');
		await expect(createRule('n', 0, 'c')).rejects.toThrow('Failed to create rule');
		await expect(updateRule('r', 'n', 0, true, 'c')).rejects.toThrow('Failed to update rule');
		await expect(deleteRule('r')).rejects.toThrow('Failed to delete rule');
		await expect(reorderRules([])).rejects.toThrow('Failed to reorder rules');
		await expect(saveCustomSieve('s')).rejects.toThrow('Failed to save custom Sieve');
	});

	it('compiles and deploys rules, returning the generated Sieve script', async () => {
		h.authFetch.mockResolvedValueOnce(json({ script: 'require "fileinto";' }));
		const rules = [
			{ name: 'n', enabled: true, logic: 'and' as const, conditions: [], actions: [] }
		];
		expect(await compileAndPush(rules, '')).toBe('require "fileinto";');
		expect(JSON.parse(lastCall()[1]!.body as string)).toEqual({
			rules,
			customSieve: '',
			blockedSenders: []
		});
	});

	it('surfaces the server’s compile error, or a generic one when there is none', async () => {
		h.authFetch.mockResolvedValueOnce(json({ error: 'line 3: unknown action' }, 400));
		await expect(compileAndPush([], '')).rejects.toThrow('line 3: unknown action');

		h.authFetch.mockResolvedValueOnce(new Response('not json', { status: 502 }));
		await expect(compileAndPush([], '')).rejects.toThrow('Failed to compile');

		h.authFetch.mockResolvedValueOnce(json({}, 400));
		await expect(compileAndPush([], '')).rejects.toThrow('Failed to compile');
	});

	it('reads the active and the custom Sieve script, treating a failure as none', async () => {
		h.authFetch.mockResolvedValueOnce(json({ name: 'faral', script: 'keep;' }));
		expect(await getActiveSieve()).toEqual({ name: 'faral', script: 'keep;' });
		h.authFetch.mockResolvedValueOnce(new Response('', { status: 404 }));
		expect(await getActiveSieve()).toEqual({ name: '', script: '' });

		h.authFetch.mockResolvedValueOnce(json({ encryptedScript: 'enc' }));
		expect(await getCustomSieve()).toBe('enc');
		h.authFetch.mockResolvedValueOnce(json({}));
		expect(await getCustomSieve()).toBe('');
		h.authFetch.mockResolvedValueOnce(new Response('', { status: 404 }));
		expect(await getCustomSieve()).toBe('');
	});

	it('saves the custom script encrypted', async () => {
		h.authFetch.mockResolvedValueOnce(json({}));
		await saveCustomSieve('enc');
		expect(lastCall()[0]).toBe('/api/rules/sieve');
		expect(lastCall()[1]?.method).toBe('PUT');
		expect(JSON.parse(lastCall()[1]!.body as string)).toEqual({ encryptedScript: 'enc' });
	});

	it('lists, creates and deletes blocked senders, with the id kept inside its path segment', async () => {
		h.authFetch.mockResolvedValueOnce(json([{ id: 'b1', encryptedData: 'x', createdAt: 't' }]));
		expect(await listBlockedSenders()).toEqual([{ id: 'b1', encryptedData: 'x', createdAt: 't' }]);
		expect(lastCall()[0]).toBe('/api/rules/blocked-senders');

		h.authFetch.mockResolvedValueOnce(json({ id: 'b2' }, 201));
		expect(await createBlockedSender('ciphertext')).toEqual({ id: 'b2' });
		expect(lastCall()[1]?.method).toBe('POST');
		expect(JSON.parse(lastCall()[1]!.body as string)).toEqual({ encryptedData: 'ciphertext' });

		h.authFetch.mockResolvedValueOnce(json({}));
		await deleteBlockedSender('../rules/r1');
		expect(lastCall()[0]).toBe('/api/rules/blocked-senders/..%2Frules%2Fr1');
		expect(lastCall()[1]?.method).toBe('DELETE');
	});

	it('reports blocked sender failures, and the cap in words', async () => {
		h.authFetch.mockResolvedValueOnce(json({}, 500));
		await expect(listBlockedSenders()).rejects.toThrow('Failed to list blocked senders');
		h.authFetch.mockResolvedValueOnce(json({}, 409));
		await expect(createBlockedSender('x')).rejects.toThrow('maximum number of senders');
		h.authFetch.mockResolvedValueOnce(json({}, 500));
		await expect(createBlockedSender('x')).rejects.toThrow('Failed to block sender');
		h.authFetch.mockResolvedValueOnce(json({}, 404));
		await expect(deleteBlockedSender('b1')).rejects.toThrow('Failed to unblock sender');
	});

	it('sends the blocked senders with the deploy', async () => {
		h.authFetch.mockResolvedValueOnce(json({ script: 's' }));
		await compileAndPush([], '', ['a@x.test']);
		expect(JSON.parse(lastCall()[1]!.body as string)).toEqual({
			rules: [],
			customSieve: '',
			blockedSenders: ['a@x.test']
		});
	});
});

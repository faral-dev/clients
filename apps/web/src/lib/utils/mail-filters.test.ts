import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	listRules: vi.fn(),
	listBlockedSenders: vi.fn(),
	createBlockedSender: vi.fn(),
	deleteBlockedSender: vi.fn(),
	compileAndPush: vi.fn()
}));
vi.mock('$lib/api/rules.js', () => h);
// "Encryption" that is visible in the test: enc(x) <-> x.
vi.mock('$lib/vault/settings-crypto.js', () => ({
	encryptBlockedSender: async (a: string) => `enc(${a})`,
	decryptBlockedSender: async (e: string) => {
		const m = /^enc\((.*)\)$/.exec(e);
		if (!m) throw new Error('bad');
		return m[1];
	},
	decryptRule: async (e: string) => {
		if (e === 'broken') throw new Error('bad');
		return { name: e, enabled: true, logic: 'and', conditions: [], actions: [] };
	}
}));

import {
	blockSender,
	deployMailFilters,
	loadBlockedSenders,
	normalizeSenderAddress,
	unblockSender
} from './mail-filters.js';

let stored: { id: string; encryptedData: string; createdAt: string }[];

beforeEach(() => {
	vi.clearAllMocks();
	stored = [];
	let next = 1;
	h.listBlockedSenders.mockImplementation(async () => [...stored]);
	h.createBlockedSender.mockImplementation(async (encryptedData: string) => {
		const entry = { id: `b${next++}`, encryptedData, createdAt: 't' };
		stored.push(entry);
		return entry;
	});
	h.deleteBlockedSender.mockImplementation(async (id: string) => {
		stored = stored.filter((s) => s.id !== id);
	});
	h.listRules.mockResolvedValue([]);
	h.compileAndPush.mockResolvedValue('script');
});

describe('normalizeSenderAddress', () => {
	it('trims and lowercases a plain address', () => {
		expect(normalizeSenderAddress('  Spam@Example.COM ')).toBe('spam@example.com');
	});

	it.each([
		'',
		'spam',
		'spam@',
		'@example.com',
		'a@localhost',
		'Spam <spam@example.com>',
		'<a@x.com>',
		'a@x.com, b@x.com',
		'a b@x.com',
		'a"@x.com',
		`${'a'.repeat(250)}@x.com`
	])('rejects %j', (input) => expect(normalizeSenderAddress(input)).toBeNull());
});

describe('deployMailFilters', () => {
	it('deploys the enabled, readable rules together with the block list', async () => {
		h.listRules.mockResolvedValue([
			{ id: 'r1', enabled: true, encryptedData: 'News' },
			{ id: 'r2', enabled: false, encryptedData: 'Off' },
			{ id: 'r3', enabled: true, encryptedData: 'broken' }
		]);
		stored = [
			{ id: 'b1', encryptedData: 'enc(a@x.test)', createdAt: 't' },
			{ id: 'b2', encryptedData: 'garbage', createdAt: 't' }
		];

		await deployMailFilters();

		const [rules, custom, blocked] = h.compileAndPush.mock.calls[0];
		expect(rules.map((r: { name: string }) => r.name)).toEqual(['News']);
		expect(custom).toBe('');
		expect(blocked).toEqual(['a@x.test']);
	});
});

describe('blockSender', () => {
	it('stores the address encrypted and deploys it', async () => {
		expect(await blockSender(' Spam@Example.com')).toBe('blocked');
		expect(stored.map((s) => s.encryptedData)).toEqual(['enc(spam@example.com)']);
		expect(h.compileAndPush).toHaveBeenCalledWith([], '', ['spam@example.com']);
	});

	it('does not add an address twice', async () => {
		await blockSender('spam@example.com');
		h.compileAndPush.mockClear();
		expect(await blockSender('SPAM@example.com')).toBe('already-blocked');
		expect(stored).toHaveLength(1);
		expect(h.compileAndPush).not.toHaveBeenCalled();
	});

	it('rejects an invalid address before storing anything', async () => {
		await expect(blockSender('not an address')).rejects.toThrow('valid email address');
		expect(h.createBlockedSender).not.toHaveBeenCalled();
	});

	it('removes the entry again when the deploy fails', async () => {
		h.compileAndPush.mockRejectedValueOnce(new Error('Sieve error'));
		await expect(blockSender('spam@example.com')).rejects.toThrow('Sieve error');
		expect(stored).toEqual([]);
	});
});

describe('unblockSender', () => {
	it('removes the entry and deploys without it', async () => {
		await blockSender('a@x.test');
		await blockSender('b@x.test');
		const [a] = await loadBlockedSenders();

		await unblockSender(a);

		expect((await loadBlockedSenders()).map((b) => b.address)).toEqual(['b@x.test']);
		expect(h.compileAndPush).toHaveBeenLastCalledWith([], '', ['b@x.test']);
	});

	it('stores the entry again when the deploy fails', async () => {
		await blockSender('a@x.test');
		const [a] = await loadBlockedSenders();
		h.compileAndPush.mockRejectedValueOnce(new Error('down'));

		await expect(unblockSender(a)).rejects.toThrow('down');
		expect((await loadBlockedSenders()).map((b) => b.address)).toEqual(['a@x.test']);
	});
});

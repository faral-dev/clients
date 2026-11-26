import { beforeEach, describe, expect, it } from 'vitest';
import {
	createTrustStore,
	TRUST_OWNER_KEY,
	TrustStoreConflict,
	trustOwnerMark,
	trustStoreOwnerOf,
	type LocalStorageLike,
	type TrustStoreOwner
} from './trust-store.js';
import { addressOfUserIDs } from './owner-address.js';
import { generateRootSecret, unwrapWithRoot, wrapWithRoot, WRAP_PURPOSE } from './wrap.js';

// The account's trust store, with real wraps under a root secret. The server is a stand-in
// that keeps one blob and a version, as KMS does.

const OWNER = 'anna@example.test';
const ctx = { purpose: WRAP_PURPOSE.trustStore, owner: OWNER };

function browser(
	initial: Record<string, string> = {}
): LocalStorageLike & { map: Map<string, string> } {
	const map = new Map(Object.entries(initial));
	return {
		map,
		get length() {
			return map.size;
		},
		key: (i: number) => [...map.keys()][i] ?? null,
		getItem: (k: string) => map.get(k) ?? null,
		setItem: (k: string, v: string) => void map.set(k, v),
		removeItem: (k: string) => void map.delete(k)
	};
}

let server: { body: Uint8Array; version: number } | null;
let saves: number;
let root: Uint8Array | null;

function storeFor(
	local: LocalStorageLike | null,
	opts: { failLoad?: boolean; raceOnce?: () => Promise<void>; owner?: TrustStoreOwner | null } = {}
) {
	let raced = false;
	return createTrustStore({
		local: () => local,
		load: async () => {
			if (opts.failLoad) throw new Error('offline');
			return server ? { body: server.body, version: server.version } : null;
		},
		save: async (body, version) => {
			if (opts.raceOnce && !raced) {
				raced = true;
				await opts.raceOnce();
			}
			if ((server?.version ?? 0) !== version) throw new TrustStoreConflict();
			server = { body, version: version + 1 };
			saves++;
			return server.version;
		},
		seal: async (plain) => (root ? wrapWithRoot(root, plain, ctx) : null),
		open: async (blob) => unwrapWithRoot(root!, blob, ctx),
		...(opts.owner !== undefined ? { owner: () => opts.owner ?? null } : {})
	});
}

async function serverEntries(): Promise<Record<string, string>> {
	return JSON.parse(new TextDecoder().decode(await unwrapWithRoot(root!, server!.body, ctx)))
		.entries;
}

beforeEach(() => {
	server = null;
	saves = 0;
	root = generateRootSecret();
});

describe('the account trust store', () => {
	it('writes this browser pins to the account, and a new browser gets them', async () => {
		const first = browser({
			'faral:key-pin:bob@example.test': '{"fingerprint":"aa"}',
			'faral:theme': 'dark'
		});
		const a = storeFor(first);
		await a.hydrate();
		expect(await serverEntries()).toEqual({
			'faral:key-pin:bob@example.test': '{"fingerprint":"aa"}'
		});

		const second = browser();
		const b = storeFor(second);
		await b.hydrate();
		expect(b.storage().getItem('faral:key-pin:bob@example.test')).toBe('{"fingerprint":"aa"}');
		expect(second.map.get('faral:key-pin:bob@example.test')).toBe('{"fingerprint":"aa"}');
		expect(saves).toBe(1); // the second browser had nothing to add
	});

	it('adds a new pin to the account as soon as it is made', async () => {
		const s = storeFor(browser());
		await s.hydrate();
		s.storage().setItem('faral:key-pin:carol@example.test', '{"fingerprint":"cc"}');
		s.storage().setItem('faral:key-pin:carol@example.test', '{"fingerprint":"cc"}'); // unchanged: no second write
		await s.settled();
		expect(await serverEntries()).toEqual({
			'faral:key-pin:carol@example.test': '{"fingerprint":"cc"}'
		});
		expect(saves).toBe(1);
	});

	it('keeps what is not a pin out of the account', async () => {
		const local = browser();
		const s = storeFor(local);
		await s.hydrate();
		s.storage().setItem('faral:theme', 'dark');
		await s.settled();
		expect(server).toBeNull();
		expect(s.storage().getItem('faral:theme')).toBe('dark');
	});

	// Two browsers pin different people at the same time. Neither pin may be lost.
	it('merges instead of overwriting when another browser wrote first', async () => {
		const a = storeFor(browser());
		await a.hydrate();
		a.storage().setItem('faral:key-pin:bob@example.test', 'B');
		await a.settled();

		// Browser b hydrated before a's write, then writes while a writes again.
		const bLocal = browser();
		const b = storeFor(bLocal, {
			raceOnce: async () => {
				a.storage().setItem('faral:key-pin:dave@example.test', 'D');
				await a.settled();
			}
		});
		await b.hydrate();
		b.storage().setItem('faral:key-pin:carol@example.test', 'C');
		await b.settled();

		expect(await serverEntries()).toEqual({
			'faral:key-pin:bob@example.test': 'B',
			'faral:key-pin:carol@example.test': 'C',
			'faral:key-pin:dave@example.test': 'D'
		});
		expect(bLocal.map.get('faral:key-pin:dave@example.test')).toBe('D');
	});

	// The server serves an older copy, or a blob it made. Nothing this browser holds is lost.
	it('never drops a local pin because the account copy lacks it or cannot be opened', async () => {
		const local = browser({ 'faral:key-pin:bob@example.test': 'B' });
		server = {
			body: await wrapWithRoot(
				root!,
				new TextEncoder().encode(JSON.stringify({ v: 1, entries: {} })),
				ctx
			),
			version: 4
		};
		const s = storeFor(local);
		await s.hydrate();
		expect(s.storage().getItem('faral:key-pin:bob@example.test')).toBe('B');
		expect((await serverEntries())['faral:key-pin:bob@example.test']).toBe('B');

		// A blob wrapped under another root is not this account's: nothing is taken from it.
		const foreign = await wrapWithRoot(
			generateRootSecret(),
			new TextEncoder().encode(
				JSON.stringify({
					v: 1,
					entries: {
						'faral:key-pin:bob@example.test': 'EVIL',
						'faral:key-pin:eve@example.test': 'E'
					}
				})
			),
			ctx
		);
		server = { body: foreign, version: 9 };
		const t = storeFor(browser({ 'faral:key-pin:bob@example.test': 'B' }));
		await t.hydrate();
		expect(t.storage().getItem('faral:key-pin:bob@example.test')).toBe('B');
		expect(t.storage().getItem('faral:key-pin:eve@example.test')).toBeNull();
	});

	it('does not let the account copy replace a pin this browser already has', async () => {
		server = {
			body: await wrapWithRoot(
				root!,
				new TextEncoder().encode(
					JSON.stringify({
						v: 1,
						entries: {
							'faral:key-pin:bob@example.test': 'OTHER',
							'not-a-pin': 'x',
							'faral:key-pin:n@example.test': 5
						}
					})
				),
				ctx
			),
			version: 1
		};
		const local = browser({ 'faral:key-pin:bob@example.test': 'MINE' });
		const s = storeFor(local);
		await s.hydrate();
		expect(s.storage().getItem('faral:key-pin:bob@example.test')).toBe('MINE');
		expect(s.storage().getItem('not-a-pin')).toBeNull();
		expect(s.storage().getItem('faral:key-pin:n@example.test')).toBeNull();
	});

	it('works from the browser alone while the account root is not in hand, when offline, and without storage', async () => {
		root = null;
		const noRoot = storeFor(browser({ 'faral:key-pin:bob@example.test': 'B' }));
		await noRoot.hydrate();
		noRoot.storage().setItem('faral:key-pin:carol@example.test', 'C');
		await noRoot.settled();
		expect(server).toBeNull();
		expect(noRoot.storage().getItem('faral:key-pin:carol@example.test')).toBe('C');

		root = generateRootSecret();
		const offline = storeFor(browser({ 'faral:key-pin:bob@example.test': 'B' }), {
			failLoad: true
		});
		await offline.hydrate();
		expect(offline.storage().getItem('faral:key-pin:bob@example.test')).toBe('B');

		const noStorage = storeFor(null);
		await noStorage.hydrate();
		noStorage.storage().setItem('faral:key-pin:bob@example.test', 'B');
		await noStorage.settled();
		expect(noStorage.storage().getItem('faral:key-pin:bob@example.test')).toBe('B');
		expect((await serverEntries())['faral:key-pin:bob@example.test']).toBe('B');
	});

	it('holds a pin made before the account copy was merged, and writes it afterwards', async () => {
		const s = storeFor(browser());
		s.storage().setItem('faral:key-pin:bob@example.test', 'B');
		expect(saves).toBe(0);
		await s.hydrate();
		expect(await serverEntries()).toEqual({ 'faral:key-pin:bob@example.test': 'B' });
	});
});

// The owner of an organization, as the admin portal remembers it. The entry kind is newer than
// the store: a copy without one must still be read, and the entry must reach other browsers.
describe('the remembered owner of an organization', () => {
	const KEY = 'faral:org-owner:0b6d2c1e-4c1a-4b1e-9f1a-1c2d3e4f5a6b';
	const VALUE = JSON.stringify({ address: 'owner@example.test', fingerprint: 'aa'.repeat(32) });

	it('is kept in the account and reaches another browser of the account', async () => {
		const first = storeFor(browser());
		await first.hydrate();
		first.storage().setItem('faral:key-pin:bob@example.test', 'B');
		first.storage().setItem(KEY, VALUE);
		await first.settled();
		expect((await serverEntries())[KEY]).toBe(VALUE);

		const second = storeFor(browser());
		await second.hydrate();
		expect(second.storage().getItem(KEY)).toBe(VALUE);
	});

	it('is absent from a copy that was written before the entry existed, and that copy is still read', async () => {
		const older = storeFor(browser());
		await older.hydrate();
		older.storage().setItem('faral:key-pin:bob@example.test', 'B');
		await older.settled();

		const now = storeFor(browser());
		await now.hydrate();
		expect(now.storage().getItem(KEY)).toBeNull();
		expect(now.storage().getItem('faral:key-pin:bob@example.test')).toBe('B');
	});
});

// An address that was deleted and made again is a new account with a new identity. The browser
// of the earlier account still holds that account's pins.
describe('entries of an earlier account', () => {
	const NOW: TrustStoreOwner = { address: OWNER, fingerprint: 'aa'.repeat(32) };
	const MARK = trustOwnerMark(NOW);
	const pinOf = (fingerprint: string) =>
		JSON.stringify({ fingerprint, since: '2026-11-17T00:00:00.000Z' });
	const EARLIER = {
		[`faral:key-pin:${OWNER}`]: pinOf('bb'.repeat(20)),
		'faral:key-pin:bob@example.test': pinOf('cc'.repeat(20)),
		'faral:key-newest:bob@example.test': '{"fingerprint":"dd","created":1}',
		'faral:org-key-pin:org-1': 'EE',
		'faral:theme': 'dark'
	};

	it('are discarded when the storage is not marked for this account, and never reach the account', async () => {
		const local = browser(EARLIER);
		const store = storeFor(local, { owner: NOW });
		await store.hydrate();

		expect(store.storage().getItem('faral:key-pin:bob@example.test')).toBeNull();
		expect([...local.map.keys()].sort()).toEqual(['faral:theme', TRUST_OWNER_KEY].sort());
		expect(local.map.get(TRUST_OWNER_KEY)).toBe(MARK);
		expect(server).toBeNull();

		// What the new account pins from here on is kept and written.
		store.storage().setItem('faral:key-pin:bob@example.test', pinOf('ff'.repeat(32)));
		await store.settled();
		expect(await serverEntries()).toEqual({
			'faral:key-pin:bob@example.test': pinOf('ff'.repeat(32)),
			[TRUST_OWNER_KEY]: MARK
		});
	});

	// The admin portal: its storage holds identities of other people and none for its own address.
	it('are discarded even when they say nothing about the own address', async () => {
		const local = browser({
			'faral:key-pin:bob@example.test': pinOf('cc'.repeat(20)),
			'faral:org-key-pin:org-1': 'EE'
		});
		const store = storeFor(local, { owner: NOW });
		await store.hydrate();
		expect(store.storage().getItem('faral:key-pin:bob@example.test')).toBeNull();
		expect(store.storage().getItem('faral:org-key-pin:org-1')).toBeNull();
		expect(server).toBeNull();
	});

	it('are discarded when the storage is marked for another account', async () => {
		const local = browser({
			'faral:key-pin:bob@example.test': pinOf('cc'.repeat(20)),
			[TRUST_OWNER_KEY]: 'bb'.repeat(32)
		});
		const store = storeFor(local, { owner: NOW });
		await store.hydrate();
		expect(store.storage().getItem('faral:key-pin:bob@example.test')).toBeNull();
		expect(local.map.get(TRUST_OWNER_KEY)).toBe(MARK);
	});

	it('are not read when the storage cannot remove them', async () => {
		const local = browser(EARLIER);
		delete (local as { removeItem?: unknown }).removeItem;
		const store = storeFor(local, { owner: NOW });
		await store.hydrate();
		expect(store.storage().getItem('faral:key-pin:bob@example.test')).toBeNull();
		expect(server).toBeNull();
	});

	it('are not taken from a copy that such a browser wrote into the account, and that copy is replaced', async () => {
		// The earlier account's browser signed in without this check and wrote its entries.
		await storeFor(browser(EARLIER)).hydrate();
		expect(Object.keys(await serverEntries())).toContain('faral:key-pin:bob@example.test');

		const local = browser();
		const store = storeFor(local, { owner: NOW });
		await store.hydrate();
		expect(store.storage().getItem('faral:key-pin:bob@example.test')).toBeNull();
		expect(local.map.has('faral:key-pin:bob@example.test')).toBe(false);
		expect(await serverEntries()).toEqual({ [TRUST_OWNER_KEY]: MARK });
	});

	// Production, 2026-11-18: a new account signed in on a browser of an earlier account before
	// browsers were marked. Its copy pins the new account's own identity and the earlier
	// account's identities for everybody else.
	const UNMARKED_COPY = {
		[`faral:key-pin:${OWNER}`]: pinOf(NOW.fingerprint),
		'faral:key-pin:bob@example.test': pinOf('cc'.repeat(20)),
		'faral:mailbox-key-certified:hello@example.test': 'org-of-before'
	};

	it('are not taken from a copy without the mark of this account, even when it pins the own identity', async () => {
		await storeFor(browser(UNMARKED_COPY)).hydrate();
		expect(Object.keys(await serverEntries())).toContain(
			'faral:mailbox-key-certified:hello@example.test'
		);

		const local = browser();
		const store = storeFor(local, { owner: NOW });
		await store.hydrate();
		expect(store.storage().getItem('faral:mailbox-key-certified:hello@example.test')).toBeNull();
		expect(store.storage().getItem('faral:key-pin:bob@example.test')).toBeNull();
		expect(await serverEntries()).toEqual({ [TRUST_OWNER_KEY]: MARK });
	});

	it('are discarded from a browser that merged such a copy under the earlier form of the mark', async () => {
		await storeFor(browser(UNMARKED_COPY)).hydrate();
		const local = browser({ ...UNMARKED_COPY, [TRUST_OWNER_KEY]: NOW.fingerprint });
		const store = storeFor(local, { owner: NOW });
		await store.hydrate();
		expect(store.storage().getItem('faral:mailbox-key-certified:hello@example.test')).toBeNull();
		expect([...local.map.keys()]).toEqual([TRUST_OWNER_KEY]);
		expect(local.map.get(TRUST_OWNER_KEY)).toBe(MARK);
		expect(await serverEntries()).toEqual({ [TRUST_OWNER_KEY]: MARK });
	});

	it('are not taken from a copy under the mark of another account', async () => {
		const earlier: TrustStoreOwner = { address: OWNER, fingerprint: 'bb'.repeat(32) };
		await storeFor(
			browser({
				'faral:key-pin:bob@example.test': pinOf('cc'.repeat(32)),
				[TRUST_OWNER_KEY]: trustOwnerMark(earlier)
			}),
			{ owner: earlier }
		).hydrate();
		expect((await serverEntries())[TRUST_OWNER_KEY]).toBe(trustOwnerMark(earlier));

		const store = storeFor(browser(), { owner: NOW });
		await store.hydrate();
		expect(store.storage().getItem('faral:key-pin:bob@example.test')).toBeNull();
		expect(await serverEntries()).toEqual({ [TRUST_OWNER_KEY]: MARK });
	});

	it('keeps the entries of a browser that is marked for this account, and merges the account copy', async () => {
		const other = {
			[`faral:key-pin:${OWNER}`]: pinOf(NOW.fingerprint.toUpperCase()),
			'faral:key-pin:bob@example.test': pinOf('cc'.repeat(32))
		};
		await storeFor(browser({ ...other, [TRUST_OWNER_KEY]: MARK }), { owner: NOW }).hydrate();

		const marked = browser({
			'faral:key-pin:carol@example.test': pinOf('dd'.repeat(32)),
			[TRUST_OWNER_KEY]: MARK.toUpperCase()
		});
		const store = storeFor(marked, { owner: NOW });
		await store.hydrate();
		expect(store.storage().getItem('faral:key-pin:carol@example.test')).not.toBeNull();
		expect(store.storage().getItem('faral:key-pin:bob@example.test')).toBe(
			other['faral:key-pin:bob@example.test']
		);
		// The account's copy carries the mark; it is not handed out as a trust entry.
		expect((await serverEntries())[TRUST_OWNER_KEY]).toBe(MARK);
		expect(Object.keys(await serverEntries()).sort()).toEqual(
			[...Object.keys(other), 'faral:key-pin:carol@example.test', TRUST_OWNER_KEY].sort()
		);
	});

	it('gives a browser of the same account that was never marked what the account holds', async () => {
		const mine = { 'faral:key-pin:bob@example.test': pinOf('cc'.repeat(32)) };
		await storeFor(browser({ ...mine, [TRUST_OWNER_KEY]: MARK }), { owner: NOW }).hydrate();

		const unmarked = browser(mine);
		const store = storeFor(unmarked, { owner: NOW });
		await store.hydrate();
		expect(store.storage().getItem('faral:key-pin:bob@example.test')).toBe(
			mine['faral:key-pin:bob@example.test']
		);
		expect(unmarked.map.get(TRUST_OWNER_KEY)).toBe(MARK);
	});

	it('changes nothing while nobody is signed in', async () => {
		const local = browser(EARLIER);
		const store = storeFor(local, { owner: null });
		await store.hydrate();
		expect(store.storage().getItem('faral:key-pin:bob@example.test')).not.toBeNull();
		expect(local.map.has(TRUST_OWNER_KEY)).toBe(false);
	});
});

describe('the owner of a Master key', () => {
	it('is the address its user ID names, with or without the master+ form', () => {
		expect(addressOfUserIDs(['Anna <master+Anna@Example.Test>'])).toBe('anna@example.test');
		expect(addressOfUserIDs(['Anna <anna@example.test>'])).toBe('anna@example.test');
		expect(addressOfUserIDs(['no address here'])).toBeNull();
		expect(addressOfUserIDs([])).toBeNull();
	});

	it('pairs the address with the lower-case fingerprint, and is null without a key or an address', () => {
		const key = (ids: string[]) => ({ getUserIDs: () => ids, getFingerprint: () => 'ABCD' });
		expect(trustStoreOwnerOf(key(['Anna <master+anna@example.test>']))).toEqual({
			address: 'anna@example.test',
			fingerprint: 'abcd'
		});
		expect(trustStoreOwnerOf(key(['nothing']))).toBeNull();
		expect(trustStoreOwnerOf(null)).toBeNull();
	});
});

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as pgp from 'openpgp';
import { publishedKeys, testAccount, testPostQuantumKey } from '$lib/testing/account.js';

// Sharing on the Drive key tree (phase 5) with real WebCrypto and real OpenPGP keys: member rows
// (encrypted to the member, signed by the owner, bound to node, version and member), rotation
// when someone loses access, and successor rows that keep a document's history readable. The
// server is a stand-in that keeps rows the way drive_node_keys does and serves the owner's and the
// member's key paths.
const h = vi.hoisted(() => {
	class APIError extends Error {
		constructor(
			public status: number,
			message: string
		) {
			super(message);
		}
	}
	type Row = {
		node_id: string;
		key_version: number;
		holder_type: string;
		holder_id: string;
		holder_key_version?: number | null;
		wrapped_key: string;
		created_by?: string;
		created_by_email?: string;
	};
	type Node = {
		id: string;
		owner: string;
		parent: string | null;
		version: number | null;
		isFolder: boolean;
		isDoc: boolean;
	};
	return {
		APIError,
		me: '',
		people: {} as Record<string, { id: string; email: string; priv?: unknown; armor?: string }>,
		rootKeys: new Map<string, CryptoKey>(),
		versions: new Map<string, number>(),
		nodes: new Map<string, Node>(),
		rows: [] as Row[],
		noContentKey: false,
		fail: new Set<string>(),
		// What each person published for others to check their keys with (key-trust.ts): the
		// Master public key and its statement for the Content key. A person who published
		// nothing is not shared with.
		published: new Map<string, unknown>()
	};
});

const notFound = () => new h.APIError(404, 'not found');
const emailOf = (id: string) => Object.values(h.people).find((p) => p.id === id)!.email;

/** The tree row of a node at its current version. */
function treeRow(id: string) {
	const n = h.nodes.get(id)!;
	return h.rows.find(
		(r) =>
			r.node_id === id &&
			r.key_version === n.version &&
			(r.holder_type === 'root' || r.holder_type === 'parent')
	);
}

vi.mock('$lib/api/client.js', () => ({
	APIError: h.APIError,
	api: {
		get: async (path: string) => {
			const email = decodeURIComponent(path.split('/').pop()!);
			if (path.includes('/certifications/')) {
				const published = h.published.get(email);
				if (!published) throw notFound();
				return published;
			}
			const person = Object.values(h.people).find((p) => p.email === email);
			if (!person) throw notFound();
			return { public_key_armor: person.armor };
		}
	}
}));
vi.mock('$lib/vault/vault.svelte.js', () => ({
	vault: {
		ensureContentKey: async () => true,
		get contentPrivateKey() {
			return h.noContentKey ? null : Object.values(h.people).find((p) => p.id === h.me)!.priv;
		}
	}
}));
vi.mock('$lib/kms/content-crypto.js', () => ({
	getOrCreateContentKey: async (ref: string) => {
		if (!h.rootKeys.has(ref)) {
			h.rootKeys.set(
				ref,
				await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
					'encrypt',
					'decrypt'
				])
			);
		}
		return h.rootKeys.get(ref)!;
	}
}));
vi.mock('$lib/kms/keyring.js', () => ({
	keyring: {
		loadNodeVersion: async (id: string) => h.versions.get(`${h.me}:${id}`) ?? null,
		storeNodeVersion: async (id: string, v: number) => void h.versions.set(`${h.me}:${id}`, v)
	}
}));
vi.mock('$lib/api/drive.js', () => {
	// The member's path: tree rows from the node up to the nearest node they hold a row on.
	const memberPath = (id: string) => {
		const path = [];
		for (let cur: string | null = id; cur; cur = h.nodes.get(cur)!.parent) {
			const n = h.nodes.get(cur)!;
			const mine = h.rows.find(
				(r) =>
					r.node_id === cur &&
					r.key_version === n.version &&
					r.holder_type === 'user' &&
					r.holder_id === h.me
			);
			if (mine) return [...path, mine];
			const tree = treeRow(cur);
			if (tree) path.push(tree);
		}
		return null;
	};
	return {
		getPendingKeys: async () => ({ owner_id: h.me, root_key_version: 1, pending: [] }),
		getKeyPath: async (id: string) => {
			if (h.fail.has('keyPath')) throw new h.APIError(500, 'boom');
			if (h.nodes.get(id)?.owner !== h.me) throw notFound();
			const path = [];
			for (let cur: string | null = id; cur; cur = h.nodes.get(cur)!.parent) {
				const row = treeRow(cur);
				if (row) path.push(row);
			}
			return { path };
		},
		getSharedKeyPath: async (id: string) => {
			const path = memberPath(id);
			if (!path) throw notFound();
			return { path };
		},
		getSuccessors: async (id: string) => {
			if (h.fail.has('successors')) throw new h.APIError(500, 'boom');
			if (h.nodes.get(id)?.owner !== h.me) throw notFound();
			return {
				successors: h.rows.filter((r) => r.node_id === id && r.holder_type === 'successor')
			};
		},
		getSharedSuccessors: async (id: string) => {
			if (!memberPath(id)) throw notFound();
			return {
				successors: h.rows.filter((r) => r.node_id === id && r.holder_type === 'successor')
			};
		}
	};
});

import {
	buildRotation,
	KeyRollbackError,
	makeMemberRow,
	memberRowFor,
	myUserId,
	newNodeKey,
	nodeKey,
	resetDriveKeys,
	type Rotation,
	type SubtreeEntry
} from './drive-keys.js';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function sameKey(a: CryptoKey, b: CryptoKey): Promise<boolean> {
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, a, new Uint8Array([1, 2, 3]));
	try {
		await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, b, ct);
		return true;
	} catch {
		return false;
	}
}

function as(person: 'alice' | 'bob' | 'carol' | 'mallory') {
	h.me = h.people[person].id;
	resetDriveKeys();
}

/** Create a keyed node as the current user and store it the way the server would. */
async function create(id: string, parent: string | null, kind: 'folder' | 'doc' | 'file' = 'file') {
	const made = await newNodeKey(
		id,
		parent ? { id: parent, key_version: h.nodes.get(parent)!.version! } : null
	);
	h.nodes.set(id, {
		id,
		owner: h.me,
		parent,
		version: 1,
		isFolder: kind === 'folder',
		isDoc: kind === 'doc'
	});
	h.rows.push({ ...made.tree_row, node_id: id, key_version: 1 });
	return made.key;
}

/** Share a node with someone, as the current user (its owner). */
async function share(id: string, person: 'bob' | 'carol') {
	const member = h.people[person];
	const version = h.nodes.get(id)!.version!;
	const wrapped = await memberRowFor({ id, key_version: version }, member);
	h.rows.push({
		node_id: id,
		key_version: version,
		holder_type: 'user',
		holder_id: member.id,
		wrapped_key: wrapped,
		created_by: h.me,
		created_by_email: emailOf(h.me)
	});
}

/** The subtree as GET /drive/files/{id}/subtree returns it: parents first, with members. */
function subtree(rootId: string): SubtreeEntry[] {
	const out: SubtreeEntry[] = [];
	const queue = [rootId];
	while (queue.length) {
		const id = queue.shift()!;
		const n = h.nodes.get(id)!;
		out.push({
			id,
			parent_id: n.parent,
			is_folder: n.isFolder,
			is_doc: n.isDoc,
			key_version: n.version,
			trashed: false,
			tree_key: n.version == null ? null : (treeRow(id) as SubtreeEntry['tree_key']),
			members: h.rows
				.filter((r) => r.node_id === id && r.key_version === n.version && r.holder_type === 'user')
				.map((r) => ({ user_id: r.holder_id, email: emailOf(r.holder_id) }))
		});
		for (const c of h.nodes.values()) if (c.parent === id) queue.push(c.id);
	}
	return out;
}

/** Apply a rotation the way the server does (internal/drive/rotate.go). */
function apply(rot: Rotation, revoked?: string) {
	for (const rn of rot.nodes) {
		const to = rn.from_version + 1;
		h.rows = h.rows.filter((r) => r.node_id !== rn.node_id || r.holder_type === 'successor');
		h.nodes.get(rn.node_id)!.version = to;
		h.rows.push({ ...rn.tree_row, node_id: rn.node_id, key_version: to });
		for (const m of rn.members) {
			h.rows.push({
				node_id: rn.node_id,
				key_version: to,
				holder_type: 'user',
				holder_id: m.user_id,
				wrapped_key: m.wrapped_key,
				created_by: h.me,
				created_by_email: emailOf(h.me)
			});
		}
		if (rn.successor) {
			h.rows.push({
				node_id: rn.node_id,
				key_version: rn.from_version,
				holder_type: 'successor',
				holder_id: rn.node_id,
				holder_key_version: to,
				wrapped_key: rn.successor
			});
		}
	}
	for (const c of rot.children) {
		const v = h.nodes.get(c.node_id)!.version;
		h.rows = h.rows.filter(
			(r) => !(r.node_id === c.node_id && (r.holder_type === 'root' || r.holder_type === 'parent'))
		);
		h.rows.push({ ...c.tree_row, node_id: c.node_id, key_version: v! });
	}
	if (revoked)
		h.rows = h.rows.filter((r) => !(r.holder_type === 'user' && r.holder_id === revoked));
}

beforeAll(async () => {
	const names = ['alice', 'bob', 'carol', 'mallory'];
	for (const [i, name] of names.entries()) {
		const email = `${name}@example.com`;
		const account = await testAccount(email);
		h.people[name] = {
			id: `${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}${i + 1}-1111-4111-8111-111111111111`,
			email,
			priv: account.content.priv,
			armor: account.content.pubArmor
		};
		h.published.set(email, await publishedKeys(account));
	}
}, 30000);

beforeEach(() => {
	h.noContentKey = false;
	h.fail.clear();
	h.nodes.clear();
	h.rows = [];
	h.versions.clear();
	h.rootKeys.clear();
	as('alice');
});

const F = ID(1),
	S = ID(2),
	D = ID(3),
	P = ID(4),
	L = ID(5),
	G = ID(6);

describe('member rows', () => {
	it('lets a member read what is shared with them, and only that', async () => {
		await create(F, null, 'folder');
		const pKey = await create(P, F);
		await create(G, null);
		await share(F, 'bob');

		as('bob');
		// The file's key comes through the folder's tree row, unwrapped with Bob's own row on F.
		expect(await sameKey(await nodeKey({ id: P, key_version: 1 }), pKey)).toBe(true);
		// G isn't shared: there is no path for Bob.
		await expect(nodeKey({ id: G, key_version: 1 })).rejects.toThrow('not found');
		// Carol has no row at all.
		as('carol');
		await expect(nodeKey({ id: P, key_version: 1 })).rejects.toThrow('not found');
	});

	// The server holds Bob's public key and could make a row with a key it knows; the owner's
	// signature over node, version and member is what stops that.
	describe('refuses a row the owner did not make for this member, node and version', () => {
		async function setup() {
			await create(F, null, 'folder');
			await create(P, F);
		}
		async function bobReads(row: {
			wrapped_key: string;
			key_version?: number;
			node_id?: string;
			created_by_email?: string;
		}) {
			h.rows.push({
				node_id: row.node_id ?? F,
				key_version: row.key_version ?? 1,
				holder_type: 'user',
				holder_id: h.people.bob.id,
				wrapped_key: row.wrapped_key,
				created_by: h.people.alice.id,
				created_by_email: row.created_by_email ?? 'alice@example.com'
			});
			as('bob');
			return nodeKey({ id: P, key_version: 1 });
		}
		const raw = () => crypto.getRandomValues(new Uint8Array(32));

		it('signed by someone else', async () => {
			await setup();
			as('mallory');
			const forged = await makeMemberRow(F, 1, h.people.bob, raw());
			await expect(bobReads({ wrapped_key: forged })).rejects.toThrow();
		});

		it('not signed at all', async () => {
			await setup();
			const payload = new Uint8Array(68);
			const unsigned = (await pgp.encrypt({
				message: await pgp.createMessage({ binary: payload }),
				encryptionKeys: await pgp.readKey({ armoredKey: h.people.bob.armor! }),
				format: 'binary'
			})) as Uint8Array;
			await expect(
				bobReads({ wrapped_key: Buffer.from(unsigned).toString('base64') })
			).rejects.toThrow();
		});

		it('made for another member', async () => {
			await setup();
			// Encrypted to Bob, but bound to Carol: a row moved from Carol's slot.
			const forCarol = await makeMemberRow(
				F,
				1,
				{ id: h.people.carol.id, email: h.people.bob.email },
				raw()
			);
			await expect(bobReads({ wrapped_key: forCarol })).rejects.toThrow(
				'another node, version or member'
			);
		});

		it('made for another node', async () => {
			await setup();
			const forG = await makeMemberRow(G, 1, h.people.bob, raw());
			await expect(bobReads({ wrapped_key: forG })).rejects.toThrow(
				'another node, version or member'
			);
		});

		it('made for another version', async () => {
			await setup();
			const v2 = await makeMemberRow(F, 2, h.people.bob, raw());
			await expect(bobReads({ wrapped_key: v2 })).rejects.toThrow(
				'another node, version or member'
			);
		});

		it('without its sharer, or held by someone else', async () => {
			await setup();
			const good = await makeMemberRow(F, 1, h.people.bob, raw());
			await expect(bobReads({ wrapped_key: good, created_by_email: '' })).rejects.toThrow(
				'without its sharer'
			);
		});
	});
});

describe('rotation', () => {
	// F (shared with Bob and Carol) holds S, which holds the document D; F also holds the file P
	// and the legacy file L.
	async function tree() {
		const keys = {
			F: await create(F, null, 'folder'),
			S: await create(S, F, 'folder'),
			D: await create(D, S, 'doc'),
			P: await create(P, F)
		};
		h.nodes.set(L, { id: L, owner: h.me, parent: F, version: null, isFolder: false, isDoc: false });
		await share(F, 'bob');
		await share(F, 'carol');
		return keys;
	}

	it('rotates folders and documents, re-wraps the rest, and drops the revoked member', async () => {
		const before = await tree();
		const { rotation, applied } = await buildRotation(subtree(F), null, h.people.bob.id);

		expect(rotation.nodes.map((n) => n.node_id).sort()).toEqual([F, S, D].sort());
		for (const n of rotation.nodes) expect(n.from_version).toBe(1);
		const byId = Object.fromEntries(rotation.nodes.map((n) => [n.node_id, n]));
		expect(byId[F].members.map((m) => m.user_id)).toEqual([h.people.carol.id]);
		expect(byId[F].tree_row).toMatchObject({ holder_type: 'root', holder_id: h.people.alice.id });
		expect(byId[S].tree_row).toMatchObject({
			holder_type: 'parent',
			holder_id: F,
			holder_key_version: 2
		});
		expect(byId[D].tree_row).toMatchObject({
			holder_type: 'parent',
			holder_id: S,
			holder_key_version: 2
		});
		// Only a document keeps its old key, as a successor row.
		expect(byId[D].successor).toBeTruthy();
		expect(byId[F].successor).toBeUndefined();
		expect(byId[S].successor).toBeUndefined();
		// The plain file keeps its key under F's new one; the legacy file has no key to carry.
		expect(rotation.children.map((c) => c.node_id)).toEqual([P]);
		expect(rotation.children[0].tree_row).toMatchObject({
			holder_type: 'parent',
			holder_id: F,
			holder_key_version: 2
		});

		apply(rotation, h.people.bob.id);
		applied();

		// The owner, on another device: new keys for F, S and D, the same one for P, and D's old
		// version through its successor row.
		as('alice');
		expect(await sameKey(await nodeKey({ id: P, key_version: 1 }), before.P)).toBe(true);
		expect(await sameKey(await nodeKey({ id: F, key_version: 2 }), before.F)).toBe(false);
		const d2 = await nodeKey({ id: D, key_version: 2 });
		expect(await sameKey(d2, before.D)).toBe(false);
		expect(await sameKey(await nodeKey({ id: D, key_version: 1 }), before.D)).toBe(true);

		// Carol keeps access, to the new keys and the document's history.
		as('carol');
		expect(await sameKey(await nodeKey({ id: D, key_version: 2 }), d2)).toBe(true);
		expect(await sameKey(await nodeKey({ id: D, key_version: 1 }), before.D)).toBe(true);
		expect(await sameKey(await nodeKey({ id: P, key_version: 1 }), before.P)).toBe(true);

		// Bob has nothing left.
		as('bob');
		await expect(nodeKey({ id: D, key_version: 2 })).rejects.toThrow('not found');
	});

	it('places the subtree root where it goes, and caches the new keys once applied', async () => {
		await tree();
		await create(G, null, 'folder');
		const { rotation, applied } = await buildRotation(subtree(S), { id: G, key_version: 1 });
		const root = rotation.nodes.find((n) => n.node_id === S)!;
		expect(root.tree_row).toMatchObject({
			holder_type: 'parent',
			holder_id: G,
			holder_key_version: 1
		});
		// Nobody is revoked: S's members (none) and D's carry over as they are.
		expect(root.members).toEqual([]);

		apply(rotation);
		h.nodes.get(S)!.parent = G;
		applied();
		// Cached: no key path needed for the new version on this device.
		expect(await nodeKey({ id: D, key_version: 2 })).toBeTruthy();
	});

	it('chains successors across several rotations', async () => {
		const before = await tree();
		for (let i = 0; i < 2; i++) {
			const { rotation, applied } = await buildRotation(subtree(F), null);
			apply(rotation);
			applied();
		}
		as('carol');
		expect(await sameKey(await nodeKey({ id: D, key_version: 1 }), before.D)).toBe(true);
	});

	it('refuses a subtree that lists a child before its parent', async () => {
		await tree();
		const [f, ...rest] = subtree(F);
		const d = rest.find((e) => e.id === D)!;
		const sub = rest.find((e) => e.id === S)!;
		await expect(buildRotation([f, d, sub], null)).rejects.toThrow('parents before their children');
	});

	// After a rotation the server can't go back to serving the old version to this device.
	it('refuses the old version once the new one was seen', async () => {
		await tree();
		const oldRows = [...h.rows];
		const { rotation } = await buildRotation(subtree(F), null);
		apply(rotation);
		as('carol');
		await nodeKey({ id: F, key_version: 2 });
		h.rows = oldRows;
		h.nodes.get(F)!.version = 1;
		resetDriveKeys();
		await expect(nodeKey({ id: F, key_version: 1 })).rejects.toBeInstanceOf(KeyRollbackError);
	});
});

describe('failures', () => {
	it('reports the caller, and passes key path errors other than 404 on', async () => {
		expect(await myUserId()).toBe(h.people.alice.id);
		await create(F, null, 'folder');
		resetDriveKeys();
		h.fail.add('keyPath');
		await expect(nodeKey({ id: F, key_version: 1 })).rejects.toThrow('boom');
	});

	it('needs the Content key to make or read a member row', async () => {
		await create(F, null, 'folder');
		await create(P, F);
		await share(F, 'bob');
		h.noContentKey = true;
		await expect(memberRowFor({ id: F, key_version: 1 }, h.people.carol)).rejects.toThrow(
			'Content key not available'
		);
		as('bob');
		await expect(nodeKey({ id: P, key_version: 1 })).rejects.toThrow('Content key not available');
	});

	it('retries a public key lookup that failed', async () => {
		const raw = crypto.getRandomValues(new Uint8Array(32));
		const dave = { id: ID(99), email: 'dave@example.com' };
		const account = await testAccount(dave.email);
		h.published.set(dave.email, await publishedKeys(account));
		await expect(makeMemberRow(F, 1, dave, raw)).rejects.toThrow('not found');
		h.people.dave = { ...dave, armor: account.content.pubArmor };
		await expect(makeMemberRow(F, 1, dave, raw)).resolves.toBeTruthy();
		delete h.people.dave;
		h.published.delete(dave.email);
	});

	// The server serves a key of its own for a member who has published an identity. The share
	// must not be wrapped to it.
	it('does not wrap a node key to a key the member did not certify', async () => {
		const erin = { id: ID(98), email: 'erin@example.com' };
		const [account, servers] = await Promise.all([
			testAccount(erin.email),
			testPostQuantumKey('Erin', `content+${erin.email}`)
		]);
		const content = { publicKey: account.content.pubArmor };
		h.published.set(erin.email, await publishedKeys(account));
		const raw = crypto.getRandomValues(new Uint8Array(32));

		h.people.erin = { ...erin, armor: servers.pubArmor };
		await expect(makeMemberRow(F, 1, erin, raw)).rejects.toMatchObject({
			detail: expect.stringContaining('not the one they certified')
		});

		// With the key Erin certified, the same share goes through.
		h.people.erin = { ...erin, armor: content.publicKey };
		await expect(makeMemberRow(F, 1, erin, raw)).resolves.toBeTruthy();
		delete h.people.erin;
		h.published.delete(erin.email);
	});

	it("refuses another member's row, and a row of the wrong length", async () => {
		await create(F, null, 'folder');
		await create(P, F);
		await share(F, 'carol');
		// The server hands Bob Carol's row as if it were his.
		const carols = h.rows.find((r) => r.holder_type === 'user')!;
		as('bob');
		await expect(nodeKey({ id: F, key_version: 1, tree_key: carols as never })).rejects.toThrow(
			"Another member's row"
		);

		as('alice');
		const short = (await pgp.encrypt({
			message: await pgp.createMessage({ binary: new Uint8Array(10) }),
			encryptionKeys: await pgp.readKey({ armoredKey: h.people.bob.armor! }),
			signingKeys: h.people.alice.priv as pgp.PrivateKey,
			format: 'binary'
		})) as Uint8Array;
		h.rows.push({
			node_id: F,
			key_version: 1,
			holder_type: 'user',
			holder_id: h.people.bob.id,
			wrapped_key: Buffer.from(short).toString('base64'),
			created_by: h.people.alice.id,
			created_by_email: 'alice@example.com'
		});
		as('bob');
		await expect(nodeKey({ id: P, key_version: 1 })).rejects.toThrow('Malformed member row');
	});

	it('fails without a successor for the version, on a successor lookup error, and past the current version', async () => {
		await create(D, null, 'doc');
		const { rotation, applied } = await buildRotation(subtree(D), null);
		apply(rotation);
		applied();
		as('alice');
		h.rows = h.rows.filter((r) => r.holder_type !== 'successor');
		await expect(nodeKey({ id: D, key_version: 1 })).rejects.toThrow('at version 1');
		h.fail.add('successors');
		await expect(nodeKey({ id: D, key_version: 1 })).rejects.toThrow('boom');
		await expect(nodeKey({ id: D, key_version: 7 })).rejects.toThrow('at version 7');
	});

	it('loads the row it re-wraps, and refuses a version it has no row for', async () => {
		await create(F, null, 'folder');
		resetDriveKeys();
		expect(await memberRowFor({ id: F, key_version: 1 }, h.people.bob)).toBeTruthy();
		await expect(memberRowFor({ id: F, key_version: 3 }, h.people.bob)).rejects.toThrow(
			'at version 3'
		);
	});

	it('has nothing to rotate under a plain file, and refuses a node with no place', async () => {
		await create(P, null);
		const { rotation } = await buildRotation(subtree(P), null);
		expect(rotation).toEqual({ nodes: [], children: [] });

		await create(F, null, 'folder');
		await create(D, F, 'doc');
		const [root, doc] = subtree(F);
		// The server lists the document without its parent.
		const stray: SubtreeEntry = { ...doc, parent_id: null };
		await expect(buildRotation([root, stray], null)).rejects.toThrow(
			'parents before their children'
		);
	});
});

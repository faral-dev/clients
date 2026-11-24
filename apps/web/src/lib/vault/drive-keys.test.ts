import { beforeEach, describe, expect, it, vi } from 'vitest';

// The Drive key tree with real WebCrypto. The server is a stand-in that stores tree rows the way
// drive_node_keys does; KMS hands out the root key (in production it is wrapped under the account root and read back,
// see content-crypto); the keyring persists the highest key version seen per node.
const h = vi.hoisted(() => {
	class APIError extends Error {
		constructor(
			public status: number,
			message: string
		) {
			super(message);
		}
	}
	return {
		APIError,
		owner: '11111111-1111-4111-8111-111111111111',
		rootKeys: new Map<string, CryptoKey>(),
		rootRefs: [] as string[],
		// node id -> tree row, as the server has it
		rows: new Map<string, Record<string, unknown>>(),
		parents: new Map<string, string | null>(),
		pending: [] as Array<{ id: string; parent_id?: string | null }>,
		refuse: new Set<string>(),
		keyFolderCalls: [] as Array<Array<Record<string, unknown>>>,
		versions: new Map<string, number>()
	};
});

vi.mock('$lib/api/client.js', () => ({ APIError: h.APIError }));
vi.mock('$lib/kms/content-crypto.js', () => ({
	getOrCreateContentKey: async (ref: string, type: string) => {
		expect(type).toBe('drive_tree');
		h.rootRefs.push(ref);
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
		loadNodeVersion: async (id: string) => h.versions.get(id) ?? null,
		storeNodeVersion: async (id: string, v: number) => void h.versions.set(id, v)
	}
}));
vi.mock('$lib/api/drive.js', () => ({
	getPendingKeys: async () => ({ owner_id: h.owner, root_key_version: 1, pending: h.pending }),
	getKeyPath: async (id: string) => {
		const path = [];
		for (let cur: string | null | undefined = id; cur; cur = h.parents.get(cur)) {
			const row = h.rows.get(cur);
			if (row) path.push(row);
		}
		return { path };
	},
	keyFolders: async (folders: Array<Record<string, unknown>>) => {
		h.keyFolderCalls.push(folders);
		const keyed: string[] = [];
		const refused: string[] = [];
		for (const f of folders) {
			const id = f.node_id as string;
			if (h.refuse.has(id) || h.rows.has(id)) {
				refused.push(id);
				continue;
			}
			h.rows.set(id, { ...f, key_version: 1 });
			keyed.push(id);
		}
		h.pending = h.pending.filter((p) => !keyed.includes(p.id));
		return { keyed, refused };
	}
}));

import {
	ensureFolderKeys,
	folderPlacement,
	fromBase64,
	isKeyConflict,
	KeyRollbackError,
	newNodeKey,
	nodeKey,
	nodeKeyAAD,
	rememberRows,
	resetDriveKeys,
	seenKeyed,
	toBase64,
	treeRowFor,
	unwrapNodeKey,
	uuidBytes,
	wrapNodeKey
} from './drive-keys.js';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

async function aesKey(): Promise<CryptoKey> {
	return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

/** Proof two CryptoKeys are the same key: one decrypts what the other encrypted. */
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

/** Create a node through the client and store its row the way the server would. */
async function create(id: string, parent: string | null) {
	const at = parent ? { id: parent, key_version: 1 } : null;
	const made = await newNodeKey(id, at);
	h.rows.set(id, { ...made.tree_row, node_id: id, key_version: 1 });
	h.parents.set(id, parent);
	return made;
}

beforeEach(() => {
	resetDriveKeys();
	h.rootKeys.clear();
	h.rootRefs.length = 0;
	h.rows.clear();
	h.parents.clear();
	h.pending = [];
	h.refuse.clear();
	h.keyFolderCalls.length = 0;
	h.versions.clear();
});

describe('wrapped key format', () => {
	it('lays out the AAD as label, holder type, node, version, holder, holder version', () => {
		const aad = nodeKeyAAD('parent', ID(1), 7, ID(2), 3);
		expect(aad.length).toBe(57);
		expect(new TextDecoder().decode(aad.slice(0, 13))).toBe('faral/dkey/v1');
		expect([...aad.slice(13, 16)]).toEqual([0, 0, 0]);
		expect(aad[16]).toBe(2);
		expect(aad.slice(17, 33)).toEqual(uuidBytes(ID(1)));
		expect(new DataView(aad.buffer).getUint32(33)).toBe(7);
		expect(aad.slice(37, 53)).toEqual(uuidBytes(ID(2)));
		expect(new DataView(aad.buffer).getUint32(53)).toBe(3);
		expect(nodeKeyAAD('root', ID(1), 1, ID(2), 1)[16]).toBe(1);
		expect(() => nodeKeyAAD('bogus', ID(1), 1, ID(2), 1)).toThrow('Unknown holder type');
		expect(() => uuidBytes('not-a-uuid')).toThrow('Not a UUID');
	});

	it('wraps to 61 bytes and unwraps only with the same key, node, version and holder', async () => {
		const holder = await aesKey();
		const raw = crypto.getRandomValues(new Uint8Array(32));
		const aad = nodeKeyAAD('parent', ID(1), 1, ID(2), 1);
		const wrapped = await wrapNodeKey(raw, holder, aad);
		expect(wrapped.length).toBe(61);
		expect(wrapped[0]).toBe(1);
		expect(await unwrapNodeKey(wrapped, holder, aad)).toEqual(raw);

		const wrong = [
			['another holder key', await aesKey(), aad],
			['another node', holder, nodeKeyAAD('parent', ID(9), 1, ID(2), 1)],
			['another version', holder, nodeKeyAAD('parent', ID(1), 2, ID(2), 1)],
			['another holder', holder, nodeKeyAAD('parent', ID(1), 1, ID(9), 1)],
			['another holder version', holder, nodeKeyAAD('parent', ID(1), 1, ID(2), 2)],
			['another holder type', holder, nodeKeyAAD('root', ID(1), 1, ID(2), 1)]
		] as const;
		for (const [name, key, otherAad] of wrong) {
			await expect(unwrapNodeKey(wrapped, key, otherAad), name).rejects.toThrow();
		}
		await expect(unwrapNodeKey(wrapped.slice(0, 60), holder, aad)).rejects.toThrow('Malformed');
		const badFormat = wrapped.slice();
		badFormat[0] = 2;
		await expect(unwrapNodeKey(badFormat, holder, aad)).rejects.toThrow('Malformed');
		await expect(wrapNodeKey(new Uint8Array(16), holder, aad)).rejects.toThrow('32 bytes');
	});

	it('round-trips base64', () => {
		const b = crypto.getRandomValues(new Uint8Array(61));
		expect(fromBase64(toBase64(b))).toEqual(b);
	});
});

describe('the tree', () => {
	it('wraps a top-level node with the root key under the owner, and unwraps it on another device', async () => {
		const made = await create(ID(1), null);
		expect(made.tree_row).toMatchObject({
			holder_type: 'root',
			holder_id: h.owner,
			holder_key_version: 1
		});
		expect(h.rootRefs).toContain(`drive-tree:${h.owner}`);

		resetDriveKeys(); // another device: nothing cached
		const key = await nodeKey({ id: ID(1), key_version: 1, tree_key: h.rows.get(ID(1)) as never });
		expect(await sameKey(key, made.key)).toBe(true);
	});

	it('unwraps a deep node through its key path when only its id is known', async () => {
		await create(ID(1), null);
		await create(ID(2), ID(1));
		const leaf = await create(ID(3), ID(2));
		expect(leaf.tree_row).toMatchObject({
			holder_type: 'parent',
			holder_id: ID(2),
			holder_key_version: 1
		});

		resetDriveKeys();
		const key = await nodeKey({ id: ID(3), key_version: 1 });
		expect(await sameKey(key, leaf.key)).toBe(true);
	});

	it('uses rows remembered from a listing without fetching the key path', async () => {
		const made = await create(ID(1), null);
		resetDriveKeys();
		rememberRows([
			{ id: ID(1), key_version: 1, tree_key: h.rows.get(ID(1)) as never },
			{ id: ID(2) }
		]);
		h.rows.clear(); // the server would now answer an empty key path
		expect(await sameKey(await nodeKey({ id: ID(1), key_version: 1 }), made.key)).toBe(true);
	});

	// A server that swaps a row onto another node or parent gets an unwrap failure, not a key.
	it('refuses a row moved to another node', async () => {
		await create(ID(1), null);
		const stolen = { ...h.rows.get(ID(1)), node_id: ID(2) };
		resetDriveKeys();
		await expect(
			nodeKey({ id: ID(2), key_version: 1, tree_key: stolen as never })
		).rejects.toThrow();
	});

	it('refuses a root row held by someone other than the caller', async () => {
		await create(ID(1), null);
		const row = { ...h.rows.get(ID(1)), holder_id: ID(99) };
		resetDriveKeys();
		await expect(nodeKey({ id: ID(1), key_version: 1, tree_key: row as never })).rejects.toThrow(
			'held by someone else'
		);
	});

	it('refuses a node without a key, or one whose row is not there', async () => {
		await expect(nodeKey({ id: ID(1) })).rejects.toThrow('has no key');
		await expect(nodeKey({ id: ID(1), key_version: 1 })).rejects.toThrow('No key');
		await expect(treeRowFor({ id: ID(1) }, null)).rejects.toThrow('has no key');
	});

	it('re-wraps a node for a move so it unwraps under its new parent', async () => {
		await create(ID(1), null);
		await create(ID(2), null);
		const file = await create(ID(3), ID(1));

		const row = await treeRowFor({ id: ID(3), key_version: 1 }, { id: ID(2), key_version: 1 });
		expect(row).toMatchObject({ holder_type: 'parent', holder_id: ID(2) });
		h.rows.set(ID(3), { ...row, node_id: ID(3), key_version: 1 });
		h.parents.set(ID(3), ID(2));

		const toRoot = await treeRowFor({ id: ID(3), key_version: 1 }, null);
		expect(toRoot).toMatchObject({ holder_type: 'root', holder_id: h.owner });

		resetDriveKeys();
		expect(await sameKey(await nodeKey({ id: ID(3), key_version: 1 }), file.key)).toBe(true);
	});
});

describe('rollback', () => {
	it('refuses a node key version lower than one this device has seen', async () => {
		await create(ID(1), null);
		h.versions.set(ID(1), 2); // this device saw version 2 before
		resetDriveKeys();
		await expect(nodeKey({ id: ID(1), key_version: 1 })).rejects.toBeInstanceOf(KeyRollbackError);
	});

	it('remembers that a node was keyed, so it is never read as legacy again', async () => {
		expect(await seenKeyed(ID(1))).toBe(false);
		await create(ID(1), null);
		resetDriveKeys();
		await nodeKey({ id: ID(1), key_version: 1 });
		expect(h.versions.get(ID(1))).toBe(1);
		resetDriveKeys();
		expect(await seenKeyed(ID(1))).toBe(true);
	});
});

describe('keying pending folders', () => {
	it('keys the tree top-down in one request, children under their new parent keys', async () => {
		// One subtree starts at the root; another under a folder that is keyed already.
		await create(ID(10), null);
		h.pending = [
			{ id: ID(2), parent_id: ID(1) },
			{ id: ID(1), parent_id: null },
			{ id: ID(3), parent_id: ID(2) },
			{ id: ID(11), parent_id: ID(10) }
		];
		for (const p of h.pending) h.parents.set(p.id, p.parent_id ?? null);

		await ensureFolderKeys();

		expect(h.keyFolderCalls).toHaveLength(1);
		const sent = h.keyFolderCalls[0];
		const order = sent.map((f) => f.node_id);
		expect(order.indexOf(ID(1))).toBeLessThan(order.indexOf(ID(2)));
		expect(order.indexOf(ID(2))).toBeLessThan(order.indexOf(ID(3)));
		expect(sent.find((f) => f.node_id === ID(1))).toMatchObject({
			holder_type: 'root',
			holder_id: h.owner
		});
		expect(sent.find((f) => f.node_id === ID(3))).toMatchObject({
			holder_type: 'parent',
			holder_id: ID(2)
		});
		expect(sent.find((f) => f.node_id === ID(11))).toMatchObject({
			holder_type: 'parent',
			holder_id: ID(10)
		});

		// Every key unwraps on another device from the stored rows alone.
		resetDriveKeys();
		for (const id of [ID(1), ID(2), ID(3), ID(11)]) {
			await expect(nodeKey({ id, key_version: 1 })).resolves.toBeTruthy();
		}
	});

	it('runs once per session and does nothing when nothing is pending', async () => {
		await ensureFolderKeys();
		await ensureFolderKeys();
		expect(h.keyFolderCalls).toHaveLength(0);
	});

	// Another device keyed a folder first: our key for it lost, so it isn't kept, and the folder
	// unwraps with the winner's key from the stored row.
	it('drops the keys of refused folders and uses the winner', async () => {
		h.pending = [{ id: ID(1), parent_id: null }];
		h.parents.set(ID(1), null);
		h.refuse.add(ID(1));
		await ensureFolderKeys();
		expect(h.rows.has(ID(1))).toBe(false);
		await expect(nodeKey({ id: ID(1), key_version: 1 })).rejects.toThrow('No key');

		const winner = await create(ID(1), null);
		resetDriveKeys();
		expect(await sameKey(await nodeKey({ id: ID(1), key_version: 1 }), winner.key)).toBe(true);
	});

	it('keys an unkeyed folder before placing something in it', async () => {
		h.pending = [{ id: ID(5), parent_id: null }];
		h.parents.set(ID(5), null);
		await expect(folderPlacement(ID(5))).resolves.toEqual({ id: ID(5), key_version: 1 });
		expect(h.keyFolderCalls).toHaveLength(1);
		await expect(folderPlacement(null)).resolves.toBeNull();

		await expect(folderPlacement(ID(6))).rejects.toThrow('no key yet');
	});
});

describe('conflicts', () => {
	it('recognises the server conflict codes', () => {
		expect(isKeyConflict(new h.APIError(409, 'tree_row_required'), 'tree_row_required')).toBe(true);
		expect(isKeyConflict(new h.APIError(409, 'client_outdated'), 'tree_row_required')).toBe(false);
		expect(isKeyConflict(new h.APIError(400, 'tree_row_required'), 'tree_row_required')).toBe(
			false
		);
		expect(isKeyConflict(new Error('tree_row_required'), 'tree_row_required')).toBe(false);
	});
});

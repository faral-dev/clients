/**
 * Drive key tree (the Drive key tree in docs/architecture/README.md): every file and folder has its own AES-256 key,
 * the node key. A folder's key wraps its children's keys; the owner's tree root key
 * (`drive-tree:<user id>` in KMS, wrapped under the account root) wraps the keys of top-level items.
 * The server stores every node key only wrapped, as tree rows, and never sees one.
 *
 * Wrapped key: [1 byte format = 1][12 byte IV][AES-256-GCM(32 byte key) + 16 byte tag], 61 bytes.
 * Its AAD binds it to its node, the node key version, its holder and the holder's key version,
 * so a row moved to another node, version or parent doesn't unwrap.
 *
 * Node keys are imported as non-extractable CryptoKeys. Re-wrapping (a move, a restore to the
 * root) needs the raw bytes; they come from unwrapping a row this client can already read and
 * are held only for that operation.
 */

import * as driveApi from '$lib/api/drive.js';
import { APIError } from '$lib/api/client.js';
import { vault } from '$lib/vault/vault.svelte.js';
import { getOrCreateContentKey } from '$lib/kms/content-crypto.js';
import { keyring } from '$lib/kms/keyring.js';
import {
	fromBase64,
	importNodeKey,
	nodeKeyAAD,
	toBase64,
	unwrapNodeKey,
	uuidBytes,
	wrapNodeKey
} from './key-wrap.js';
import { linkAAD } from './link-crypto.js';
import { peerContentKey } from '$lib/kms/key-trust.js';

export { fromBase64, importNodeKey, nodeKeyAAD, toBase64, unwrapNodeKey, uuidBytes, wrapNodeKey };

export type HolderType = 'root' | 'parent' | 'user' | 'successor';

/** A node's tree row as the client sends it: its key wrapped for its place in the tree. */
export interface TreeRow {
	holder_type: HolderType;
	holder_id: string;
	holder_key_version: number;
	wrapped_key: string; // base64
}

/** A wrapped copy of a node key as the server returns it. */
export interface NodeKeyRow extends Omit<TreeRow, 'holder_key_version'> {
	node_id: string;
	key_version: number;
	holder_key_version?: number | null;
	/** Who made a member ('user') row, for its signature check. */
	created_by?: string | null;
	created_by_email?: string;
}

/** What the key tree needs to know about a node: its id, key version and tree row. */
export interface KeyedNode {
	id: string;
	key_version?: number | null;
	tree_key?: NodeKeyRow | null;
}

/** Thrown when the server serves a node under an older key version than this device has seen. */
export class KeyRollbackError extends Error {
	constructor(nodeId: string) {
		super(`Drive served an older key for ${nodeId} than this device has seen`);
		this.name = 'KeyRollbackError';
	}
}

// --- State ---

interface Owner {
	id: string;
	rootVersion: number;
}

let ownerPromise: Promise<Owner> | null = null;
let foldersKeyed: Promise<void> | null = null;
/** Unwrapped node keys, by `${node id}:${version}`. */
const keys = new Map<string, CryptoKey>();
/** Tree rows seen in listings and key paths, by node id. */
const rows = new Map<string, NodeKeyRow>();
/** Highest key version seen per node this session; mirrors the keyring's persisted record. */
const seenVersions = new Map<string, number>();
/** Content public keys of the people rows are made for or signed by, by email. */
const contentPublicKeys = new Map<string, Promise<unknown>>();

/** Forget everything cached (sign-out, account switch). */
export function resetDriveKeys(): void {
	ownerPromise = null;
	foldersKeyed = null;
	keys.clear();
	rows.clear();
	seenVersions.clear();
	contentPublicKeys.clear();
}

/** The caller's user id and root key version, as Drive reports them. */
function owner(): Promise<Owner> {
	if (!ownerPromise) {
		ownerPromise = driveApi
			.getPendingKeys()
			.then((r) => ({ id: r.owner_id, rootVersion: r.root_key_version }));
		ownerPromise.catch(() => {
			ownerPromise = null;
		});
	}
	return ownerPromise;
}

/** The caller's user id, as Drive knows it. */
export async function myUserId(): Promise<string> {
	return (await owner()).id;
}

/** The tree root key: created on first use, insert-only, wrapped under the account root, and always read back from KMS. */
async function rootKey(): Promise<CryptoKey> {
	const { id } = await owner();
	return getOrCreateContentKey(`drive-tree:${id}`, 'drive_tree');
}

/** Remember the tree rows of listed nodes, so their keys unwrap without a key-path request. */
export function rememberRows(items: KeyedNode[]): void {
	for (const item of items) {
		if (item.tree_key) rows.set(item.id, item.tree_key);
	}
}

/**
 * Check a node's key version against the highest this device has seen, and record it. A lower
 * one means the server is serving an older state (rollback after a rotation) and is refused.
 */
async function checkVersion(nodeId: string, version: number): Promise<void> {
	let seen = seenVersions.get(nodeId);
	if (seen === undefined) {
		seen = (await keyring.loadNodeVersion(nodeId)) ?? 0;
		seenVersions.set(nodeId, seen);
	}
	if (version < seen) throw new KeyRollbackError(nodeId);
	if (version > seen) {
		seenVersions.set(nodeId, version);
		await keyring.storeNodeVersion(nodeId, version);
	}
}

/**
 * Whether this device has ever seen the node with a key. A node seen keyed is never decrypted
 * as legacy again: a server serving it as unkeyed is rolling it back.
 */
export async function seenKeyed(nodeId: string): Promise<boolean> {
	const seen = seenVersions.get(nodeId) ?? (await keyring.loadNodeVersion(nodeId)) ?? 0;
	return seen > 0;
}

/**
 * Fetch a node's key path and remember every row on it: the owner's path up to the root, or, for a
 * node someone shared with the caller, the path up to the shared node, ending in the caller's own
 * member row.
 */
async function loadKeyPath(nodeId: string): Promise<void> {
	let path: NodeKeyRow[];
	try {
		path = (await driveApi.getKeyPath(nodeId)).path;
	} catch (err) {
		if (!(err instanceof APIError && err.status === 404)) throw err;
		path = (await driveApi.getSharedKeyPath(nodeId)).path;
	}
	for (const row of path) rows.set(row.node_id, row);
}

/** The key that unwraps a tree row: the root key, or the parent folder's node key. */
async function holderKeyFor(row: NodeKeyRow): Promise<CryptoKey> {
	if (row.holder_type === 'root') {
		const o = await owner();
		if (row.holder_id !== o.id || row.holder_key_version !== o.rootVersion) {
			throw new Error('A root row held by someone else');
		}
		return rootKey();
	}
	return nodeKey({ id: row.holder_id, key_version: row.holder_key_version ?? 0 });
}

/** Unwrap a row to the raw node key: a member row with PGP, any other with its holder's key. */
async function unwrapRow(row: NodeKeyRow): Promise<Uint8Array> {
	if (row.holder_type === 'user') return unwrapMemberRow(row);
	const holderKey = await holderKeyFor(row);
	const aad = nodeKeyAAD(
		row.holder_type,
		row.node_id,
		row.key_version,
		row.holder_id,
		row.holder_key_version ?? 0
	);
	return unwrapNodeKey(fromBase64(row.wrapped_key), holderKey, aad);
}

// --- Member rows ---
//
// A member's copy of a node key is the raw key PGP-encrypted to their Content public key and
// signed with the sharer's Content private key. The signed data binds it to its node, key version
// and member: [16B node id][4B key version][16B member id][32B key]. Without the signature anyone
// holding the member's public key (the server included) could make a row with a key it knows.

/**
 * A user's Content public key as KMS serves it, checked against the identity that user
 * published (key-trust.ts): a key their pinned Master key does not vouch for is refused.
 */
function contentPublicKey(email: string): Promise<unknown> {
	let key = contentPublicKeys.get(email);
	if (!key) {
		key = peerContentKey(email);
		key.catch(() => contentPublicKeys.delete(email));
		contentPublicKeys.set(email, key);
	}
	return key;
}

function memberPayload(
	nodeId: string,
	version: number,
	memberId: string,
	raw: Uint8Array
): Uint8Array {
	const out = new Uint8Array(16 + 4 + 16 + 32);
	out.set(uuidBytes(nodeId), 0);
	new DataView(out.buffer).setUint32(16, version);
	out.set(uuidBytes(memberId), 20);
	out.set(raw, 36);
	return out;
}

/** Make a member's row for a raw node key: encrypted to them, signed by the caller. */
export async function makeMemberRow(
	nodeId: string,
	version: number,
	member: { id: string; email: string },
	raw: Uint8Array
): Promise<string> {
	await vault.ensureContentKey();
	if (!vault.contentPrivateKey) throw new Error('Content key not available');
	const { createMessage, encrypt } = await import('openpgp');
	const payload = memberPayload(nodeId, version, member.id, raw);
	try {
		const wrapped = (await encrypt({
			message: await createMessage({ binary: payload }),
			encryptionKeys: (await contentPublicKey(member.email)) as never,
			signingKeys: vault.contentPrivateKey as never,
			format: 'binary'
		})) as Uint8Array;
		return toBase64(wrapped);
	} finally {
		payload.fill(0);
	}
}

/**
 * Unwrap the caller's own member row: decrypt with their Content key, check the sharer's signature,
 * and check the row is for this node, this version and this member.
 */
async function unwrapMemberRow(row: NodeKeyRow): Promise<Uint8Array> {
	const me = await owner();
	if (row.holder_id !== me.id) throw new Error("Another member's row");
	if (!row.created_by_email) throw new Error('A member row without its sharer');
	await vault.ensureContentKey();
	if (!vault.contentPrivateKey) throw new Error('Content key not available');
	const { readMessage, decrypt } = await import('openpgp');
	const result = await decrypt({
		message: await readMessage({ binaryMessage: fromBase64(row.wrapped_key) }),
		decryptionKeys: vault.contentPrivateKey as never,
		verificationKeys: (await contentPublicKey(row.created_by_email)) as never,
		expectSigned: true,
		format: 'binary'
	});
	const payload = new Uint8Array(result.data as Uint8Array);
	try {
		if (payload.length !== 68) throw new Error('Malformed member row');
		const view = new DataView(payload.buffer, payload.byteOffset);
		const bound =
			toBase64(payload.slice(0, 16)) === toBase64(uuidBytes(row.node_id)) &&
			view.getUint32(16) === row.key_version &&
			toBase64(payload.slice(20, 36)) === toBase64(uuidBytes(me.id));
		if (!bound) throw new Error('A member row made for another node, version or member');
		return payload.slice(36);
	} finally {
		payload.fill(0);
	}
}

// --- Successor rows: older versions of a node key ---

/**
 * The key of an older version of a node: its successor row wraps it with the next version's key,
 * up to the current one. Content saved before a rotation (a document's versions and images)
 * decrypts through this.
 */
async function olderNodeKey(node: KeyedNode, version: number): Promise<CryptoKey> {
	let successors: NodeKeyRow[];
	try {
		successors = (await driveApi.getSuccessors(node.id)).successors;
	} catch (err) {
		if (!(err instanceof APIError && err.status === 404)) throw err;
		successors = (await driveApi.getSharedSuccessors(node.id)).successors;
	}
	const row = successors.find((r) => r.key_version === version);
	if (!row || row.holder_key_version == null)
		throw new Error(`No key for ${node.id} at version ${version}`);
	const newer = await nodeKey({ id: node.id, key_version: row.holder_key_version });
	const aad = nodeKeyAAD('successor', node.id, version, node.id, row.holder_key_version);
	const raw = await unwrapNodeKey(fromBase64(row.wrapped_key), newer, aad);
	try {
		const key = await importNodeKey(raw);
		keys.set(`${node.id}:${version}`, key);
		return key;
	} finally {
		raw.fill(0);
	}
}

/** Wrap an older raw key with the next version's key: a successor row. */
export async function makeSuccessorRow(
	nodeId: string,
	oldVersion: number,
	oldRaw: Uint8Array,
	newKey: CryptoKey
): Promise<string> {
	const aad = nodeKeyAAD('successor', nodeId, oldVersion, nodeId, oldVersion + 1);
	return toBase64(await wrapNodeKey(oldRaw, newKey, aad));
}

/**
 * The node key of a keyed node at a version: the current one unwrapped through its row (and its
 * ancestors' if needed), an older one through the node's successor chain. The current version is
 * the one the server serves; it is checked against the highest this device has seen.
 */
export async function nodeKey(node: KeyedNode): Promise<CryptoKey> {
	const version = node.key_version;
	if (version == null) throw new Error(`${node.id} has no key`);
	const cacheKey = `${node.id}:${version}`;
	const cached = keys.get(cacheKey);
	if (cached) return cached;
	let row = node.tree_key?.key_version === version ? node.tree_key : rows.get(node.id);
	if (!row || row.key_version !== version) {
		await loadKeyPath(node.id);
		row = rows.get(node.id);
	}
	if (!row) throw new Error(`No key for ${node.id}`);
	await checkVersion(node.id, row.key_version);
	if (version < row.key_version) return olderNodeKey(node, version);
	if (version !== row.key_version) throw new Error(`No key for ${node.id} at version ${version}`);
	const raw = await unwrapRow(row);
	try {
		const key = await importNodeKey(raw);
		keys.set(cacheKey, key);
		return key;
	} finally {
		raw.fill(0);
	}
}

/** The raw bytes of a node's current key, for re-wrapping. The caller zeroes them. */
async function rawCurrentKey(node: KeyedNode): Promise<Uint8Array> {
	const version = node.key_version;
	if (version == null) throw new Error(`${node.id} has no key`);
	let row = node.tree_key?.key_version === version ? node.tree_key : rows.get(node.id);
	if (!row || row.key_version !== version) {
		await loadKeyPath(node.id);
		row = rows.get(node.id);
	}
	if (!row || row.key_version !== version)
		throw new Error(`No key for ${node.id} at version ${version}`);
	await checkVersion(node.id, version);
	return unwrapRow(row);
}

/** Where a node goes: a keyed folder (its id and current key version), or the root. */
export interface Placement {
	id: string;
	key_version: number;
}

/** A folder's place from its tree row, or null when it has no key. Never keys anything. */
async function knownPlacement(folderId: string): Promise<Placement | null> {
	let row = rows.get(folderId);
	if (!row) {
		await loadKeyPath(folderId);
		row = rows.get(folderId);
	}
	return row ? { id: folderId, key_version: row.key_version } : null;
}

/**
 * The current key version of one of the caller's folders, via its tree row. A folder without a
 * key yet gets one first (see ensureFolderKeys).
 */
export async function folderPlacement(
	folderId: string | null | undefined
): Promise<Placement | null> {
	if (!folderId) return null;
	let at = await knownPlacement(folderId);
	if (!at) {
		foldersKeyed = null;
		await ensureFolderKeys();
		at = await knownPlacement(folderId);
	}
	if (!at) throw new Error('This folder has no key yet. Reload Drive and try again.');
	return at;
}

/** Wrap a raw node key for a place in the tree. */
async function wrapFor(
	nodeId: string,
	version: number,
	raw: Uint8Array,
	at: Placement | null
): Promise<TreeRow> {
	let holder: { type: HolderType; id: string; version: number; key: CryptoKey };
	if (at) {
		holder = {
			type: 'parent',
			id: at.id,
			version: at.key_version,
			key: await nodeKey({ id: at.id, key_version: at.key_version })
		};
	} else {
		const o = await owner();
		holder = { type: 'root', id: o.id, version: o.rootVersion, key: await rootKey() };
	}
	const aad = nodeKeyAAD(holder.type, nodeId, version, holder.id, holder.version);
	const wrapped = await wrapNodeKey(raw, holder.key, aad);
	return {
		holder_type: holder.type,
		holder_id: holder.id,
		holder_key_version: holder.version,
		wrapped_key: toBase64(wrapped)
	};
}

/**
 * A key for a new node with a client-chosen id: generated here, wrapped for where the node goes.
 * The key is cached for the node, so its content encrypts with it right away.
 */
export async function newNodeKey(
	nodeId: string,
	at: Placement | null
): Promise<{ key: CryptoKey; tree_row: TreeRow }> {
	const made = await generateNodeKey(nodeId, at);
	made.remember();
	return { key: made.key, tree_row: made.tree_row };
}

/**
 * A first key for an existing node (a legacy file moving to its own key), not cached until the
 * caller says it was committed: a key that loses a race to another device must never be used.
 */
export async function generateNodeKey(
	nodeId: string,
	at: Placement | null
): Promise<{ key: CryptoKey; tree_row: TreeRow; remember: () => void }> {
	const raw = crypto.getRandomValues(new Uint8Array(32));
	try {
		const tree_row = await wrapFor(nodeId, 1, raw, at);
		const key = await importNodeKey(raw);
		return {
			key,
			tree_row,
			remember: () => {
				keys.set(`${nodeId}:1`, key);
				rows.set(nodeId, { ...tree_row, node_id: nodeId, key_version: 1 });
			}
		};
	} finally {
		raw.fill(0);
	}
}

/** A keyed node's key, re-wrapped for a new place: for a move, or a restore to the root. */
export async function treeRowFor(node: KeyedNode, at: Placement | null): Promise<TreeRow> {
	const raw = await rawCurrentKey(node);
	try {
		return await wrapFor(node.id, node.key_version!, raw, at);
	} finally {
		raw.fill(0);
	}
}

/**
 * Run fn with the raw bytes of one of the caller's node keys at its current version, zeroed after.
 * For making a link's rows.
 */
export async function withRawNodeKey<T>(
	node: KeyedNode,
	fn: (raw: Uint8Array) => Promise<T>
): Promise<T> {
	const raw = await rawCurrentKey(node);
	try {
		return await fn(raw);
	} finally {
		raw.fill(0);
	}
}

/** A member's row for one of the caller's keyed nodes at its current version. */
export async function memberRowFor(
	node: KeyedNode,
	member: { id: string; email: string }
): Promise<string> {
	const raw = await rawCurrentKey(node);
	try {
		return await makeMemberRow(node.id, node.key_version!, member, raw);
	} finally {
		raw.fill(0);
	}
}

/** Record a node's new place after a move, so its key unwraps from the new parent. */
export function movedTo(nodeId: string, version: number, row: TreeRow): void {
	rows.set(nodeId, { ...row, node_id: nodeId, key_version: version });
}

/**
 * Key the caller's folders that have no key yet (legacy folders, trashed ones included). Folders
 * hold no content, so this is only new keys and tree rows, top-down, sent in one request. Runs
 * once per session; the server refuses any folder another device keyed first, and those are
 * picked up on the next load with the keys that won.
 */
export function ensureFolderKeys(): Promise<void> {
	if (!foldersKeyed) {
		foldersKeyed = keyPendingFolders();
		foldersKeyed.catch(() => {
			foldersKeyed = null;
		});
	}
	return foldersKeyed;
}

async function keyPendingFolders(): Promise<void> {
	const { pending } = await driveApi.getPendingKeys();
	if (pending.length === 0) return;

	const pendingIds = new Set(pending.map((p) => p.id));
	const children = new Map<string | null, string[]>();
	for (const p of pending) {
		// A parent that isn't pending is keyed already (or not ours): its children start a subtree.
		const parent = p.parent_id && pendingIds.has(p.parent_id) ? p.parent_id : null;
		const startsAt = parent ?? `top:${p.parent_id ?? ''}`;
		if (!children.has(startsAt)) children.set(startsAt, []);
		children.get(startsAt)!.push(p.id);
	}
	const parentOf = new Map(pending.map((p) => [p.id, p.parent_id ?? null]));

	const folders: Array<TreeRow & { node_id: string }> = [];
	const generated = new Map<string, CryptoKey>();
	const queue: string[] = [];
	for (const [startsAt, ids] of children) {
		if (typeof startsAt === 'string' && startsAt.startsWith('top:')) queue.push(...ids);
	}
	while (queue.length > 0) {
		const id = queue.shift()!;
		const parentId = parentOf.get(id) ?? null;
		const raw = crypto.getRandomValues(new Uint8Array(32));
		try {
			let row: TreeRow;
			if (parentId && generated.has(parentId)) {
				const aad = nodeKeyAAD('parent', id, 1, parentId, 1);
				const wrapped = await wrapNodeKey(raw, generated.get(parentId)!, aad);
				row = {
					holder_type: 'parent',
					holder_id: parentId,
					holder_key_version: 1,
					wrapped_key: toBase64(wrapped)
				};
			} else {
				const at = parentId ? await knownPlacement(parentId).catch(() => null) : null;
				if (parentId && !at) continue; // a parent we can't place: leave the subtree for later
				row = await wrapFor(id, 1, raw, at);
			}
			generated.set(id, await importNodeKey(raw));
			folders.push({ ...row, node_id: id });
			queue.push(...(children.get(id) ?? []));
		} finally {
			raw.fill(0);
		}
	}
	if (folders.length === 0) return;

	const { refused } = await driveApi.keyFolders(folders);
	const lost = new Set(refused);
	for (const f of folders) {
		if (lost.has(f.node_id)) continue;
		keys.set(`${f.node_id}:1`, generated.get(f.node_id)!);
		rows.set(f.node_id, { ...f, key_version: 1 });
	}
}

// --- Rotation ---

/** One node of a subtree, as GET /drive/files/{id}/subtree returns it. */
export interface SubtreeEntry {
	id: string;
	parent_id?: string | null;
	is_folder: boolean;
	is_doc: boolean;
	key_version: number | null;
	trashed: boolean;
	tree_key?: NodeKeyRow | null;
	members: Array<{ user_id: string; email: string }>;
	/** Links on the node, with link_kek and the secret wrapped with its current key. */
	links?: Array<{
		link_id: string;
		manager_kek: string;
		manager_secret: string;
		manager_key_version: number;
	}>;
}

/** A link carried over to a node's new key version. */
export interface LinkRekey {
	link_id: string;
	wrapped_key: string;
	manager_kek: string;
	manager_secret: string;
}

/** A subtree's rotation as the server takes it (see internal/drive/rotate.go). */
export interface Rotation {
	nodes: Array<{
		node_id: string;
		from_version: number;
		tree_row: TreeRow;
		members: Array<{ user_id: string; wrapped_key: string }>;
		successor?: string;
		links: LinkRekey[];
	}>;
	children: Array<{ node_id: string; tree_row: TreeRow }>;
}

/** What a built rotation becomes once the server applied it: the new keys, to cache. */
export interface BuiltRotation {
	rotation: Rotation;
	/** Call after the server accepted the rotation. */
	applied: () => void;
}

/**
 * Build a rotation of a subtree (docs/architecture/README.md, Drive, "Unsharing and rotation"): every keyed folder
 * and document gets a new key at the next version, wrapped under its parent's new key (the root of
 * the subtree under `rootAt`: where it stays, or where it goes). Documents keep their old key as a
 * successor row, so their history stays readable. Every other keyed node under a rotated folder
 * gets its key re-wrapped under the folder's new key. Every member keeps a row on the nodes they
 * had one on, made for the new version, and every link its row and manager fields, except
 * `revoked` (a member or a link).
 */
export async function buildRotation(
	entries: SubtreeEntry[],
	rootAt: Placement | null,
	revoked?: string
): Promise<BuiltRotation> {
	const rotation: Rotation = { nodes: [], children: [] };
	const fresh = new Map<string, { version: number; key: CryptoKey }>();
	const freshRows = new Map<string, NodeKeyRow>();
	const rootId = entries[0]?.id;
	rememberRows(entries.map((e) => ({ id: e.id, tree_key: e.tree_key })));

	const placeOf = (e: SubtreeEntry): Placement | null => {
		if (e.id === rootId) return rootAt;
		const parent = e.parent_id ? fresh.get(e.parent_id) : undefined;
		if (!e.parent_id || !parent)
			throw new Error('A subtree must list parents before their children');
		return { id: e.parent_id, key_version: parent.version };
	};
	const wrapUnder = async (e: SubtreeEntry, version: number, raw: Uint8Array): Promise<TreeRow> => {
		const at = placeOf(e);
		const parent = at && e.id !== rootId ? fresh.get(at.id)! : undefined;
		if (!parent) return wrapFor(e.id, version, raw, at);
		const aad = nodeKeyAAD('parent', e.id, version, at!.id, at!.key_version);
		const wrapped = await wrapNodeKey(raw, parent.key, aad);
		return {
			holder_type: 'parent',
			holder_id: at!.id,
			holder_key_version: at!.key_version,
			wrapped_key: toBase64(wrapped)
		};
	};

	for (const e of entries) {
		if (e.key_version == null) continue; // a legacy file holds no key to carry
		const rotates = e.is_folder || e.is_doc;
		const underRotated = e.id !== rootId && !!e.parent_id && fresh.has(e.parent_id);
		if (!rotates && !underRotated) continue;
		const oldRaw = await rawCurrentKey({
			id: e.id,
			key_version: e.key_version,
			tree_key: e.tree_key
		});
		try {
			if (!rotates) {
				const tree_row = await wrapUnder(e, e.key_version, oldRaw);
				rotation.children.push({ node_id: e.id, tree_row });
				freshRows.set(e.id, { ...tree_row, node_id: e.id, key_version: e.key_version });
				continue;
			}
			const version = e.key_version + 1;
			const raw = crypto.getRandomValues(new Uint8Array(32));
			try {
				const key = await importNodeKey(raw);
				fresh.set(e.id, { version, key });
				const tree_row = await wrapUnder(e, version, raw);
				freshRows.set(e.id, { ...tree_row, node_id: e.id, key_version: version });
				const members = [];
				for (const m of e.members) {
					if (m.user_id === revoked) continue;
					members.push({
						user_id: m.user_id,
						wrapped_key: await makeMemberRow(e.id, version, { id: m.user_id, email: m.email }, raw)
					});
				}
				rotation.nodes.push({
					node_id: e.id,
					from_version: e.key_version,
					tree_row,
					members,
					successor: e.is_doc
						? await makeSuccessorRow(e.id, e.key_version, oldRaw, key)
						: undefined,
					links: await rekeyLinks(e, oldRaw, raw, key, revoked)
				});
			} finally {
				raw.fill(0);
			}
		} finally {
			oldRaw.fill(0);
		}
	}

	return {
		rotation,
		applied: () => {
			for (const [id, f] of fresh) keys.set(`${id}:${f.version}`, f.key);
			for (const [id, row] of freshRows) rows.set(id, row);
		}
	};
}

/**
 * Carry a node's links over to its new key: unwrap each link's link_kek and secret with the old
 * key, then make its row for the new key and wrap both again under it. Neither the passphrase nor
 * the link's creator is needed, which is what link_kek is for.
 */
async function rekeyLinks(
	e: SubtreeEntry,
	oldRaw: Uint8Array,
	newRaw: Uint8Array,
	newKey: CryptoKey,
	revoked?: string
): Promise<LinkRekey[]> {
	const out: LinkRekey[] = [];
	const links = (e.links ?? []).filter((l) => l.link_id !== revoked);
	if (links.length === 0) return out;
	const from = e.key_version!;
	const to = from + 1;
	const oldKey = await importNodeKey(oldRaw);
	for (const l of links) {
		if (l.manager_key_version !== from) throw new Error('A link out of step with its node');
		const kek = await unwrapNodeKey(
			fromBase64(l.manager_kek),
			oldKey,
			linkAAD('managerKek', l.link_id, from)
		);
		const secret = await unwrapNodeKey(
			fromBase64(l.manager_secret),
			oldKey,
			linkAAD('managerSecret', l.link_id, from)
		);
		try {
			const kekKey = await importNodeKey(kek);
			out.push({
				link_id: l.link_id,
				wrapped_key: toBase64(
					await wrapNodeKey(newRaw, kekKey, nodeKeyAAD('link', e.id, to, l.link_id, 0))
				),
				manager_kek: toBase64(await wrapNodeKey(kek, newKey, linkAAD('managerKek', l.link_id, to))),
				manager_secret: toBase64(
					await wrapNodeKey(secret, newKey, linkAAD('managerSecret', l.link_id, to))
				)
			});
		} finally {
			kek.fill(0);
			secret.fill(0);
		}
	}
	return out;
}

/** The key tree's 409 codes: what the server asks the client to do or know. */
export type KeyConflict =
	| 'tree_row_required'
	| 'client_outdated'
	| 'parent_unkeyed'
	| 'parent_key_changed'
	| 'node_exists'
	| 'already_keyed'
	| 'rekey_stale'
	| 'rotation_required'
	| 'rotation_incomplete'
	| 'key_version_changed'
	| 'node_unkeyed';

/** Whether an error is one of the key tree's conflicts. */
export function isKeyConflict(err: unknown, code: KeyConflict): boolean {
	return err instanceof APIError && err.status === 409 && err.message === code;
}

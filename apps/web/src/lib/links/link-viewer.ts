/**
 * The public side of a Drive link (the Drive key tree in docs/architecture/README.md, phase 6): no account, no
 * session. The URL fragment's secret (and the passphrase) derive recipient_key and the auth value;
 * the auth value goes with every request (X-Link-Auth); recipient_key opens link_kek, which opens
 * the link's row on the linked node, and from there the tree rows open everything below it.
 * Nothing here talks to KMS or the vault.
 */

import { API_URL } from '$lib/config.js';
import {
	fromBase64,
	importNodeKey,
	nodeKeyAAD,
	toBase64,
	unwrapNodeKey,
	uuidBytes
} from '$lib/vault/key-wrap.js';
import { deriveLinkKeys, linkAAD } from '$lib/vault/link-crypto.js';
import { decryptNodeContent, keyedBlobHeader } from '$lib/vault/drive-crypto.js';

const BASE = API_URL ? `${API_URL}/api` : '/api';

/** A node as the link's recipient sees it. */
export interface LinkedItem {
	id: string;
	name: string;
	mime_type: string;
	is_folder: boolean;
	size_bytes: number;
	created_at: string;
	updated_at: string;
	key_version: number | null;
	tree_key?: KeyRow | null;
}

interface KeyRow {
	node_id: string;
	key_version: number;
	holder_type: string;
	holder_id: string;
	holder_key_version?: number | null;
	wrapped_key: string;
}

/** Where this browser keeps the newest key version it saw per node of a link. */
const SEEN_PREFIX = 'faral:link-key-versions:';

/** Why a link didn't open: unavailable, a wrong passphrase, a wait, expired, revoked. */
export class LinkError extends Error {
	constructor(
		public status: number,
		message: string,
		public retryAfter?: number
	) {
		super(message);
		this.name = 'LinkError';
	}
}

async function call(linkId: string, path: string, auth?: string): Promise<Response> {
	const res = await fetch(`${BASE}/public/links/${encodeURIComponent(linkId)}${path}`, {
		headers: auth ? { 'X-Link-Auth': auth } : {},
		referrerPolicy: 'no-referrer',
		credentials: 'omit',
		cache: 'no-store'
	});
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		const retry = Number(res.headers.get('Retry-After')) || undefined;
		throw new LinkError(res.status, body.error || res.statusText, retry);
	}
	return res;
}

function readSeen(linkId: string): Record<string, number> {
	try {
		const stored: unknown = JSON.parse(localStorage.getItem(SEEN_PREFIX + linkId) ?? '{}');
		if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return {};
		return Object.fromEntries(
			Object.entries(stored).filter(([, v]) => Number.isInteger(v) && (v as number) > 0)
		) as Record<string, number>;
	} catch {
		return {};
	}
}

/** Whether a link needs a passphrase, and how to derive it. */
export async function getLinkInfo(linkId: string): Promise<{
	needs_passphrase: boolean;
	kdf_salt?: string;
	kdf_params?: { time: number; mem: number; parallelism: number };
}> {
	return (await call(linkId, '')).json();
}

/** An opened link: its node, and every key below it, unwrapped on demand and cached. */
export class LinkViewer {
	readonly root: LinkedItem;
	readonly expiresAt: string;
	readonly maxDownloads: number | null;
	readonly downloadCount: number;
	private readonly keys = new Map<string, CryptoKey>();
	private readonly rows = new Map<string, KeyRow>();
	// The newest key version seen per node, in this browser, for this link. A node's key is
	// replaced when someone loses access; a server that serves the row of a replaced key
	// again is refused. A first visit has nothing to compare with.
	private readonly newest: Record<string, number>;

	private constructor(
		readonly linkId: string,
		private readonly auth: string,
		private readonly kek: CryptoKey,
		opened: {
			link: { expires_at: string; max_downloads?: number | null; download_count: number };
			node: LinkedItem;
			link_row: KeyRow;
		}
	) {
		this.root = opened.node;
		this.expiresAt = opened.link.expires_at;
		this.maxDownloads = opened.link.max_downloads ?? null;
		this.downloadCount = opened.link.download_count;
		this.newest = readSeen(linkId);
		this.keep(opened.link_row);
	}

	/** Keep a node's current key row, unless a newer key of that node was seen before. */
	private keep(row: KeyRow): void {
		const seen = this.newest[row.node_id] ?? 0;
		if (row.key_version < seen) {
			throw new Error(
				'The server sent an older key for this link than before. Nothing was opened.'
			);
		}
		this.rows.set(row.node_id, row);
		if (row.key_version > seen) {
			this.newest[row.node_id] = row.key_version;
			try {
				localStorage.setItem(SEEN_PREFIX + this.linkId, JSON.stringify(this.newest));
			} catch {
				// No storage (private window): the memory lasts for this page only.
			}
		}
	}

	/** Open a link from its ikm (the secret, and the passphrase's Argon2id output when it has one). */
	static async open(linkId: string, ikm: Uint8Array<ArrayBuffer>): Promise<LinkViewer> {
		const { recipientKey, auth } = await deriveLinkKeys(linkId, ikm);
		const authB64 = toBase64(auth);
		auth.fill(0);
		const opened = await (await call(linkId, '/open', authB64)).json();
		const raw = await unwrapNodeKey(
			fromBase64(opened.link.recipient_kek),
			recipientKey,
			linkAAD('recipient', linkId, 0)
		);
		try {
			return new LinkViewer(linkId, authB64, await importNodeKey(raw), opened);
		} finally {
			raw.fill(0);
		}
	}

	private get(path: string): Promise<Response> {
		return call(this.linkId, path, this.auth);
	}

	private remember(items: LinkedItem[]): void {
		for (const item of items) if (item.tree_key) this.keep(item.tree_key);
	}

	async node(id: string): Promise<LinkedItem> {
		if (id === this.root.id) return this.root;
		const item: LinkedItem = await (await this.get(`/nodes/${encodeURIComponent(id)}`)).json();
		this.remember([item]);
		return item;
	}

	async children(folderId: string): Promise<LinkedItem[]> {
		const { items } = await (
			await this.get(`/nodes/${encodeURIComponent(folderId)}/children`)
		).json();
		this.remember(items);
		return items;
	}

	/** A node's key at a version: down from the link's row, or an older one through successors. */
	async nodeKey(id: string, version: number): Promise<CryptoKey> {
		const cacheKey = `${id}:${version}`;
		const cached = this.keys.get(cacheKey);
		if (cached) return cached;
		let row = this.rows.get(id);
		if (!row || row.key_version !== version) {
			const { path } = await (await this.get(`/nodes/${encodeURIComponent(id)}/key-path`)).json();
			for (const r of path as KeyRow[]) this.keep(r);
			row = this.rows.get(id);
		}
		if (!row) throw new Error(`No key for ${id}`);
		let raw: Uint8Array;
		if (version < row.key_version) {
			const { successors } = await (
				await this.get(`/nodes/${encodeURIComponent(id)}/successors`)
			).json();
			const s = (successors as KeyRow[]).find((r) => r.key_version === version);
			if (!s || s.holder_key_version == null)
				throw new Error(`No key for ${id} at version ${version}`);
			const newer = await this.nodeKey(id, s.holder_key_version);
			raw = await unwrapNodeKey(
				fromBase64(s.wrapped_key),
				newer,
				nodeKeyAAD('successor', id, version, id, s.holder_key_version)
			);
		} else if (version !== row.key_version) {
			throw new Error(`No key for ${id} at version ${version}`);
		} else if (row.holder_type === 'link' && row.holder_id === this.linkId && id === this.root.id) {
			raw = await unwrapNodeKey(
				fromBase64(row.wrapped_key),
				this.kek,
				nodeKeyAAD('link', id, version, this.linkId, 0)
			);
		} else if (row.holder_type === 'parent' && row.holder_key_version != null) {
			const parent = await this.nodeKey(row.holder_id, row.holder_key_version);
			raw = await unwrapNodeKey(
				fromBase64(row.wrapped_key),
				parent,
				nodeKeyAAD('parent', id, version, row.holder_id, row.holder_key_version)
			);
		} else {
			throw new Error(`No key for ${id}`);
		}
		try {
			const key = await importNodeKey(raw);
			this.keys.set(cacheKey, key);
			return key;
		} finally {
			raw.fill(0);
		}
	}

	/** Decrypt a keyed blob of a node: its header names the node and the key version. */
	private async decryptBlob(data: ArrayBuffer, nodeId: string): Promise<Blob> {
		const header = keyedBlobHeader(data);
		if (!header)
			throw new Error(
				'This file is still on its owner’s old key and can’t be opened through a link yet.'
			);
		if (header.nodeId !== nodeId) throw new Error('The server sent another file');
		return decryptNodeContent(
			data,
			nodeId,
			header.version,
			await this.nodeKey(nodeId, header.version)
		);
	}

	/** Download and decrypt a file. Counts against the link's download limit. */
	async readFile(item: LinkedItem): Promise<Blob> {
		const data = await (
			await this.get(`/nodes/${encodeURIComponent(item.id)}/download`)
		).arrayBuffer();
		const plain = await this.decryptBlob(data, item.id);
		return new Blob([plain], { type: item.mime_type || 'application/octet-stream' });
	}

	/** A document's content (TipTap JSON), decrypted with its file's key. */
	async readDocument(item: LinkedItem): Promise<unknown> {
		const res = await this.get(`/nodes/${encodeURIComponent(item.id)}/download`);
		const envelope = JSON.parse(await res.text()) as { _encrypted?: unknown } | null;
		return decryptDocEnvelope(envelope, item.id, (v) => this.nodeKey(item.id, v));
	}

	/** An image of a linked document, decrypted, as an object URL (the caller revokes it). */
	async documentImage(fileId: string, imageId: string, type: string): Promise<string> {
		const res = await this.get(
			`/nodes/${encodeURIComponent(fileId)}/images/${encodeURIComponent(imageId)}`
		);
		const plain = await this.decryptBlob(await res.arrayBuffer(), fileId);
		return URL.createObjectURL(new Blob([plain], { type }));
	}
}

const MARKER_FEK = '[FARAL_DOC_FEK]';

/**
 * Decrypt a document's stored content: `[FARAL_DOC_FEK]` + base64([4B key version][12B IV][ct]),
 * with the file id and the version as AAD (the same format as docs-crypto). A document with no
 * content yet comes back as it is; anything else that is not encrypted is refused.
 */
export async function decryptDocEnvelope(
	envelope: { _encrypted?: unknown } | null,
	fileId: string,
	keyFor: (version: number) => Promise<CryptoKey>
): Promise<unknown> {
	const encrypted = envelope?._encrypted;
	if (typeof encrypted !== 'string') {
		// Only a document that holds nothing yet may be unencrypted (null, or `{}`).
		if (
			envelope == null ||
			(typeof envelope === 'object' &&
				!Array.isArray(envelope) &&
				Object.keys(envelope).length === 0)
		)
			return envelope;
		throw new Error('This document is stored without encryption, so it was not opened.');
	}
	if (!encrypted.startsWith(MARKER_FEK)) {
		throw new Error(
			'This document is still on its owner’s old key and can’t be opened through a link yet.'
		);
	}
	const body = fromBase64(encrypted.slice(MARKER_FEK.length));
	if (body.length < 4 + 12 + 16) throw new Error('The document is cut off');
	const version = new DataView(body.buffer, body.byteOffset).getUint32(0);
	const aad = new Uint8Array(20);
	aad.set(uuidBytes(fileId), 0);
	new DataView(aad.buffer).setUint32(16, version);
	const plain = await crypto.subtle.decrypt(
		{ name: 'AES-GCM', iv: body.slice(4, 16), additionalData: aad },
		await keyFor(version),
		body.slice(16)
	);
	return JSON.parse(new TextDecoder().decode(plain));
}

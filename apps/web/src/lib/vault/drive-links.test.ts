import { beforeEach, describe, expect, it, vi } from 'vitest';

// Drive links end to end, with real WebCrypto on both sides: the owner's client makes links on the
// real key tree (drive-keys, drive-links), and the public viewer (link-viewer) opens them through
// a stand-in server that stores what the owner sent and checks the auth value the way
// internal/drive/links.go does. Rotations carry links to new keys.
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
	};
	type Node = {
		id: string;
		name: string;
		mime_type: string;
		parent: string | null;
		version: number;
		is_folder: boolean;
		blob?: Uint8Array;
	};
	type Link = Record<string, unknown> & {
		id: string;
		node_id: string;
		auth_hash: string;
		revoked?: boolean;
	};
	return {
		APIError,
		owner: '11111111-1111-4111-8111-111111111111',
		rootKeys: new Map<string, CryptoKey>(),
		versions: new Map<string, number>(),
		nodes: new Map<string, Node>(),
		rows: [] as Row[],
		links: new Map<string, Link>(),
		images: new Map<string, Uint8Array>(),
		createFails: 0
	};
});

vi.mock('$lib/config.js', () => ({ API_URL: '' }));
vi.mock('$lib/api/client.js', () => ({ APIError: h.APIError, api: {} }));
vi.mock('$lib/vault/vault.svelte.js', () => ({ vault: {} }));
vi.mock('$lib/stores/auth.svelte.js', () => ({ auth: { user: { email: 'alice@example.com' } } }));
vi.mock('$lib/kms/content-crypto.js', () => ({
	getOrCreateContentKey: async (ref: string) => {
		if (!h.rootKeys.has(ref))
			h.rootKeys.set(
				ref,
				await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
					'encrypt',
					'decrypt'
				])
			);
		return h.rootKeys.get(ref)!;
	},
	encryptContent: vi.fn(),
	decryptContent: vi.fn()
}));
vi.mock('$lib/kms/keyring.js', () => ({
	keyring: {
		loadNodeVersion: async (id: string) => h.versions.get(id) ?? null,
		storeNodeVersion: async (id: string, v: number) => void h.versions.set(id, v)
	}
}));
vi.mock('@faral/keys', async (importOriginal) => ({
	...(await importOriginal<typeof import('@faral/keys')>()),
	// Argon2id's WASM doesn't load here (packages/keys tests it).
	argon2Hash: async (pass: string, salt: Uint8Array) =>
		new Uint8Array(
			await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${pass}|${Array.from(salt)}`))
		)
}));
vi.mock('./drive-files.js', () => ({ prepareForSharing: async (id: string) => item(id) }));

function treeRow(id: string) {
	const n = h.nodes.get(id)!;
	return h.rows.find(
		(r) =>
			r.node_id === id &&
			r.key_version === n.version &&
			(r.holder_type === 'root' || r.holder_type === 'parent')
	);
}

function item(id: string) {
	const n = h.nodes.get(id)!;
	return {
		id,
		name: n.name,
		mime_type: n.mime_type,
		is_folder: n.is_folder,
		size_bytes: n.blob?.length ?? 0,
		created_at: '',
		updated_at: '',
		key_version: n.version,
		tree_key: treeRow(id)
	};
}

vi.mock('$lib/api/drive.js', () => ({
	getPendingKeys: async () => ({ owner_id: h.owner, root_key_version: 1, pending: [] }),
	getKeyPath: async (id: string) => {
		const path = [];
		for (let cur: string | null = id; cur; cur = h.nodes.get(cur)!.parent) path.push(treeRow(cur)!);
		return { path };
	},
	getSuccessors: async (id: string) => ({
		successors: h.rows.filter((r) => r.node_id === id && r.holder_type === 'successor')
	}),
	getFile: async (id: string) => item(id),
	createLink: async (nodeId: string, body: Record<string, unknown>) => {
		if (h.createFails > 0) {
			h.createFails--;
			throw new h.APIError(409, 'key_version_changed');
		}
		const n = h.nodes.get(nodeId)!;
		if (body.key_version !== n.version) throw new h.APIError(409, 'key_version_changed');
		const link = {
			...body,
			node_id: nodeId,
			manager_key_version: body.key_version,
			download_count: 0
		} as never;
		h.links.set(body.id as string, link);
		h.rows.push({
			node_id: nodeId,
			key_version: n.version,
			holder_type: 'link',
			holder_id: body.id as string,
			wrapped_key: body.wrapped_key as string
		});
		return { ...(link as object), needs_passphrase: !!body.kdf_salt };
	}
}));

/** The public routes, as the stand-in server answers them. */
async function publicRoute(url: string, init?: RequestInit): Promise<Response> {
	const json = (status: number, body: unknown) =>
		new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
	const m = /\/api\/public\/links\/([^/]+)(.*)$/.exec(url);
	if (!m) return json(404, {});
	const link = h.links.get(m[1]);
	if (!link || link.revoked) return json(404, { error: 'link unavailable' });
	const path = m[2];
	if (path === '')
		return json(200, {
			needs_passphrase: !!link.kdf_salt,
			kdf_salt: link.kdf_salt,
			kdf_params: link.kdf_params
		});
	const header = (init?.headers as Record<string, string>)?.['X-Link-Auth'] ?? '';
	const sum = new Uint8Array(
		await crypto.subtle.digest(
			'SHA-256',
			Uint8Array.from(atob(header), (c) => c.charCodeAt(0))
		)
	);
	if (btoa(String.fromCharCode(...sum)) !== link.auth_hash)
		return json(401, { error: 'wrong passphrase' });

	const root = link.node_id;
	const within = (id: string) => {
		for (let cur: string | null = id; cur; cur = h.nodes.get(cur)?.parent ?? null)
			if (cur === root) return true;
		return false;
	};
	const linkRow = () =>
		h.rows.find(
			(r) =>
				r.holder_type === 'link' &&
				r.holder_id === link.id &&
				r.key_version === h.nodes.get(root)!.version
		);
	if (path === '/open') {
		return json(200, {
			link: {
				node_id: root,
				recipient_kek: link.recipient_kek,
				expires_at: link.expires_at,
				download_count: 0
			},
			node: { ...item(root), tree_key: undefined },
			link_row: linkRow()
		});
	}
	const n = /^\/nodes\/([^/]+)(\/[a-z-]+)?(?:\/(.+))?$/.exec(path)!;
	const id = n[1];
	if (!within(id)) return json(404, { error: 'file not found' });
	switch (n[2]) {
		case undefined:
			return json(200, item(id));
		case '/children':
			return json(200, {
				items: [...h.nodes.values()].filter((c) => c.parent === id).map((c) => item(c.id))
			});
		case '/key-path': {
			const out = [];
			for (let cur: string | null = id; cur && cur !== root; cur = h.nodes.get(cur)!.parent)
				out.push(treeRow(cur));
			return json(200, { path: [...out, linkRow()] });
		}
		case '/successors':
			return json(200, {
				successors: h.rows.filter((r) => r.node_id === id && r.holder_type === 'successor')
			});
		case '/download':
			return new Response(h.nodes.get(id)!.blob!.slice());
		case '/images':
			return new Response(h.images.get(n[3])!.slice());
	}
	return json(404, {});
}

import {
	buildRotation,
	newNodeKey,
	resetDriveKeys,
	type Rotation,
	type SubtreeEntry
} from './drive-keys.js';
import { encryptNodeContent } from './drive-crypto.js';
import { encryptDocContentForFile } from './docs-crypto.js';
import { createDriveLink, driveLinkUrl, linkUrl } from './drive-links.js';
import { linkIkm, passphraseHash, secretFromFragment } from './link-crypto.js';
import { fromBase64 } from './key-wrap.js';
import { getLinkInfo, LinkError, LinkViewer, decryptDocEnvelope } from '$lib/links/link-viewer.js';

const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const F = ID(1),
	P = ID(2),
	D = ID(3),
	S = ID(4),
	Q = ID(5);
const IMG = ID(9);
const DOC_BODY = {
	type: 'doc',
	content: [
		{ type: 'paragraph', content: [{ type: 'text', text: 'minutes' }] },
		{ type: 'image', attrs: { faralImage: `doc/${IMG}`, faralMime: 'image/png' } }
	]
};

async function create(
	id: string,
	name: string,
	parent: string | null,
	kind: 'folder' | 'file' | 'doc',
	content?: string
) {
	const p = parent ? h.nodes.get(parent)! : null;
	const made = await newNodeKey(id, p ? { id: p.id, key_version: p.version } : null);
	h.rows.push({ ...made.tree_row, node_id: id, key_version: 1 });
	const node = {
		id,
		name,
		parent,
		version: 1,
		is_folder: kind === 'folder',
		mime_type:
			kind === 'folder'
				? 'application/x-directory'
				: kind === 'doc'
					? 'application/vnd.faral.doc'
					: 'text/plain'
	} as {
		id: string;
		name: string;
		mime_type: string;
		parent: string | null;
		version: number;
		is_folder: boolean;
		blob?: Uint8Array;
	};
	if (kind === 'file')
		node.blob = new Uint8Array(
			await (
				await encryptNodeContent(id, 1, made.key, new TextEncoder().encode(content).buffer)
			).arrayBuffer()
		);
	if (kind === 'doc') {
		node.blob = new TextEncoder().encode(
			JSON.stringify(await encryptDocContentForFile(DOC_BODY, id, 1, made.key))
		);
		h.images.set(
			IMG,
			new Uint8Array(
				await (
					await encryptNodeContent(id, 1, made.key, new Uint8Array([137, 80, 78, 71]).buffer)
				).arrayBuffer()
			)
		);
	}
	h.nodes.set(id, node);
	return made.key;
}

/** A link's id and ikm from its URL, as the /s/ page reads them. */
function fromUrl(url: string) {
	const u = new URL(url);
	const secret = secretFromFragment(u.hash)!;
	return { id: u.pathname.split('/')[2], secret };
}

function subtree(rootId: string): SubtreeEntry[] {
	const out: SubtreeEntry[] = [];
	const queue = [rootId];
	while (queue.length) {
		const id = queue.shift()!;
		const n = h.nodes.get(id)!;
		out.push({
			id,
			parent_id: n.parent,
			is_folder: n.is_folder,
			is_doc: n.mime_type === 'application/vnd.faral.doc',
			key_version: n.version,
			trashed: false,
			tree_key: treeRow(id) as never,
			members: [],
			links: [...h.links.values()]
				.filter((l) => l.node_id === id && !l.revoked)
				.map((l) => ({
					link_id: l.id,
					manager_kek: l.manager_kek as string,
					manager_secret: l.manager_secret as string,
					manager_key_version: l.manager_key_version as number
				}))
		});
		for (const c of h.nodes.values()) if (c.parent === id) queue.push(c.id);
	}
	return out;
}

function apply(rot: Rotation, revoked?: string) {
	for (const rn of rot.nodes) {
		const to = rn.from_version + 1;
		h.rows = h.rows.filter((r) => r.node_id !== rn.node_id || r.holder_type === 'successor');
		h.nodes.get(rn.node_id)!.version = to;
		h.rows.push({ ...rn.tree_row, node_id: rn.node_id, key_version: to });
		if (rn.successor)
			h.rows.push({
				node_id: rn.node_id,
				key_version: rn.from_version,
				holder_type: 'successor',
				holder_id: rn.node_id,
				holder_key_version: to,
				wrapped_key: rn.successor
			});
		for (const l of rn.links) {
			h.rows.push({
				node_id: rn.node_id,
				key_version: to,
				holder_type: 'link',
				holder_id: l.link_id,
				wrapped_key: l.wrapped_key
			});
			Object.assign(h.links.get(l.link_id)!, {
				manager_kek: l.manager_kek,
				manager_secret: l.manager_secret,
				manager_key_version: to
			});
		}
	}
	for (const c of rot.children) {
		h.rows = h.rows.filter(
			(r) => !(r.node_id === c.node_id && (r.holder_type === 'root' || r.holder_type === 'parent'))
		);
		h.rows.push({
			...c.tree_row,
			node_id: c.node_id,
			key_version: h.nodes.get(c.node_id)!.version
		});
	}
	if (revoked) h.links.get(revoked)!.revoked = true;
}

beforeEach(() => {
	resetDriveKeys();
	h.rootKeys.clear();
	h.versions.clear();
	h.nodes.clear();
	h.rows = [];
	h.links.clear();
	h.images.clear();
	h.createFails = 0;
	vi.stubGlobal('location', { origin: 'https://app.example' });
	vi.stubGlobal('fetch', vi.fn(publicRoute));
});

const week = () => ({ expiresAt: new Date(Date.now() + 7 * 864e5), passphrase: false });

describe('a folder link', () => {
	it('opens the folder for whoever has the URL, and nothing else', async () => {
		await create(F, 'Team', null, 'folder');
		await create(P, 'notes.txt', F, 'file', 'hello from the team');
		await create(D, 'Minutes.fdoc', F, 'doc');
		await create(Q, 'private.txt', null, 'file', 'not shared');

		const made = await createDriveLink(F, week());
		expect(made.passphrase).toBeNull();
		expect(made.url).toMatch(/^https:\/\/app\.example\/s\/[0-9a-f-]{36}#[A-Za-z0-9_-]{43}$/);
		// The server never gets the secret, the link key or the node key.
		const stored = h.links.get(made.link.id)!;
		const { id, secret } = fromUrl(made.url);
		expect(JSON.stringify(stored)).not.toContain(made.url.split('#')[1]);
		expect(id).toBe(made.link.id);

		expect(await getLinkInfo(id)).toEqual({ needs_passphrase: false });
		const viewer = await LinkViewer.open(id, linkIkm(secret));
		expect(viewer.root.id).toBe(F);
		const children = await viewer.children(F);
		expect(children.map((c) => c.name).sort()).toEqual(['Minutes.fdoc', 'notes.txt']);
		const notes = children.find((c) => c.id === P)!;
		expect(await (await viewer.readFile(notes)).text()).toBe('hello from the team');
		expect(await viewer.readDocument(children.find((c) => c.id === D)!)).toEqual(DOC_BODY);
		const img = await viewer.documentImage(D, IMG, 'image/png');
		expect(img).toMatch(/^blob:/);
		URL.revokeObjectURL(img);
		await expect(viewer.node(Q)).rejects.toBeInstanceOf(LinkError);
		expect((await viewer.node(P)).name).toBe('notes.txt');
		expect(await viewer.node(F)).toBe(viewer.root);

		// The owner shows the same URL again from what the server keeps.
		expect(await driveLinkUrl(F, stored as never)).toBe(made.url);
	});

	it('refuses the wrong secret, and a link that is gone', async () => {
		await create(F, 'Team', null, 'folder');
		const made = await createDriveLink(F, week());
		const { id } = fromUrl(made.url);
		await expect(LinkViewer.open(id, linkIkm(new Uint8Array(32)))).rejects.toMatchObject({
			status: 401
		});
		await expect(getLinkInfo(ID(77))).rejects.toMatchObject({
			status: 404,
			message: 'link unavailable'
		});
	});

	it('makes the link again when the node rotated while it was made', async () => {
		await create(F, 'Team', null, 'folder');
		h.createFails = 1;
		const made = await createDriveLink(F, week());
		expect(h.links.has(made.link.id)).toBe(true);
		h.createFails = 3;
		await expect(createDriveLink(F, week())).rejects.toThrow('key_version_changed');
	});
});

describe('a passphrase link', () => {
	it('needs the passphrase as well as the URL', async () => {
		await create(P, 'notes.txt', null, 'file', 'secret notes');
		const made = await createDriveLink(P, { ...week(), passphrase: true, maxDownloads: 3 });
		expect(made.passphrase!.split(' ')).toHaveLength(6);
		expect(h.links.get(made.link.id)!.max_downloads).toBe(3);
		const { id, secret } = fromUrl(made.url);

		const info = await getLinkInfo(id);
		expect(info.needs_passphrase).toBe(true);
		await expect(LinkViewer.open(id, linkIkm(secret))).rejects.toMatchObject({ status: 401 });
		const wrong = await passphraseHash('wrong words', fromBase64(info.kdf_salt!), info.kdf_params!);
		await expect(LinkViewer.open(id, linkIkm(secret, wrong))).rejects.toMatchObject({
			status: 401
		});

		const hash = await passphraseHash(
			made.passphrase!.toUpperCase(),
			fromBase64(info.kdf_salt!),
			info.kdf_params!
		);
		const viewer = await LinkViewer.open(id, linkIkm(secret, hash));
		expect(await (await viewer.readFile(viewer.root)).text()).toBe('secret notes');
	});
});

describe('rotation', () => {
	it('carries links over to the new keys, and leaves out the revoked one', async () => {
		await create(F, 'Team', null, 'folder');
		await create(S, 'Sub', F, 'folder');
		await create(P, 'notes.txt', S, 'file', 'still readable');
		await create(D, 'Minutes.fdoc', F, 'doc');
		const keep = await createDriveLink(F, week());
		const gone = await createDriveLink(F, week());

		const { rotation, applied } = await buildRotation(subtree(F), null, gone.link.id);
		const onF = rotation.nodes.find((n) => n.node_id === F)!;
		expect(onF.links.map((l) => l.link_id)).toEqual([keep.link.id]);
		apply(rotation, gone.link.id);
		applied();

		// The kept link opens onto the new keys; the document's old content still decrypts
		// through its successor row.
		const { id, secret } = fromUrl(keep.url);
		const viewer = await LinkViewer.open(id, linkIkm(secret));
		const sub = (await viewer.children(F)).find((c) => c.id === S)!;
		expect(sub.key_version).toBe(2);
		const notes = (await viewer.children(S))[0];
		expect(await (await viewer.readFile(notes)).text()).toBe('still readable');
		expect(await viewer.readDocument(await viewer.node(D))).toEqual(DOC_BODY);
		expect(await driveLinkUrl(F, h.links.get(keep.link.id) as never)).toBe(keep.url);

		// The revoked link is gone.
		await expect(getLinkInfo(gone.link.id)).rejects.toMatchObject({ status: 404 });
	});

	// The server keeps the rows from before a rotation and serves them again. This browser
	// saw the newer key of the folder, so it does not go back to the replaced one.
	it('the viewer does not go back to a key that was replaced', async () => {
		const stored = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => stored.get(k) ?? null,
			setItem: (k: string, v: string) => void stored.set(k, v)
		});
		await create(F, 'Team', null, 'folder');
		await create(P, 'notes.txt', F, 'file', 'old text');
		const made = await createDriveLink(F, week());
		const { id, secret } = fromUrl(made.url);
		await LinkViewer.open(id, linkIkm(secret));

		const before = {
			rows: h.rows.map((r) => ({ ...r })),
			versions: [...h.nodes.values()].map((n) => [n.id, n.version] as const),
			link: { ...h.links.get(id)! }
		};
		const { rotation, applied } = await buildRotation(subtree(F), null);
		apply(rotation);
		applied();
		await LinkViewer.open(id, linkIkm(secret));
		expect(JSON.parse(stored.get(`faral:link-key-versions:${id}`)!)[F]).toBe(2);

		h.rows = before.rows;
		for (const [node, version] of before.versions) h.nodes.get(node)!.version = version;
		Object.assign(h.links.get(id)!, before.link);
		await expect(LinkViewer.open(id, linkIkm(secret))).rejects.toThrow('older key');
		// A browser that never saw the link has nothing to compare with.
		stored.clear();
		await expect(LinkViewer.open(id, linkIkm(secret))).resolves.toBeTruthy();
		// Storage that holds something else is read as nothing seen.
		stored.set(`faral:link-key-versions:${id}`, '[1]');
		await expect(LinkViewer.open(id, linkIkm(secret))).resolves.toBeTruthy();
		stored.set(`faral:link-key-versions:${id}`, 'not json');
		await expect(LinkViewer.open(id, linkIkm(secret))).resolves.toBeTruthy();
		vi.unstubAllGlobals();
	});

	it('refuses a link whose manager fields are behind its node', async () => {
		await create(F, 'Team', null, 'folder');
		const made = await createDriveLink(F, week());
		h.links.get(made.link.id)!.manager_key_version = 5;
		await expect(buildRotation(subtree(F), null)).rejects.toThrow('out of step');
	});
});

describe('the viewer refuses what isn’t right', () => {
	it('a blob of another node, a legacy blob, a version it has no key for', async () => {
		await create(F, 'Team', null, 'folder');
		await create(P, 'a.txt', F, 'file', 'a');
		await create(Q, 'b.txt', F, 'file', 'b');
		const made = await createDriveLink(F, week());
		const { id, secret } = fromUrl(made.url);
		const viewer = await LinkViewer.open(id, linkIkm(secret));
		const [a] = (await viewer.children(F)).filter((c) => c.id === P);

		h.nodes.get(P)!.blob = h.nodes.get(Q)!.blob;
		await expect(viewer.readFile(a)).rejects.toThrow('another file');
		h.nodes.get(P)!.blob = new Uint8Array(64);
		await expect(viewer.readFile(a)).rejects.toThrow('old key');
		await expect(viewer.nodeKey(P, 9)).rejects.toThrow('at version 9');
		await expect(viewer.nodeKey(P, 0)).rejects.toThrow('at version 0');
	});

	it('a document envelope it doesn’t know, and content that is not encrypted', async () => {
		const key = async () => {
			throw new Error('no key needed');
		};
		await expect(decryptDocEnvelope({ _encrypted: '[FARAL_DOC_AES]x' }, P, key)).rejects.toThrow(
			'old key'
		);
		await expect(decryptDocEnvelope({ _encrypted: '[FARAL_DOC_FEK]AAAA' }, P, key)).rejects.toThrow(
			'cut off'
		);
		// A link page shows nothing the server could have written itself.
		await expect(decryptDocEnvelope({ type: 'doc' } as never, P, key)).rejects.toThrow(
			'without encryption'
		);
		await expect(
			decryptDocEnvelope({ type: 'doc', content: [{ type: 'paragraph' }] } as never, P, key)
		).rejects.toThrow('without encryption');
		// A document with no content yet still opens.
		expect(await decryptDocEnvelope({}, P, key)).toEqual({});
		expect(await decryptDocEnvelope(null, P, key)).toBeNull();
	});

	it('builds URLs with the fragment only', () => {
		expect(linkUrl(F, new Uint8Array(32), 'https://x')).toBe(
			`https://x/s/${F}#AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`
		);
	});
});

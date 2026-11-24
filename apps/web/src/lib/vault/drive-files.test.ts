import { beforeEach, describe, expect, it, vi } from 'vitest';

// Drive files on the key tree, end to end with real WebCrypto: the node keys, the FSK1 and FCH3
// blobs and the legacy per-user key. Only the server is a stand-in: it keeps file rows, tree rows
// and blobs, and answers the way the API does (including the key tree's 409s).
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
		id: string;
		name: string;
		mime_type: string;
		parent_id: string | null;
		is_folder: boolean;
		key_version: number | null;
		tree_key: Record<string, unknown> | null;
		trashed: boolean;
	};
	return {
		APIError,
		owner: '11111111-1111-4111-8111-111111111111',
		contentKeys: new Map<string, CryptoKey>(),
		files: new Map<string, Row>(),
		blobs: new Map<string, Uint8Array>(),
		chunked: new Map<string, Uint8Array[]>(),
		versions: new Map<string, number>(),
		servedVersion: undefined as string | undefined,
		rekeyLoses: false,
		// Folders shared with someone or linked: legacy files can't be moved in.
		shared: new Set<string>(),
		calls: [] as string[]
	};
});

vi.mock('$lib/kms/content-crypto.js', () => ({
	getOrCreateContentKey: async (ref: string) => {
		if (!h.contentKeys.has(ref)) {
			h.contentKeys.set(
				ref,
				await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
					'encrypt',
					'decrypt'
				])
			);
		}
		return h.contentKeys.get(ref)!;
	}
}));
vi.mock('$lib/stores/auth.svelte.js', () => ({ auth: { user: { email: 'alice@example.com' } } }));
vi.mock('$lib/kms/keyring.js', () => ({
	keyring: {
		loadNodeVersion: async (id: string) => h.versions.get(id) ?? null,
		storeNodeVersion: async (id: string, v: number) => void h.versions.set(id, v)
	}
}));
vi.mock('$lib/api/client.js', () => ({
	APIError: h.APIError,
	authFetch: async (url: string) => {
		const id = url.split('/')[4];
		const blob = h.blobs.get(id);
		if (!blob) return new Response(null, { status: 404 });
		const row = h.files.get(id)!;
		const headers: Record<string, string> = {};
		const v = h.servedVersion ?? (row.key_version == null ? undefined : String(row.key_version));
		if (v) headers['X-Key-Version'] = v;
		return new Response(blob.slice(), { headers });
	}
}));
vi.mock('$lib/api/drive.js', () => {
	const conflict = (code: string) => new h.APIError(409, code);
	const insert = (
		id: string,
		name: string,
		type: string,
		parentId: string | undefined,
		isFolder: boolean,
		tree_row: Record<string, unknown>
	) => {
		if (h.files.has(id)) throw conflict('node_exists');
		const row = {
			id,
			name,
			mime_type: type,
			parent_id: parentId ?? null,
			is_folder: isFolder,
			key_version: 1,
			tree_key: { ...tree_row, node_id: id, key_version: 1 },
			trashed: false
		};
		h.files.set(id, row);
		return row;
	};
	return {
		downloadFileUrl: (id: string) => `/api/drive/files/${id}/download`,
		getFile: async (id: string) => {
			h.calls.push(`getFile ${id}`);
			const row = h.files.get(id);
			if (!row) throw new h.APIError(404, 'file not found');
			return { ...row };
		},
		getPendingKeys: async () => ({ owner_id: h.owner, root_key_version: 1, pending: [] }),
		keyFolders: async () => ({ keyed: [], refused: [] }),
		getKeyPath: async (id: string) => {
			const path = [];
			for (
				let cur = h.files.get(id);
				cur;
				cur = cur.parent_id ? h.files.get(cur.parent_id) : undefined
			) {
				if (cur.tree_key) path.push(cur.tree_key);
			}
			return { path };
		},
		createFolder: async (
			name: string,
			parentId: string | undefined,
			node: { id: string; tree_row: Record<string, unknown> }
		) => insert(node.id, name, 'application/x-directory', parentId, true, node.tree_row),
		uploadFile: async (
			file: File,
			parentId: string | undefined,
			node: { id: string; tree_row: Record<string, unknown> }
		) => {
			const row = insert(node.id, file.name, file.type, parentId, false, node.tree_row);
			h.blobs.set(node.id, new Uint8Array(await file.arrayBuffer()));
			return { id: row.id, name: row.name, size: file.size };
		},
		initChunkedUpload: async () => ({ uploadId: 'up', fileId: 'blob-id', s3Key: 'k' }),
		uploadChunk: async (uploadId: string, _k: string, part: number, blob: Blob) => {
			const parts = h.chunked.get(uploadId) ?? [];
			parts[part - 1] = new Uint8Array(await blob.arrayBuffer());
			h.chunked.set(uploadId, parts);
			return { etag: `e${part}`, partNumber: part };
		},
		rekeyInit: async (id: string) => {
			h.calls.push(`rekeyInit ${id}`);
			return { s3_key: `staging-${id}`, upload_id: `rk-${id}` };
		},
		rekeyCommit: async (
			id: string,
			body: {
				new_s3_key: string;
				upload_id: string;
				sha256: string;
				size: number;
				tree_row: Record<string, unknown>;
				old_s3_key: string;
			}
		) => {
			h.calls.push(`rekeyCommit ${id}`);
			if (h.rekeyLoses) throw conflict('already_keyed');
			const parts = h.chunked.get(body.upload_id)!;
			const joined = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
			let off = 0;
			for (const p of parts) {
				joined.set(p, off);
				off += p.length;
			}
			const sum = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', joined)), (b) =>
				b.toString(16).padStart(2, '0')
			).join('');
			if (sum !== body.sha256 || joined.length !== body.size) throw new h.APIError(400, 'mismatch');
			const row = h.files.get(id)!;
			row.key_version = 1;
			row.tree_key = { ...body.tree_row, node_id: id, key_version: 1 };
			h.blobs.set(id, joined);
			return { key_version: 1, size: joined.length };
		},
		finalizeChunkedUpload: async (req: {
			id: string;
			tree_row: Record<string, unknown>;
			fileName: string;
			fileType: string;
			parentId?: string;
			parts: unknown[];
			totalSize: number;
		}) => {
			const row = insert(req.id, req.fileName, req.fileType, req.parentId, false, req.tree_row);
			const parts = h.chunked.get('up')!;
			h.chunked.delete('up');
			expect(req.parts).toHaveLength(parts.length);
			const joined = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
			let off = 0;
			for (const p of parts) {
				joined.set(p, off);
				off += p.length;
			}
			h.blobs.set(req.id, joined);
			h.chunked.delete('up');
			return { id: row.id, name: row.name, size: req.totalSize };
		},
		moveFile: async (id: string, parentId: string | null, treeRow?: Record<string, unknown>) => {
			h.calls.push(`moveFile ${id}`);
			const row = h.files.get(id)!;
			if (row.key_version == null && parentId && h.shared.has(parentId))
				throw conflict('node_unkeyed');
			if (row.key_version != null && !treeRow) throw conflict('tree_row_required');
			row.parent_id = parentId;
			if (treeRow) row.tree_key = { ...treeRow, node_id: id, key_version: row.key_version };
			return { status: 'moved' };
		},
		moveFolder: async (id: string, parentId: string | null, treeRow?: Record<string, unknown>) => {
			h.calls.push(`moveFolder ${id}`);
			const row = h.files.get(id)!;
			if (row.key_version == null && parentId && h.shared.has(parentId))
				throw conflict('node_unkeyed');
			row.parent_id = parentId;
			if (treeRow) row.tree_key = { ...treeRow, node_id: id, key_version: row.key_version };
			return { status: 'moved' };
		},
		restoreTrashItem: async (id: string, treeRow?: Record<string, unknown>) => {
			h.calls.push(`restore ${id} ${treeRow ? 'with row' : 'without row'}`);
			const row = h.files.get(id)!;
			const parent = row.parent_id ? h.files.get(row.parent_id) : null;
			if (parent?.trashed && row.key_version != null) {
				if (!treeRow) throw conflict('tree_row_required');
				row.parent_id = null;
				row.tree_key = { ...treeRow, node_id: id, key_version: row.key_version };
			}
			row.trashed = false;
			return { status: 'restored' };
		}
	};
});

import { encryptFileContent } from './drive-crypto.js';
import { resetDriveKeys } from './drive-keys.js';
import {
	copyDriveFile,
	createDriveFolder,
	migrateLegacyFile,
	moveDriveNode,
	readDriveFile,
	readDriveFileById,
	restoreDocumentNode,
	restoreDriveNode,
	uploadDriveFile
} from './drive-files.js';

const text = (s: string, name = 'note.txt') =>
	new File([new TextEncoder().encode(s)], name, { type: 'text/plain' });
// A copy of the server's row, as a listing would hand it to the client (loosely typed: the stand-in
// keeps a few fields of its own).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const row = (id: string): any => ({ ...h.files.get(id)! });

beforeEach(() => {
	resetDriveKeys();
	h.contentKeys.clear();
	h.files.clear();
	h.blobs.clear();
	h.chunked.clear();
	h.versions.clear();
	h.servedVersion = undefined;
	h.rekeyLoses = false;
	h.shared.clear();
	h.calls.length = 0;
});

describe('uploading and reading', () => {
	it('stores a small file as FSK1 under its own node, and reads it back', async () => {
		const up = await uploadDriveFile(text('quarterly numbers'), null);
		const blob = h.blobs.get(up.id)!;
		expect(new TextDecoder().decode(blob.slice(0, 4))).toBe('FSK1');
		expect(new TextDecoder().decode(blob)).not.toContain('quarterly');
		expect(row(up.id).tree_key).toMatchObject({ holder_type: 'root', holder_id: h.owner });

		const plain = await readDriveFile(row(up.id));
		expect(await plain.text()).toBe('quarterly numbers');
		expect(plain.type).toBe('text/plain');

		// Another device, nothing cached: the key comes from the tree row and the root key.
		resetDriveKeys();
		expect(await (await readDriveFileById(up.id)).text()).toBe('quarterly numbers');
	});

	it('stores a large file as FCH3 chunks inside a folder, and reads it back', async () => {
		const folder = await createDriveFolder('Videos', null);
		const big = new Uint8Array(4 * 1024 * 1024 * 2 + 123);
		for (let i = 0; i < big.length; i += 4096) big[i] = i & 0xff;
		const progress: number[] = [];
		const up = await uploadDriveFile(
			new File([big], 'v.bin', { type: 'video/mp4' }),
			folder.id,
			(done) => progress.push(done)
		);

		expect(progress.at(-1)).toBe(big.length);
		const blob = h.blobs.get(up.id)!;
		expect(new TextDecoder().decode(blob.slice(0, 4))).toBe('FCH3');
		expect(row(up.id).tree_key).toMatchObject({ holder_type: 'parent', holder_id: folder.id });

		resetDriveKeys();
		const plain = new Uint8Array(await (await readDriveFile(row(up.id))).arrayBuffer());
		expect(plain.length).toBe(big.length);
		expect(Buffer.from(plain).equals(Buffer.from(big))).toBe(true);
	});

	// The server swaps one keyed blob for another of the owner's: the header names the wrong node,
	// so it is refused before anything is decrypted.
	it('refuses a blob served for another file', async () => {
		const a = await uploadDriveFile(text('A'), null);
		const b = await uploadDriveFile(text('B'), null);
		h.blobs.set(a.id, h.blobs.get(b.id)!);
		await expect(readDriveFile(row(a.id))).rejects.toThrow('another file');
	});

	it('refuses a keyed blob served as a legacy file', async () => {
		const a = await uploadDriveFile(text('A'), null);
		h.files.get(a.id)!.key_version = null; // the server says it has no key
		h.servedVersion = '';
		resetDriveKeys();
		await expect(readDriveFile({ ...row(a.id), tree_key: null })).rejects.toThrow();
	});

	it('reads a legacy file with the per-user key, unless this device has seen it keyed', async () => {
		const legacyId = '22222222-2222-4222-8222-222222222222';
		const blob = await encryptFileContent(text('old pdf'));
		h.files.set(legacyId, {
			id: legacyId,
			name: 'old.pdf',
			mime_type: 'application/pdf',
			parent_id: null,
			is_folder: false,
			key_version: null,
			tree_key: null,
			trashed: false
		});
		h.blobs.set(legacyId, new Uint8Array(await blob.arrayBuffer()));
		expect(await (await readDriveFile(row(legacyId))).text()).toBe('old pdf');

		h.versions.set(legacyId, 1);
		resetDriveKeys();
		await expect(readDriveFile(row(legacyId))).rejects.toThrow('without its key');
	});

	// A tab holding an older row than the blob it was served refetches the row first.
	it('refetches the row when the served key version differs from the one it holds', async () => {
		const a = await uploadDriveFile(text('fresh'), null);
		const stale = { ...row(a.id), key_version: null, tree_key: null };
		expect(await (await readDriveFile(stale)).text()).toBe('fresh');
		expect(h.calls).toContain(`getFile ${a.id}`);
	});

	it('fails on an HTTP error', async () => {
		await expect(
			readDriveFile({ id: '33333333-3333-4333-8333-333333333333', key_version: 1 })
		).rejects.toThrow('Download failed (404)');
	});
});

describe('copy, move, restore', () => {
	// A copy re-encrypts under a new key: sharing the copy must never hand out the original.
	it('copies by re-encrypting under a new id and key', async () => {
		const original = await uploadDriveFile(text('contract'), null);
		const copy = await copyDriveFile(row(original.id), null);
		expect(copy.id).not.toBe(original.id);
		expect(row(copy.id).name).toBe('Copy of note.txt');
		expect(row(copy.id).tree_key!.wrapped_key).not.toBe(row(original.id).tree_key!.wrapped_key);
		expect(await (await readDriveFile(row(copy.id))).text()).toBe('contract');

		// The copy's blob does not decrypt as the original: different node, different key.
		h.blobs.set(original.id, h.blobs.get(copy.id)!);
		await expect(readDriveFile(row(original.id))).rejects.toThrow();
	});

	it('moves a keyed file with its key re-wrapped for the new folder', async () => {
		const from = await createDriveFolder('From', null);
		const to = await createDriveFolder('To', null);
		const up = await uploadDriveFile(text('moving'), from.id);

		await moveDriveNode(row(up.id), to.id);
		expect(row(up.id).tree_key).toMatchObject({ holder_type: 'parent', holder_id: to.id });

		resetDriveKeys();
		expect(await (await readDriveFile(row(up.id))).text()).toBe('moving');

		await moveDriveNode(row(to.id), from.id);
		expect(h.calls).toContain(`moveFolder ${to.id}`);
		resetDriveKeys();
		// Still readable through the moved folder.
		expect(await (await readDriveFile(row(up.id))).text()).toBe('moving');
	});

	it('moves a legacy file without a row', async () => {
		const legacyId = '44444444-4444-4444-8444-444444444444';
		h.files.set(legacyId, {
			id: legacyId,
			name: 'l',
			mime_type: 'x',
			parent_id: null,
			is_folder: false,
			key_version: null,
			tree_key: null,
			trashed: false
		});
		await moveDriveNode(row(legacyId), null);
		expect(h.calls).toContain(`moveFile ${legacyId}`);
	});

	it('restores out of a trashed folder by sending a root row when the server asks', async () => {
		const folder = await createDriveFolder('F', null);
		const up = await uploadDriveFile(text('inside'), folder.id);
		h.files.get(up.id)!.trashed = true;
		h.files.get(folder.id)!.trashed = true;

		await restoreDriveNode(up.id);
		expect(h.calls).toEqual(
			expect.arrayContaining([`restore ${up.id} without row`, `restore ${up.id} with row`])
		);
		expect(row(up.id).parent_id).toBeNull();
		expect(row(up.id).tree_key).toMatchObject({ holder_type: 'root' });

		resetDriveKeys();
		expect(await (await readDriveFile(row(up.id))).text()).toBe('inside');
	});

	it('restores without a row when none is needed, and passes other errors on', async () => {
		const up = await uploadDriveFile(text('x'), null);
		h.files.get(up.id)!.trashed = true;
		await restoreDriveNode(up.id);
		expect(h.calls.filter((c) => c.startsWith('restore'))).toEqual([
			`restore ${up.id} without row`
		]);

		const restore = vi.fn().mockRejectedValue(new h.APIError(500, 'boom'));
		await expect(restoreDocumentNode('d', async () => up.id, restore)).rejects.toThrow('boom');
	});

	it('restores a document by re-wrapping its file for the root when asked', async () => {
		const up = await uploadDriveFile(text('doc'), null);
		const restore = vi
			.fn()
			.mockRejectedValueOnce(new h.APIError(409, 'tree_row_required'))
			.mockResolvedValueOnce({ status: 'ok' });
		await restoreDocumentNode('doc-1', async () => up.id, restore);
		expect(restore).toHaveBeenCalledTimes(2);
		expect(restore.mock.calls[1][1]).toMatchObject({ holder_type: 'root', holder_id: h.owner });

		// Without a file id there is nothing to re-wrap.
		const noFile = vi.fn().mockRejectedValue(new h.APIError(409, 'tree_row_required'));
		await expect(restoreDocumentNode('doc-2', async () => null, noFile)).rejects.toThrow(
			'tree_row_required'
		);
	});
});

describe('moving legacy files to their own key (phase 3)', () => {
	async function legacyFile(
		id: string,
		content: Uint8Array<ArrayBuffer>,
		parent: string | null = null
	) {
		const blob = await encryptFileContent(new File([content], 'old.bin'));
		h.files.set(id, {
			id,
			name: 'old.bin',
			mime_type: 'application/octet-stream',
			parent_id: parent,
			is_folder: false,
			key_version: null,
			tree_key: null,
			trashed: false
		});
		h.blobs.set(id, new Uint8Array(await blob.arrayBuffer()));
		return { ...row(id), s3_key: `legacy-${id}` };
	}
	const ID = '55555555-5555-4555-8555-555555555555';

	it('re-encrypts a small file as FSK1 and commits it with its root row', async () => {
		const old = await legacyFile(ID, new TextEncoder().encode('old pdf'));
		const plain = await readDriveFile(old);
		expect(await migrateLegacyFile(old, plain)).toBe(true);

		expect(row(ID).key_version).toBe(1);
		expect(row(ID).tree_key).toMatchObject({ holder_type: 'root', holder_id: h.owner });
		expect(new TextDecoder().decode(h.blobs.get(ID)!.slice(0, 4))).toBe('FSK1');

		// Another device reads it with its own key now, and never as legacy again.
		resetDriveKeys();
		expect(await (await readDriveFile(row(ID))).text()).toBe('old pdf');
	});

	it('re-encrypts a large file as FCH3 parts inside a keyed folder', async () => {
		const folder = await createDriveFolder('F', null);
		const big = new Uint8Array(4 * 1024 * 1024 + 99);
		big[0] = 7;
		big[big.length - 1] = 9;
		const old = await legacyFile(ID, big, folder.id);
		expect(await migrateLegacyFile(old, new Blob([big]))).toBe(true);
		expect(h.calls.filter((c) => c.startsWith('rekey'))).toEqual([
			`rekeyInit ${ID}`,
			`rekeyCommit ${ID}`
		]);
		expect(new TextDecoder().decode(h.blobs.get(ID)!.slice(0, 4))).toBe('FCH3');
		expect(row(ID).tree_key).toMatchObject({ holder_type: 'parent', holder_id: folder.id });

		resetDriveKeys();
		const back = new Uint8Array(await (await readDriveFile(row(ID))).arrayBuffer());
		expect(Buffer.from(back).equals(Buffer.from(big))).toBe(true);
	});

	// Another device committed first: this key lost, and must never be used.
	it('drops its key when the commit loses, and leaves the file to the winner', async () => {
		const old = await legacyFile(ID, new TextEncoder().encode('x'));
		h.rekeyLoses = true;
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		expect(await migrateLegacyFile(old, await readDriveFile(old))).toBe(false);
		warn.mockRestore();
		expect(row(ID).key_version).toBeNull();
		// The file still reads as legacy: nothing of the failed attempt is cached as its key.
		expect(await (await readDriveFile(row(ID))).text()).toBe('x');
	});

	it('migrates on an explicit open only, without making the open wait', async () => {
		const old = await legacyFile(ID, new TextEncoder().encode('open me'));
		expect(await (await readDriveFile(old)).text()).toBe('open me');
		expect(h.calls.some((c) => c.startsWith('rekey'))).toBe(false);

		expect(await (await readDriveFile(old, { migrate: true })).text()).toBe('open me');
		await vi.waitFor(() => expect(h.calls).toContain(`rekeyCommit ${ID}`));
		expect(row(ID).key_version).toBe(1);
	});

	it('leaves keyed files, files without a blob, and files already migrating alone', async () => {
		const keyed = await uploadDriveFile(text('k'), null);
		expect(await migrateLegacyFile({ ...row(keyed.id), s3_key: 'k' }, new Blob(['k']))).toBe(false);
		expect(await migrateLegacyFile({ id: ID, key_version: null }, new Blob(['x']))).toBe(false);

		const old = await legacyFile(ID, new TextEncoder().encode('once'));
		const plain = await readDriveFile(old);
		const [a, b] = await Promise.all([
			migrateLegacyFile(old, plain),
			migrateLegacyFile(old, plain)
		]);
		expect([a, b].filter(Boolean)).toHaveLength(1);
		expect(h.calls.filter((c) => c === `rekeyInit ${ID}`)).toHaveLength(1);
	});
});

describe('moving a legacy file into a shared or linked folder', () => {
	const OLD = '66666666-6666-4666-8666-666666666666';
	async function legacy(id: string, isFolder = false) {
		const blob = await encryptFileContent(
			new File([new TextEncoder().encode('old report')], 'r.pdf')
		);
		// The server's row carries where its blob is, which the migration needs.
		h.files.set(id, {
			id,
			name: 'r.pdf',
			mime_type: 'application/pdf',
			parent_id: null,
			is_folder: isFolder,
			key_version: null,
			tree_key: null,
			trashed: false,
			s3_key: `legacy-${id}`
		} as never);
		if (!isFolder) h.blobs.set(id, new Uint8Array(await blob.arrayBuffer()));
		return { ...row(id), s3_key: `legacy-${id}` };
	}

	// Its members and links couldn't open a file on the owner's per-user key: it moves to its own
	// key first, then moves in as a keyed node.
	it('moves the file to its own key first', async () => {
		await legacy(OLD);
		const team = await createDriveFolder('Team', null);
		h.shared.add(team.id);

		await moveDriveNode(row(OLD), team.id);
		expect(h.calls).toEqual(expect.arrayContaining([`rekeyCommit ${OLD}`]));
		expect(row(OLD).key_version).toBe(1);
		expect(row(OLD).parent_id).toBe(team.id);
		expect(row(OLD).tree_key).toMatchObject({ holder_type: 'parent', holder_id: team.id });
		resetDriveKeys();
		expect(await (await readDriveFile(row(OLD))).text()).toBe('old report');
	});

	it('stops when the file can’t be moved to its own key, and passes other refusals on', async () => {
		await legacy(OLD);
		const team = await createDriveFolder('Team', null);
		h.shared.add(team.id);
		h.rekeyLoses = true;
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await expect(moveDriveNode(row(OLD), team.id)).rejects.toThrow('ready to move there');
		warn.mockRestore();
		expect(row(OLD).parent_id).toBeNull();

		// A legacy folder is keyed on load; nothing to do here but pass the refusal on.
		const FOLDER = '77777777-7777-4777-8777-777777777777';
		await legacy(FOLDER, true);
		await expect(moveDriveNode(row(FOLDER), team.id)).rejects.toThrow('node_unkeyed');
	});
});

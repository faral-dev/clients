import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { testAccount, wrapItemKey, type TestAccount } from '$lib/testing/account.js';

// Real crypto end to end: a real account root wraps a real AES drive key, and AES-GCM
// does the file encryption. Only the storage around it is faked: KMS is a map of wrapped keys
// per user, and the keyring is the per-device cache of unwrapped keys.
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
		vault: {
			ensureContentKey: async () => true,
			contentPublicKey: null as unknown,
			contentPrivateKey: null as unknown,
			rootSecret: null as Uint8Array | null,
			privateKey: null as unknown
		},
		auth: { user: { email: 'alice@example.com' } as { email: string } | null },
		kms: new Map<string, string>(), // ref -> base64 wrapped key
		cache: new Map<string, CryptoKey>(),
		fetchFails: null as Error | null,
		storeCalls: 0,
		conflicts: 0,
		// Runs inside a create, before the insert: another device getting there first.
		beforeCreate: null as ((ref: string) => Promise<void>) | null
	};
});

vi.mock('$lib/api/client.js', () => ({ APIError: h.APIError }));
vi.mock('$lib/vault/vault.svelte.js', () => ({ vault: h.vault }));
vi.mock('$lib/stores/auth.svelte.js', () => ({ auth: h.auth }));
vi.mock('$lib/kms/keyring.js', () => ({
	keyring: {
		loadContentKey: async (ref: string) => h.cache.get(ref) ?? null,
		storeContentKey: async (ref: string, raw: ArrayBuffer) => {
			const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [
				'encrypt',
				'decrypt'
			]);
			h.cache.set(ref, key);
			return key;
		}
	}
}));
vi.mock('$lib/kms/client.js', () => ({
	fetchContentKey: async (ref: string) => {
		if (h.fetchFails) throw h.fetchFails;
		const wrapped = h.kms.get(ref);
		if (!wrapped) throw new h.APIError(404, 'key not found');
		return { encrypted_content_key: wrapped };
	},
	// Insert-only, like KMS: a ref that already has a key answers 409 and keeps the stored one.
	createContentKey: async (ref: string, wrapped: Uint8Array) => {
		h.storeCalls++;
		if (h.beforeCreate) await h.beforeCreate(ref);
		if (h.kms.has(ref)) {
			h.conflicts++;
			throw new h.APIError(409, 'content key already exists');
		}
		h.kms.set(ref, Buffer.from(wrapped).toString('base64'));
	}
}));

import {
	decryptData,
	decryptFileContent,
	decryptNodeContent,
	encryptData,
	encryptFileChunked,
	encryptFileContent,
	encryptNodeChunked,
	encryptNodeContent,
	keyedBlobHeader
} from './drive-crypto.js';

let alice: TestAccount;
let bob: TestAccount;
let signedIn: TestAccount;

function signInAs(email: string, keys: TestAccount) {
	signedIn = keys;
	h.auth.user = { email };
	h.vault.contentPublicKey = keys.content.pub;
	h.vault.contentPrivateKey = keys.content.priv;
	h.vault.rootSecret = keys.root;
	h.vault.privateKey = keys.master.priv;
}

/** A new device or session: nothing cached locally, KMS unchanged. */
function newDevice() {
	h.cache.clear();
}

function bytes(n: number, seed = 1): Uint8Array<ArrayBuffer> {
	const out = new Uint8Array(n);
	for (let i = 0; i < n; i++) out[i] = (i * 31 + seed) & 0xff;
	return out;
}

async function blobBytes(b: Blob): Promise<Uint8Array<ArrayBuffer>> {
	return new Uint8Array(await b.arrayBuffer());
}

/** Encrypt in chunks and join the parts the way S3 multipart assembles them. */
async function encryptChunkedJoined(data: Uint8Array<ArrayBuffer>, chunkSize: number) {
	const parts: Uint8Array<ArrayBuffer>[] = [];
	for await (const { blob } of encryptFileChunked(new File([data.slice()], 'big.bin'), chunkSize)) {
		parts.push(await blobBytes(blob));
	}
	const joined = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let off = 0;
	for (const p of parts) {
		joined.set(p, off);
		off += p.length;
	}
	return { parts, joined };
}

function containsRun(haystack: Uint8Array, needle: Uint8Array): boolean {
	outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
		for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
		return true;
	}
	return false;
}

beforeAll(async () => {
	alice = await testAccount('alice@example.com');
	bob = await testAccount('bob@example.com');
});

beforeEach(() => {
	h.kms.clear();
	h.cache.clear();
	h.fetchFails = null;
	h.storeCalls = 0;
	h.conflicts = 0;
	h.beforeCreate = null;
	h.vault.ensureContentKey = async () => true;
	signInAs('alice@example.com', alice);
});

describe('single-blob files', () => {
	it('round-trips file content, and the blob is IV + ciphertext, not the plaintext', async () => {
		const data = new TextEncoder().encode('quarterly numbers: 42, 17, 99');
		const enc = await blobBytes(await encryptFileContent(new File([data], 'q.txt')));

		// 12-byte IV + plaintext + 16-byte GCM tag.
		expect(enc.length).toBe(12 + data.length + 16);
		expect(containsRun(enc, data.subarray(0, 12))).toBe(false);

		const dec = await blobBytes(await decryptFileContent(enc.buffer as ArrayBuffer));
		expect(dec).toEqual(data);
	});

	it('uses a fresh IV per encryption', async () => {
		const file = new File([bytes(64)], 'a.bin');
		const a = await blobBytes(await encryptFileContent(file));
		const b = await blobBytes(await encryptFileContent(file));
		expect(a.subarray(0, 12)).not.toEqual(b.subarray(0, 12));
		expect(a).not.toEqual(b);
	});

	it('round-trips raw bytes, encrypting only the given view of a larger buffer', async () => {
		const backing = bytes(100);
		const view = backing.subarray(10, 30);
		const dec = await decryptData(await (await encryptData(view)).arrayBuffer());
		expect(dec).toEqual(backing.slice(10, 30));
	});

	it('rejects a tampered blob', async () => {
		const enc = await blobBytes(await encryptFileContent(new File([bytes(256)], 'a.bin')));
		enc[40] ^= 0x01;
		await expect(decryptFileContent(enc.buffer as ArrayBuffer)).rejects.toThrow();
	});

	it("does not decrypt another user's file", async () => {
		const enc = await (await encryptFileContent(new File([bytes(128)], 'a.bin'))).arrayBuffer();
		signInAs('bob@example.com', bob);
		newDevice();
		await expect(decryptFileContent(enc)).rejects.toThrow();
	});

	it('refuses to encrypt without the content key (vault locked)', async () => {
		h.vault.contentPublicKey = null;
		h.vault.contentPrivateKey = null;
		h.vault.rootSecret = null;
		h.vault.privateKey = null;
		await expect(encryptFileContent(new File([bytes(8)], 'a.bin'))).rejects.toThrow(
			'Content key not available'
		);
		expect(h.storeCalls).toBe(0);
	});
});

describe('drive key lifecycle', () => {
	it('creates the key once, stores it wrapped in KMS, and reuses it on another device', async () => {
		const enc = await (await encryptFileContent(new File([bytes(32)], 'a.bin'))).arrayBuffer();
		expect(h.storeCalls).toBe(1);
		expect(h.kms.has('drive:alice@example.com')).toBe(true);

		newDevice();
		const dec = await blobBytes(await decryptFileContent(enc));
		expect(dec).toEqual(bytes(32));
		// The second device unwrapped the stored key rather than making a new one.
		expect(h.storeCalls).toBe(1);
	});

	// Regression: any KMS error used to be read as "no key yet", so a KMS outage made the client
	// generate a new key and overwrite the user's real one, losing every file.
	it('does not replace the stored key when KMS is unreachable', async () => {
		const enc = await (await encryptFileContent(new File([bytes(32)], 'a.bin'))).arrayBuffer();
		const stored = h.kms.get('drive:alice@example.com');

		newDevice();
		h.fetchFails = new h.APIError(503, 'kms unavailable');
		await expect(encryptFileContent(new File([bytes(8)], 'b.bin'))).rejects.toThrow(
			'kms unavailable'
		);
		h.fetchFails = new TypeError('Failed to fetch');
		await expect(encryptFileContent(new File([bytes(8)], 'b.bin'))).rejects.toThrow(
			'Failed to fetch'
		);

		expect(h.storeCalls).toBe(1);
		expect(h.kms.get('drive:alice@example.com')).toBe(stored);

		h.fetchFails = null;
		expect(await blobBytes(await decryptFileContent(enc))).toEqual(bytes(32));
	});

	it('does not replace a stored key it cannot unwrap', async () => {
		await encryptFileContent(new File([bytes(8)], 'a.bin'));
		const stored = h.kms.get('drive:alice@example.com');

		// Same address, but the device holds another account's root secret.
		newDevice();
		h.vault.rootSecret = bob.root;
		await expect(encryptFileContent(new File([bytes(8)], 'b.bin'))).rejects.toThrow();
		expect(h.kms.get('drive:alice@example.com')).toBe(stored);
	});
});

/** A drive key wrapped for the signed-in user, as another of their devices would store it. */
async function wrappedKey(raw: Uint8Array<ArrayBuffer>): Promise<string> {
	return Buffer.from(await wrapItemKey(signedIn, `drive:${signedIn.email}`, raw)).toString(
		'base64'
	);
}

async function aesKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
	return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

// Two devices doing their first upload at once both see 404 and both create a key. KMS keeps the
// first and answers 409 to the second, which must then use the stored key: encrypting with its
// own would leave the file unreadable everywhere else.
describe('drive key creation race', () => {
	const REF = 'drive:alice@example.com';

	it('on 409, fetches the stored key and encrypts with that, never with the losing key', async () => {
		const winner = bytes(32, 42);
		h.beforeCreate = async (ref) => {
			h.beforeCreate = null;
			h.kms.set(ref, await wrappedKey(winner));
		};

		const enc = await (await encryptFileContent(new File([bytes(64)], 'a.bin'))).arrayBuffer();

		expect(h.storeCalls).toBe(1);
		expect(h.conflicts).toBe(1);
		// The stored key is the winner's, untouched by our create.
		const stored = h.kms.get(REF);
		expect(stored).toBeDefined();
		// The ciphertext opens with the winner's key, so ours was never used.
		const iv = new Uint8Array(enc, 0, 12);
		const plain = await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv },
			await aesKey(winner),
			new Uint8Array(enc, 12)
		);
		expect(new Uint8Array(plain)).toEqual(bytes(64));
		// And the key cached on this device is the winner's too, so later files match.
		const enc2 = await (await encryptFileContent(new File([bytes(16, 5)], 'b.bin'))).arrayBuffer();
		const plain2 = await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: new Uint8Array(enc2, 0, 12) },
			await aesKey(winner),
			new Uint8Array(enc2, 12)
		);
		expect(new Uint8Array(plain2)).toEqual(bytes(16, 5));
		expect(h.kms.get(REF)).toBe(stored);
	});

	it('two devices creating at once end up on one key', async () => {
		const [a, b] = await Promise.all([
			encryptFileContent(new File([bytes(40, 1)], 'a.bin')).then((x) => x.arrayBuffer()),
			encryptFileContent(new File([bytes(40, 2)], 'b.bin')).then((x) => x.arrayBuffer())
		]);
		newDevice();
		expect(await blobBytes(await decryptFileContent(a))).toEqual(bytes(40, 1));
		expect(await blobBytes(await decryptFileContent(b))).toEqual(bytes(40, 2));
	});

	it('a create that fails for another reason is thrown, and nothing is encrypted', async () => {
		h.beforeCreate = async () => {
			throw new h.APIError(500, 'store failed');
		};
		await expect(encryptFileContent(new File([bytes(8)], 'a.bin'))).rejects.toThrow('store failed');
		expect(h.kms.has(REF)).toBe(false);
		expect(h.cache.has(REF)).toBe(false);
	});

	it('a create that answers success but stored nothing is not trusted', async () => {
		// A server that claims success without storing: the read-back finds nothing.
		const realSet = h.kms.set.bind(h.kms);
		h.kms.set = (() => h.kms) as typeof h.kms.set;
		try {
			await expect(encryptFileContent(new File([bytes(8)], 'a.bin'))).rejects.toThrow(
				'key not found'
			);
		} finally {
			h.kms.set = realSet;
		}
		expect(h.cache.has(REF)).toBe(false);
	});
});

describe('chunked files (FCH2)', () => {
	const CHUNK = 1000;

	it('refuses a file with more chunks than the 2-byte index can number', async () => {
		const gen = encryptFileChunked(new File([new Uint8Array(0x10000)], 'huge.bin'), 1);
		await expect(gen.next()).rejects.toThrow('File is too large to encrypt');
	});

	it('rejects a blob whose header is cut off', async () => {
		const cut = new TextEncoder().encode('FCH2\0\0\0');
		await expect(decryptFileContent(cut.buffer as ArrayBuffer)).rejects.toThrow(
			'header is cut off'
		);
	});

	it('rejects trailing bytes too short to be a chunk', async () => {
		const { joined } = await encryptChunkedJoined(bytes(CHUNK, 4), CHUNK);
		const trailing = new Uint8Array([...joined, 0, 1, 2]);
		await expect(decryptFileContent(trailing.buffer as ArrayBuffer)).rejects.toThrow(
			'out of order or cut off'
		);
	});

	it('round-trips when the uploaded parts are joined in order', async () => {
		const data = bytes(3 * CHUNK + 123, 7);
		const { parts, joined } = await encryptChunkedJoined(data, CHUNK);

		expect(parts).toHaveLength(4);
		// The first part starts with the header, so the stored blob is self-describing.
		expect(new TextDecoder().decode(joined.subarray(0, 4))).toBe('FCH2');
		const view = new DataView(joined.buffer);
		expect(view.getUint32(4)).toBe(CHUNK);
		expect(view.getUint32(8)).toBe(4);
		expect(containsRun(joined, data.subarray(0, 16))).toBe(false);

		const dec = await blobBytes(await decryptFileContent(joined.buffer as ArrayBuffer));
		expect(dec).toEqual(data);
	});

	it('round-trips a file that is an exact multiple of the chunk size', async () => {
		const data = bytes(2 * CHUNK, 3);
		const { parts, joined } = await encryptChunkedJoined(data, CHUNK);
		expect(parts).toHaveLength(2);
		expect(await blobBytes(await decryptFileContent(joined.buffer as ArrayBuffer))).toEqual(data);
	});

	it('rejects swapped chunks', async () => {
		const { parts } = await encryptChunkedJoined(bytes(3 * CHUNK, 9), CHUNK);
		const header = parts[0].subarray(0, 32);
		const c0 = parts[0].subarray(32);
		// Reassemble as header, chunk 0, chunk 2, chunk 1 (each keeping its own index bytes).
		const swapped = new Uint8Array([...header, ...c0, ...parts[2], ...parts[1]]);
		await expect(decryptFileContent(swapped.buffer as ArrayBuffer)).rejects.toThrow();

		// Relabelling the indexes so they count up still fails: the AAD binds each chunk's position.
		const relabelled = new Uint8Array([...header, ...c0, ...parts[2], ...parts[1]]);
		const v = new DataView(relabelled.buffer);
		v.setUint16(32 + c0.length, 1);
		v.setUint16(32 + c0.length + parts[2].length, 2);
		await expect(decryptFileContent(relabelled.buffer as ArrayBuffer)).rejects.toThrow();
	});

	it('rejects a truncated file, even when the header is rewritten to match', async () => {
		const { parts } = await encryptChunkedJoined(bytes(3 * CHUNK, 5), CHUNK);
		const truncated = new Uint8Array([...parts[0], ...parts[1]]);
		await expect(decryptFileContent(truncated.buffer as ArrayBuffer)).rejects.toThrow(
			'chunks are missing'
		);

		new DataView(truncated.buffer).setUint32(8, 2);
		await expect(decryptFileContent(truncated.buffer as ArrayBuffer)).rejects.toThrow();
	});

	it('rejects a chunk moved in from another file', async () => {
		const a = await encryptChunkedJoined(bytes(2 * CHUNK, 1), CHUNK);
		const b = await encryptChunkedJoined(bytes(2 * CHUNK, 2), CHUNK);
		const mixed = new Uint8Array([...a.parts[0], ...b.parts[1]]);
		await expect(decryptFileContent(mixed.buffer as ArrayBuffer)).rejects.toThrow();
	});

	it('rejects a tampered chunk and a cut-off chunk', async () => {
		const { joined } = await encryptChunkedJoined(bytes(2 * CHUNK, 4), CHUNK);
		const tampered = joined.slice();
		tampered[32 + 18 + 5] ^= 0xff;
		await expect(decryptFileContent(tampered.buffer as ArrayBuffer)).rejects.toThrow();

		const cut = joined.slice(0, joined.length - 10);
		await expect(decryptFileContent(cut.buffer as ArrayBuffer)).rejects.toThrow(
			'out of order or cut off'
		);
	});

	it("does not decrypt another user's chunked file", async () => {
		const { joined } = await encryptChunkedJoined(bytes(2 * CHUNK, 4), CHUNK);
		signInAs('bob@example.com', bob);
		newDevice();
		await expect(decryptFileContent(joined.buffer as ArrayBuffer)).rejects.toThrow();
	});
});

describe('older chunked formats (read only)', () => {
	const CHUNK = 500;

	/** Build chunks the way the client did before FCH2: AAD is the 2-byte index alone. */
	async function legacyChunks(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
		// Make sure the drive key exists, then use it directly.
		await encryptData(new Uint8Array(1));
		const key = h.cache.get('drive:alice@example.com')!;
		const out: number[] = [];
		for (let i = 0; i * CHUNK < data.length; i++) {
			const iv = crypto.getRandomValues(new Uint8Array(12));
			const aad = new Uint8Array(2);
			new DataView(aad.buffer).setUint16(0, i);
			const ct = new Uint8Array(
				await crypto.subtle.encrypt(
					{ name: 'AES-GCM', iv, additionalData: aad },
					key,
					data.slice(i * CHUNK, (i + 1) * CHUNK)
				)
			);
			const head = new Uint8Array(6);
			new DataView(head.buffer).setUint16(0, i);
			new DataView(head.buffer).setUint32(2, ct.length);
			out.push(...head, ...iv, ...ct);
		}
		return new Uint8Array(out);
	}

	// Large files uploaded through S3 multipart before FCH2 have no header at all.
	it('reads headerless chunk runs', async () => {
		const data = bytes(3 * CHUNK + 10, 8);
		const run = await legacyChunks(data);
		expect(await blobBytes(await decryptFileContent(run.buffer as ArrayBuffer))).toEqual(data);
	});

	it('reads FCH1 files written by the old server-side assembly', async () => {
		const data = bytes(2 * CHUNK + 1, 6);
		const run = await legacyChunks(data);
		const header = new Uint8Array(16);
		header.set(new TextEncoder().encode('FCH1'));
		new DataView(header.buffer).setUint32(4, CHUNK);
		new DataView(header.buffer).setUint32(8, 3);
		const blob = new Uint8Array([...header, ...run]);
		expect(await blobBytes(await decryptFileContent(blob.buffer as ArrayBuffer))).toEqual(data);
	});
});

// Keyed blobs carry their node and key version in an authenticated header (drive-key-tree).
describe('keyed blobs (FSK1, FCH3)', () => {
	const NODE = '0a0b0c0d-0000-4000-8000-000000000001';
	const OTHER = '0a0b0c0d-0000-4000-8000-000000000002';

	async function nodeKey(): Promise<CryptoKey> {
		return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
			'encrypt',
			'decrypt'
		]);
	}

	it('names its node and version in the header, and decrypts only as that node and version', async () => {
		const key = await nodeKey();
		const data = bytes(100, 3);
		const blob = await blobBytes(await encryptNodeContent(NODE, 2, key, data.buffer));
		expect(new TextDecoder().decode(blob.subarray(0, 4))).toBe('FSK1');
		expect(keyedBlobHeader(blob.buffer)).toEqual({ nodeId: NODE, version: 2 });
		expect(await blobBytes(await decryptNodeContent(blob.buffer, NODE, 2, key))).toEqual(data);

		await expect(decryptNodeContent(blob.buffer, OTHER, 2, key)).rejects.toThrow('another file');
		await expect(decryptNodeContent(blob.buffer, NODE, 1, key)).rejects.toThrow(
			'another key version'
		);
		await expect(decryptNodeContent(blob.buffer, NODE, 2, await nodeKey())).rejects.toThrow();

		// The header is authenticated: relabelling it to another node breaks decryption.
		const relabelled = blob.slice();
		relabelled.set(new Uint8Array(16).fill(0xab), 4);
		const fake = keyedBlobHeader(relabelled.buffer)!;
		await expect(decryptNodeContent(relabelled.buffer, fake.nodeId, 2, key)).rejects.toThrow();
		await expect(decryptNodeContent(blob.slice(0, 30).buffer, NODE, 2, key)).rejects.toThrow(
			'cut off'
		);
	});

	it('chunks large content as FCH3 bound to its node', async () => {
		const key = await nodeKey();
		const data = bytes(3 * 1000 + 7, 5);
		const parts: Uint8Array[] = [];
		for await (const { blob } of encryptNodeChunked(NODE, 1, key, new Blob([data]), 1000)) {
			parts.push(await blobBytes(blob));
		}
		expect(parts).toHaveLength(4);
		const joined = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
		let off = 0;
		for (const p of parts) {
			joined.set(p, off);
			off += p.length;
		}
		expect(new TextDecoder().decode(joined.subarray(0, 4))).toBe('FCH3');
		expect(keyedBlobHeader(joined.buffer)).toEqual({ nodeId: NODE, version: 1 });
		expect(await blobBytes(await decryptNodeContent(joined.buffer, NODE, 1, key))).toEqual(data);
		await expect(decryptNodeContent(joined.buffer, OTHER, 1, key)).rejects.toThrow('another file');
		await expect(
			decryptNodeContent(joined.slice(0, joined.length - 5).buffer, NODE, 1, key)
		).rejects.toThrow('Corrupt');
		const dropped = new Uint8Array([...joined.subarray(0, 32 + parts[0].length - 32)]);
		await expect(decryptNodeContent(dropped.buffer, NODE, 1, key)).rejects.toThrow('missing');
	});

	it('never reads a keyed blob as legacy, and never reads a legacy blob as keyed', async () => {
		const key = await nodeKey();
		const keyed = await blobBytes(await encryptNodeContent(NODE, 1, key, bytes(10).buffer));
		await expect(decryptFileContent(keyed.buffer)).rejects.toThrow('its own key');
		const legacy = await blobBytes(await encryptFileContent(new File([bytes(10)], 'a')));
		expect(keyedBlobHeader(legacy.buffer)).toBeNull();
		await expect(decryptNodeContent(legacy.buffer, NODE, 1, key)).rejects.toThrow('Not a keyed');
	});
});

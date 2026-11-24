import { beforeAll, beforeEach, describe, it, expect, vi } from 'vitest';
import { testAccount, wrapItemKey, type TestAccount } from '$lib/testing/account.js';

// Real crypto end to end: docs-crypto -> kms/content-crypto -> AES-GCM, with the documents key
// wrapped under a real account root. Only storage is faked: KMS is a map of wrapped
// keys, the keyring a map of unwrapped keys cached on this device.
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
		auth: { user: { email: 'me@example.com' } as { email: string } | null },
		kms: new Map<string, string>(),
		cache: new Map<string, CryptoKey>(),
		// Node keys of document files, by `${file id}:${version}` (the key tree is tested on its own).
		nodeKeys: new Map<string, CryptoKey>(),
		fetchFails: null as Error | null,
		conflicts: 0,
		// Runs inside a create, before the insert: another device getting there first.
		beforeCreate: null as ((ref: string) => Promise<void>) | null
	};
});

vi.mock('$lib/api/client.js', () => ({ APIError: h.APIError }));
vi.mock('./drive-keys.js', async (actual) => ({
	...(await actual<typeof import('./drive-keys.js')>()),
	nodeKey: async (node: { id: string; key_version?: number | null }) => {
		const key = h.nodeKeys.get(`${node.id}:${node.key_version}`);
		if (!key) throw new Error(`no key for ${node.id} at ${node.key_version}`);
		return key;
	}
}));
vi.mock('$lib/vault/vault.svelte.js', () => ({ vault: h.vault }));
vi.mock('./drive-files.js', () => ({
	loadDriveRow: async (id: string) => ({ id, key_version: 2 })
}));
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
		if (h.beforeCreate) await h.beforeCreate(ref);
		if (h.kms.has(ref)) {
			h.conflicts++;
			throw new h.APIError(409, 'content key already exists');
		}
		h.kms.set(ref, Buffer.from(wrapped).toString('base64'));
	}
}));

import {
	encryptDocContent,
	encryptDocContentForFile,
	decryptDocContent,
	docContentMarker,
	isDocContentEncrypted,
	refreshDocFile,
	registerDocFile,
	registeredDocFile,
	DocDecryptError
} from './docs-crypto.js';

let me: TestAccount;
let other: TestAccount;

/** Sign in as an account, or with `null` keys: signed in, vault locked. */
function useKeys(email: string, keys: TestAccount | null) {
	h.auth.user = { email };
	h.vault.contentPublicKey = keys?.content.pub ?? null;
	h.vault.contentPrivateKey = keys?.content.priv ?? null;
	h.vault.rootSecret = keys?.root ?? null;
	h.vault.privateKey = keys?.master.priv ?? null;
}

const DOC = {
	type: 'doc',
	content: [
		{ type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Board minutes' }] },
		{ type: 'paragraph', content: [{ type: 'text', text: 'Acquisition approved at 4.2M' }] }
	]
};

beforeAll(async () => {
	me = await testAccount('me@example.com');
	other = await testAccount('other@example.com');
});

beforeEach(() => {
	h.kms.clear();
	h.cache.clear();
	h.fetchFails = null;
	h.conflicts = 0;
	h.beforeCreate = null;
	useKeys('me@example.com', me);
});

describe('encryptDocContent', () => {
	it('wraps the content in a marked envelope that does not contain the plaintext', async () => {
		const enc = (await encryptDocContent(DOC)) as { _encrypted: string };
		expect(Object.keys(enc)).toEqual(['_encrypted']);
		expect(enc._encrypted.startsWith('[FARAL_DOC_AES]')).toBe(true);
		expect(JSON.stringify(enc)).not.toContain('Board minutes');
		expect(JSON.stringify(enc)).not.toContain('Acquisition');
		expect(isDocContentEncrypted(enc)).toBe(true);
	});

	it('round-trips, also on another device that fetches the key from KMS', async () => {
		const enc = await encryptDocContent(DOC);
		expect(await decryptDocContent('doc-1', enc)).toEqual(DOC);

		h.cache.clear();
		expect(await decryptDocContent('doc-1', enc)).toEqual(DOC);
	});

	it('produces different ciphertext for the same content', async () => {
		const a = (await encryptDocContent(DOC)) as { _encrypted: string };
		const b = (await encryptDocContent(DOC)) as { _encrypted: string };
		expect(a._encrypted).not.toBe(b._encrypted);
	});

	// Regression: with nothing cached on the device, encrypting used to generate a new documents
	// key and store it over the one in KMS, so every existing document became unreadable. A new
	// device that saves before it has opened anything is exactly that case.
	it('encrypts with the existing documents key on a new device', async () => {
		const older = await encryptDocContent(DOC);
		const stored = h.kms.get('documents:me@example.com');

		h.cache.clear();
		const newer = await encryptDocContent({ type: 'doc', content: [] });

		expect(h.kms.get('documents:me@example.com')).toBe(stored);
		h.cache.clear();
		expect(await decryptDocContent('doc-1', older)).toEqual(DOC);
		expect(await decryptDocContent('doc-2', newer)).toEqual({ type: 'doc', content: [] });
	});

	it('does not replace the documents key when KMS is unreachable', async () => {
		const older = await encryptDocContent(DOC);
		const stored = h.kms.get('documents:me@example.com');

		h.cache.clear();
		h.fetchFails = new h.APIError(502, 'bad gateway');
		await expect(encryptDocContent(DOC)).rejects.toThrow('bad gateway');
		expect(h.kms.get('documents:me@example.com')).toBe(stored);

		h.fetchFails = null;
		expect(await decryptDocContent('doc-1', older)).toEqual(DOC);
	});

	// Two devices saving their first document at once both see 404 and both create a documents
	// key. KMS keeps the first and answers 409; the second must use the stored key, not its own.
	it('on 409, encrypts with the stored documents key, never with the losing key', async () => {
		const winner = crypto.getRandomValues(new Uint8Array(32));
		const winnerWrapped = await wrapItemKey(me, 'documents:me@example.com', winner);
		h.beforeCreate = async (ref) => {
			h.beforeCreate = null;
			h.kms.set(ref, Buffer.from(winnerWrapped).toString('base64'));
		};

		const enc = await encryptDocContent(DOC);
		expect(h.conflicts).toBe(1);
		expect(h.kms.get('documents:me@example.com')).toBe(
			Buffer.from(winnerWrapped).toString('base64')
		);

		// The winning device has only the stored key, and it opens what this device wrote.
		h.cache.clear();
		expect(await decryptDocContent('doc-1', enc)).toEqual(DOC);
	});

	it('two devices creating the documents key at once end up on one key', async () => {
		const [a, b] = await Promise.all([
			encryptDocContent(DOC),
			encryptDocContent({ type: 'doc', content: [] })
		]);
		h.cache.clear();
		expect(await decryptDocContent('doc-a', a)).toEqual(DOC);
		expect(await decryptDocContent('doc-b', b)).toEqual({ type: 'doc', content: [] });
	});

	it('refuses to encrypt without the content key, rather than storing plaintext', async () => {
		useKeys('me@example.com', null);
		await expect(encryptDocContent(DOC)).rejects.toThrow('Encryption key not available');
		expect(h.kms.size).toBe(0);
	});
});

describe('decryptDocContent', () => {
	// A document that holds nothing yet still opens: the server stores a new one as `{}`.
	it('passes on a document with no content yet', async () => {
		expect(await decryptDocContent('doc-1', null)).toBeNull();
		expect(await decryptDocContent('doc-1', '')).toBe('');
		expect(await decryptDocContent('doc-1', {})).toEqual({});
	});

	// There is no unencrypted document. Content without encryption did not come from a client,
	// so a server cannot have its own text shown as the document.
	it('refuses content that is not encrypted', async () => {
		for (const planted of [DOC, { type: 'doc', content: [] }, 'some text', [1], { sheets: [] }]) {
			const refused = await decryptDocContent('doc-1', planted).catch((e) => e);
			expect(refused, JSON.stringify(planted)).toBeInstanceOf(DocDecryptError);
			expect((refused as Error).message).toContain('without encryption');
		}
	});

	// The editor must never be handed the ciphertext envelope: it would open an empty document
	// and the next autosave would overwrite the real content with it.
	it('throws when the vault is locked', async () => {
		const enc = await encryptDocContent(DOC);
		useKeys('me@example.com', null);
		await expect(decryptDocContent('doc-1', enc)).rejects.toBeInstanceOf(DocDecryptError);
		await expect(decryptDocContent('doc-1', enc)).rejects.toThrow('Unlock your vault');
	});

	it('throws on tampered ciphertext', async () => {
		const enc = (await encryptDocContent(DOC)) as { _encrypted: string };
		const body = enc._encrypted.slice('[FARAL_DOC_AES]'.length);
		const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
		bytes[20] ^= 0x01;
		const tampered = { _encrypted: '[FARAL_DOC_AES]' + btoa(String.fromCharCode(...bytes)) };
		await expect(decryptDocContent('doc-1', tampered)).rejects.toThrow('could not be decrypted');
	});

	it("throws on another user's document", async () => {
		const enc = await encryptDocContent(DOC);
		useKeys('other@example.com', other);
		h.cache.clear();
		// The other user has no documents key, and cannot unwrap mine.
		await expect(decryptDocContent('doc-1', enc)).rejects.toBeInstanceOf(DocDecryptError);
		h.kms.set('documents:other@example.com', h.kms.get('documents:me@example.com')!);
		await expect(decryptDocContent('doc-1', enc)).rejects.toBeInstanceOf(DocDecryptError);
	});

	it('throws on the retired PGP format instead of passing the envelope through', async () => {
		await expect(
			decryptDocContent('doc-1', { _encrypted: '[FARAL_DOC_ENCRYPTED]pgp-data' })
		).rejects.toThrow('no longer supported');
	});
});

describe('isDocContentEncrypted', () => {
	it('recognises only the AES envelope', () => {
		expect(isDocContentEncrypted({ _encrypted: '[FARAL_DOC_AES]data' })).toBe(true);
		expect(isDocContentEncrypted({ _encrypted: '[FARAL_DOC_ENCRYPTED]data' })).toBe(false);
		expect(isDocContentEncrypted({ _encrypted: 42 })).toBe(false);
		expect(isDocContentEncrypted({ type: 'doc' })).toBe(false);
		expect(isDocContentEncrypted(null)).toBe(false);
		expect(isDocContentEncrypted('[FARAL_DOC_AES]x')).toBe(false);
	});
});

// Docs on their file's key (drive-key-tree, phase 4): content is bound to the document's file id and
// the key version, so it can't be moved to another document or version.
describe('content on the file key', () => {
	const FILE = 'f0f0f0f0-0000-4000-8000-000000000001';
	const OTHER = 'f0f0f0f0-0000-4000-8000-000000000002';
	const file = { id: FILE, key_version: 1 };

	beforeEach(async () => {
		h.nodeKeys.clear();
		for (const k of [`${FILE}:1`, `${FILE}:2`, `${OTHER}:1`]) {
			h.nodeKeys.set(
				k,
				await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
					'encrypt',
					'decrypt'
				])
			);
		}
	});

	it('encrypts under the file key with its own marker and reads it back', async () => {
		const enc = (await encryptDocContent(DOC, file)) as { _encrypted: string };
		expect(enc._encrypted.startsWith('[FARAL_DOC_FEK]')).toBe(true);
		expect(JSON.stringify(enc)).not.toContain('Board minutes');
		expect(docContentMarker(enc)).toBe('file');
		expect(isDocContentEncrypted(enc)).toBe(true);
		expect(await decryptDocContent('doc-1', enc, file)).toEqual(DOC);
		expect(await decryptDocContent('doc-1', enc, async () => file)).toEqual(DOC);
		expect(h.kms.has('documents:me@example.com')).toBe(false);
	});

	it('refuses content moved to another document, or relabelled to another key version', async () => {
		const key = h.nodeKeys.get(`${FILE}:1`)!;
		const enc = await encryptDocContentForFile(DOC, FILE, 1, key);
		// Another document's file, even with the same key bytes behind it.
		h.nodeKeys.set(`${OTHER}:1`, key);
		await expect(
			decryptDocContent('doc-2', enc, { id: OTHER, key_version: 1 })
		).rejects.toBeInstanceOf(DocDecryptError);
		// The version is authenticated: claiming version 2 doesn't decrypt.
		const body = Uint8Array.from(atob(enc._encrypted.slice('[FARAL_DOC_FEK]'.length)), (c) =>
			c.charCodeAt(0)
		);
		new DataView(body.buffer).setUint32(0, 2);
		const relabelled = { _encrypted: '[FARAL_DOC_FEK]' + btoa(String.fromCharCode(...body)) };
		await expect(
			decryptDocContent('doc-1', relabelled, { id: FILE, key_version: 2 })
		).rejects.toBeInstanceOf(DocDecryptError);
	});

	// After a rotation the content still on the old version decrypts with that version's key.
	it('decrypts with the key version the content names', async () => {
		const enc = await encryptDocContentForFile(DOC, FILE, 1, h.nodeKeys.get(`${FILE}:1`)!);
		expect(await decryptDocContent('doc-1', enc, { id: FILE, key_version: 2 })).toEqual(DOC);
	});

	it('needs the document file, and refuses cut-off content', async () => {
		const enc = await encryptDocContentForFile(DOC, FILE, 1, h.nodeKeys.get(`${FILE}:1`)!);
		await expect(decryptDocContent('doc-1', enc, null)).rejects.toBeInstanceOf(DocDecryptError);
		await expect(decryptDocContent('doc-1', enc, async () => undefined)).rejects.toBeInstanceOf(
			DocDecryptError
		);
		await expect(
			decryptDocContent('doc-1', { _encrypted: '[FARAL_DOC_FEK]AAAA' }, file)
		).rejects.toBeInstanceOf(DocDecryptError);
	});

	it('still uses the per-user key for a file without its own', async () => {
		const enc = (await encryptDocContent(DOC, { id: FILE, key_version: null })) as {
			_encrypted: string;
		};
		expect(enc._encrypted.startsWith('[FARAL_DOC_AES]')).toBe(true);
		expect(docContentMarker(enc)).toBe('legacy');
		expect(docContentMarker({ _encrypted: '[OTHER]x' })).toBe('unknown');
		expect(docContentMarker('plain')).toBeNull();
	});

	it('remembers which file an open document is', () => {
		registerDocFile('doc-9', file);
		expect(registeredDocFile('doc-9')).toBe(file);
		expect(registeredDocFile('doc-8')).toBeUndefined();
	});
});

describe('refreshDocFile', () => {
	it('reloads the file of an open document, and knows nothing of an unopened one', async () => {
		registerDocFile('doc-r', { id: 'f-r', key_version: 1 });
		expect(await refreshDocFile('doc-r')).toEqual({ id: 'f-r', key_version: 2 });
		expect(registeredDocFile('doc-r')).toEqual({ id: 'f-r', key_version: 2 });
		expect(await refreshDocFile('never-opened')).toBeUndefined();
	});
});

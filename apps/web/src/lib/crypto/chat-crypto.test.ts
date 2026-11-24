import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Key, PrivateKey } from 'openpgp';

// Per-conversation chat keys, with real OpenPGP wrapping and real AES-GCM. The server side is
// modelled just enough to show what the client hands it: one wrapped copy of the conversation
// key per member, each readable only with that member's private key, and message ciphertext
// that only the conversation key opens.

type Person = { email: string; priv: PrivateKey; pub: Key; armoredPub: string };

const h = vi.hoisted(() => ({
	self: { email: '' },
	vault: {
		ensureContentKey: async () => true,
		contentPrivateKey: null as unknown,
		contentPublicKey: null as unknown
	},
	// KMS: email -> ref -> base64 wrapped key
	kms: new Map<string, Map<string, string>>(),
	// Published content-wrapping public keys: email -> armored key
	published: new Map<string, string>(),
	// What each member published to check that key with: the Master public key and its
	// statement for the Content key. A member without it gets no copy of a conversation key.
	identities: new Map<string, unknown>(),
	// Device-local keyring: ref -> CryptoKey
	keyring: new Map<string, CryptoKey>(),
	distributed: [] as Array<{
		conversation_ref: string;
		keys: Array<{ email: string; encrypted_content_key: string }>;
	}>,
	// When set, KMS hands back this user's copy whoever asks (a misbehaving server).
	kmsServesCopyOf: null as string | null
}));

vi.mock('$lib/vault/vault.svelte.js', () => ({ vault: h.vault }));
vi.mock('$lib/stores/auth.svelte.js', () => ({
	auth: {
		get user() {
			return { email: h.self.email };
		}
	}
}));
vi.mock('$lib/kms/keyring.js', () => ({
	keyring: {
		async loadContentKey(ref: string) {
			return h.keyring.get(ref) ?? null;
		},
		async storeContentKey(ref: string, raw: ArrayBuffer) {
			const key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, [
				'encrypt',
				'decrypt'
			]);
			h.keyring.set(ref, key);
			return key;
		}
	}
}));
vi.mock('$lib/kms/client.js', () => ({
	async fetchContentKey(ref: string) {
		const owner = h.kmsServesCopyOf ?? h.self.email;
		const wrapped = h.kms.get(owner)?.get(ref);
		if (!wrapped) throw new (await import('$lib/api/client.js')).APIError(404, '404 key not found');
		return { encrypted_content_key: wrapped };
	},
	// Every member has published an identity. What happens when the served key is not the
	// certified one is covered in key-trust.test.ts.
	async fetchPublishedKeys(email: string) {
		return h.identities.get(email) ?? null;
	}
}));
vi.mock('$lib/api/client.js', () => ({
	APIError: class APIError extends Error {
		constructor(
			readonly status: number,
			message: string
		) {
			super(message);
		}
	},
	api: {
		get: vi.fn(async (path: string) => {
			const pub = path.match(/^\/kms\/keys\/content-wrapping-public\/(.+)$/);
			if (pub) {
				const armored = h.published.get(decodeURIComponent(pub[1]));
				if (!armored) throw new Error('404 no wrapping key');
				return { public_key_armor: armored };
			}
			const holders = path.match(/^\/chat\/keys\/holders\?ref=(.+)$/);
			if (holders) {
				const ref = decodeURIComponent(holders[1]);
				return {
					holders: [...h.kms.entries()].filter(([, refs]) => refs.has(ref)).map(([email]) => email)
				};
			}
			throw new Error(`unexpected GET ${path}`);
		}),
		post: vi.fn(async (path: string, body: (typeof h.distributed)[number]) => {
			if (path !== '/chat/keys/distribute') throw new Error(`unexpected POST ${path}`);
			h.distributed.push(body);
			// Insert-only, like KMS: a member who already holds the key keeps their copy.
			for (const k of body.keys) {
				if (!h.kms.has(k.email)) h.kms.set(k.email, new Map());
				const held = h.kms.get(k.email)!;
				if (!held.has(body.conversation_ref))
					held.set(body.conversation_ref, k.encrypted_content_key);
			}
			return { status: 'distributed' };
		})
	}
}));

import { api } from '$lib/api/client.js';
import {
	isNoConversationKey,
	decryptChatMessage,
	encryptChatMessage,
	ensureKeyDistributed,
	generateConversationKey,
	getConversationKeyRaw
} from './chat-crypto.js';
import { publishedKeys, testAccount } from '$lib/testing/account.js';

let alice: Person, bob: Person, carol: Person;

async function person(email: string): Promise<Person> {
	const account = await testAccount(email);
	h.identities.set(email, await publishedKeys(account));
	return {
		email,
		priv: account.content.priv,
		pub: account.content.pub,
		armoredPub: account.content.pubArmor
	};
}

/** Sign in as someone, on a fresh device: nothing cached locally. */
function signInAs(p: Person | null) {
	h.self.email = p?.email ?? '';
	h.vault.contentPrivateKey = p?.priv ?? null;
	h.vault.contentPublicKey = p?.pub ?? null;
	h.keyring.clear();
}

/** What a wrapped copy holds: the conversation, who made it, and the key. */
async function unwrapContent(wrappedB64: string, priv: PrivateKey) {
	const { readMessage, decrypt } = await import('openpgp');
	const message = await readMessage({
		binaryMessage: Uint8Array.from(atob(wrappedB64), (c) => c.charCodeAt(0))
	});
	const { data } = await decrypt({ message, decryptionKeys: priv, format: 'binary' });
	return JSON.parse(new TextDecoder().decode(data as Uint8Array)) as {
		conversation: string;
		by: string;
		key: string;
	};
}

async function unwrap(wrappedB64: string, priv: PrivateKey): Promise<Uint8Array> {
	const { key } = await unwrapContent(wrappedB64, priv);
	return Uint8Array.from(atob(key), (c) => c.charCodeAt(0));
}

/** A copy the server makes itself: encrypted to a member's public Content key, as it can. */
async function forged(to: Person, content: unknown, signer?: PrivateKey): Promise<string> {
	const { createMessage, encrypt } = await import('openpgp');
	const body =
		content instanceof Uint8Array ? content : new TextEncoder().encode(JSON.stringify(content));
	const message = await createMessage({ binary: body });
	const sealed = (await encrypt({
		message,
		encryptionKeys: to.pub,
		...(signer ? { signingKeys: signer } : {}),
		format: 'binary'
	})) as Uint8Array;
	return btoa(String.fromCharCode(...sealed));
}

function plant(member: Person, ref: string, wrapped: string) {
	if (!h.kms.has(member.email)) h.kms.set(member.email, new Map());
	h.kms.get(member.email)!.set(ref, wrapped);
}

beforeAll(async () => {
	[alice, bob, carol] = await Promise.all([
		person('alice@faral.io'),
		person('bob@faral.io'),
		person('carol@faral.io')
	]);
});

beforeEach(() => {
	h.kms.clear();
	h.published.clear();
	h.distributed.length = 0;
	h.kmsServesCopyOf = null;
	for (const p of [alice, bob, carol]) h.published.set(p.email, p.armoredPub);
	vi.mocked(api.get).mockClear();
	vi.mocked(api.post).mockClear();
	signInAs(alice);
});

describe('generateConversationKey', () => {
	it('wraps one fresh key for each member, readable only by that member', async () => {
		await generateConversationKey('conv-1', [alice.email, bob.email]);

		expect(h.distributed).toHaveLength(1);
		const { conversation_ref, keys } = h.distributed[0];
		expect(conversation_ref).toBe('chat-conv_conv-1');
		expect(keys.map((k) => k.email)).toEqual([alice.email, bob.email]);

		const forAlice = await unwrap(keys[0].encrypted_content_key, alice.priv);
		const forBob = await unwrap(keys[1].encrypted_content_key, bob.priv);
		expect(forAlice).toHaveLength(32);
		expect(forBob).toEqual(forAlice);
		// Each copy names the conversation and the member who made it.
		expect(await unwrapContent(keys[1].encrypted_content_key, bob.priv)).toMatchObject({
			conversation: 'conv-1',
			by: alice.email
		});
		await expect(unwrap(keys[1].encrypted_content_key, carol.priv)).rejects.toThrow();
	});

	it('gives every conversation its own key', async () => {
		await generateConversationKey('conv-1', [alice.email]);
		await generateConversationKey('conv-2', [alice.email]);
		const k1 = await unwrap(h.distributed[0].keys[0].encrypted_content_key, alice.priv);
		const k2 = await unwrap(h.distributed[1].keys[0].encrypted_content_key, alice.priv);
		expect(k1).not.toEqual(k2);
	});

	it('skips a member with no wrapping key and still serves the rest', async () => {
		h.published.delete(carol.email);
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		await generateConversationKey('conv-1', [alice.email, bob.email, carol.email]);
		error.mockRestore();
		expect(h.distributed[0].keys.map((k) => k.email)).toEqual([alice.email, bob.email]);
	});

	// A served key cannot be checked for a member who published no identity: the server could
	// have made it. That member gets no copy.
	it('skips a member who published no identity and still serves the rest', async () => {
		const identity = h.identities.get(carol.email);
		h.identities.delete(carol.email);
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			await generateConversationKey('conv-1', [alice.email, bob.email, carol.email]);
		} finally {
			error.mockRestore();
			h.identities.set(carol.email, identity);
		}
		expect(h.distributed[0].keys.map((k) => k.email)).toEqual([alice.email, bob.email]);
	});

	// Two members sending the first message at once both generate a key. The server keeps the
	// copies already held, so the one who lost must use the stored key, not the one it made, or
	// its message would be unreadable to the others.
	it('returns the stored key, not its own, when another member generated one first', async () => {
		signInAs(bob);
		await generateConversationKey('conv-1', [alice.email, bob.email]);
		const fromBob = await encryptChatMessage('conv-1', 'first');

		signInAs(alice);
		const key = await generateConversationKey('conv-1', [alice.email, bob.email]);
		const mine = await unwrap(h.distributed[1].keys[0].encrypted_content_key, alice.priv);
		const stored = await unwrap(h.kms.get(alice.email)!.get('chat-conv_conv-1')!, alice.priv);
		expect(stored).not.toEqual(mine);
		expect(h.keyring.get('chat-conv_conv-1')).toBe(key);

		// Alice reads Bob's message, and Bob reads Alice's, because both are on Bob's key.
		expect(await decryptChatMessage('conv-1', fromBob)).toBe('first');
		const fromAlice = await encryptChatMessage('conv-1', 'second');
		signInAs(bob);
		expect(await decryptChatMessage('conv-1', fromAlice)).toBe('second');
	});

	it('refuses without the caller’s own content key', async () => {
		signInAs(null);
		await expect(generateConversationKey('conv-1', [alice.email])).rejects.toThrow(
			'Content key not available'
		);
		expect(h.distributed).toHaveLength(0);
	});
});

describe('message encryption', () => {
	it('round-trips between members, each on their own device', async () => {
		await generateConversationKey('conv-1', [alice.email, bob.email]);
		const ciphertext = await encryptChatMessage('conv-1', 'meet at 3 — ünïcødé ✓');
		expect(ciphertext).not.toContain('meet');

		signInAs(bob);
		expect(await decryptChatMessage('conv-1', ciphertext)).toBe('meet at 3 — ünïcødé ✓');

		// And back the other way, with bob's key coming from KMS rather than the generator.
		const reply = await encryptChatMessage('conv-1', 'ok');
		signInAs(alice);
		expect(await decryptChatMessage('conv-1', reply)).toBe('ok');
	});

	it('round-trips a long message', async () => {
		// The encoding passed every byte as a function argument; in Node that failed between
		// 100,000 and 200,000 bytes.
		await generateConversationKey('conv-1', [alice.email]);
		const long = 'x'.repeat(300_000);
		const ciphertext = await encryptChatMessage('conv-1', long);
		expect(await decryptChatMessage('conv-1', ciphertext)).toBe(long);
	});

	it('uses a fresh IV per message', async () => {
		await generateConversationKey('conv-1', [alice.email]);
		const a = await encryptChatMessage('conv-1', 'same');
		const b = await encryptChatMessage('conv-1', 'same');
		expect(a).not.toBe(b);
		const raw = Uint8Array.from(atob(a), (c) => c.charCodeAt(0));
		expect(raw.byteLength).toBe(12 + 4 + 16); // iv + "same" + GCM tag
	});

	it('cannot be read by someone outside the conversation', async () => {
		await generateConversationKey('conv-1', [alice.email, bob.email]);
		const ciphertext = await encryptChatMessage('conv-1', 'secret');

		signInAs(carol);
		// "No copy of the key" has a name of its own; only it lets a first message start a key.
		const refused = await decryptChatMessage('conv-1', ciphertext).catch((e) => e);
		expect(isNoConversationKey(refused)).toBe(true);

		// Even a server that hands carol bob's wrapped copy gives her nothing she can open.
		h.kmsServesCopyOf = bob.email;
		await expect(decryptChatMessage('conv-1', ciphertext)).rejects.toThrow();
	});

	it('does not call a refused key or a failed request "no key"', async () => {
		await generateConversationKey('conv-1', [alice.email, bob.email]);
		signInAs(carol);
		// Carol is served bob's copy: it does not open. That is a failure, not a missing key.
		h.kmsServesCopyOf = bob.email;
		const refused = await encryptChatMessage('conv-1', 'x').catch((e) => e);
		expect(refused).toBeInstanceOf(Error);
		expect(isNoConversationKey(refused)).toBe(false);
	});

	it('does not open with another conversation’s key, or after tampering', async () => {
		await generateConversationKey('conv-1', [alice.email]);
		await generateConversationKey('conv-2', [alice.email]);
		const ciphertext = await encryptChatMessage('conv-1', 'for conv-1');

		await expect(decryptChatMessage('conv-2', ciphertext)).rejects.toThrow();

		const bytes = Uint8Array.from(atob(ciphertext), (c) => c.charCodeAt(0));
		bytes[bytes.length - 1] ^= 0x01;
		const tampered = btoa(String.fromCharCode(...bytes));
		await expect(decryptChatMessage('conv-1', tampered)).rejects.toThrow();
	});

	it('refuses to encrypt when the key cannot be fetched and the vault is locked', async () => {
		signInAs(null);
		await expect(encryptChatMessage('conv-x', 'hello')).rejects.toThrow(
			'Content key not available'
		);
	});
});

describe('a copy the server could make', () => {
	// The server holds every member's public Content key, so it can encrypt a key it knows to
	// any of them. Only a member's signature tells such a copy from a real one.
	const raw = new Uint8Array(32).fill(7);
	const content = (conversation: string, by: string) => ({
		v: 1,
		type: 'faral-chat-key',
		conversation,
		by,
		key: btoa(String.fromCharCode(...raw))
	});

	it('refuses an unsigned copy, also the bare key of before', async () => {
		signInAs(bob);
		plant(bob, 'chat-conv_conv-1', await forged(bob, content('conv-1', alice.email)));
		await expect(encryptChatMessage('conv-1', 'hello')).rejects.toThrow('not signed by a member');
		plant(bob, 'chat-conv_conv-2', await forged(bob, raw));
		await expect(getConversationKeyRaw('conv-2')).rejects.toThrow('not signed by a member');
		expect(h.keyring.size).toBe(0);
	});

	it('refuses a copy signed by someone other than the member it names', async () => {
		signInAs(bob);
		plant(bob, 'chat-conv_conv-1', await forged(bob, content('conv-1', alice.email), carol.priv));
		await expect(encryptChatMessage('conv-1', 'hello')).rejects.toThrow('not signed by a member');
	});

	it('refuses a copy that names someone with no published identity', async () => {
		const identity = h.identities.get(carol.email);
		h.identities.delete(carol.email);
		signInAs(bob);
		plant(bob, 'chat-conv_conv-1', await forged(bob, content('conv-1', carol.email), carol.priv));
		try {
			await expect(encryptChatMessage('conv-1', 'hello')).rejects.toThrow();
		} finally {
			h.identities.set(carol.email, identity);
		}
		expect(h.keyring.size).toBe(0);
	});

	it('refuses a real copy moved from another conversation', async () => {
		await generateConversationKey('conv-1', [alice.email, bob.email]);
		const fromConv1 = h.kms.get(bob.email)!.get('chat-conv_conv-1')!;
		signInAs(bob);
		plant(bob, 'chat-conv_conv-2', fromConv1);
		await expect(encryptChatMessage('conv-2', 'hello')).rejects.toThrow('another conversation');
	});

	it('accepts a copy a later member made, signed with their own key', async () => {
		await generateConversationKey('chan-1', [alice.email, bob.email]);
		signInAs(bob);
		await ensureKeyDistributed('chan-1', [alice.email, bob.email, carol.email]);
		expect(
			await unwrapContent(h.kms.get(carol.email)!.get('chat-conv_chan-1')!, carol.priv)
		).toMatchObject({ by: bob.email });
		const fromBob = await encryptChatMessage('chan-1', 'welcome');
		signInAs(carol);
		expect(await decryptChatMessage('chan-1', fromBob)).toBe('welcome');
	});
});

describe('getConversationKeyRaw', () => {
	it('returns the distributed key bytes for a member', async () => {
		await generateConversationKey('conv-1', [alice.email, bob.email]);
		const expected = await unwrap(h.distributed[0].keys[1].encrypted_content_key, bob.priv);
		signInAs(bob);
		expect(await getConversationKeyRaw('conv-1')).toEqual(expected);
	});

	it('refuses without a content key, and for a non-member', async () => {
		await generateConversationKey('conv-1', [alice.email]);
		signInAs(null);
		await expect(getConversationKeyRaw('conv-1')).rejects.toThrow('Content key not available');
		signInAs(carol);
		await expect(getConversationKeyRaw('conv-1')).rejects.toThrow('404');
	});
});

describe('ensureKeyDistributed', () => {
	it('wraps the existing key for members who joined later, so they can read the history', async () => {
		await generateConversationKey('chan-1', [alice.email]);
		const history = await encryptChatMessage('chan-1', 'before carol joined');
		vi.mocked(api.post).mockClear();

		await ensureKeyDistributed('chan-1', [alice.email, 'Carol@Faral.io']);

		expect(api.post).toHaveBeenCalledTimes(1);
		const last = h.distributed.at(-1)!;
		expect(last.keys.map((k) => k.email)).toEqual([carol.email]);

		signInAs(carol);
		expect(await decryptChatMessage('chan-1', history)).toBe('before carol joined');
	});

	it('does nothing when every member already holds the key', async () => {
		await generateConversationKey('chan-1', [alice.email, bob.email]);
		vi.mocked(api.post).mockClear();
		await ensureKeyDistributed('chan-1', ['ALICE@faral.io', bob.email]);
		expect(api.post).not.toHaveBeenCalled();
	});

	it('does not even ask the server about an empty member list', async () => {
		await ensureKeyDistributed('chan-1', ['', '']);
		expect(api.get).not.toHaveBeenCalled();
	});

	it('skips members with no wrapping key yet, and sends nothing if that is all of them', async () => {
		await generateConversationKey('chan-1', [alice.email]);
		h.published.delete(carol.email);
		vi.mocked(api.post).mockClear();
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await ensureKeyDistributed('chan-1', [alice.email, carol.email]);
		warn.mockRestore();
		expect(api.post).not.toHaveBeenCalled();
	});

	it('cannot be done by someone who does not hold the key', async () => {
		await generateConversationKey('chan-1', [alice.email]);
		signInAs(bob);
		await expect(ensureKeyDistributed('chan-1', [alice.email, bob.email])).rejects.toThrow('404');
		expect(h.kms.get(bob.email)?.has('chat-conv_chan-1')).toBeFalsy();
	});
});

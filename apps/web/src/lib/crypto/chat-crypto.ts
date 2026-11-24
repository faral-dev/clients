/**
 * Chat E2EE — per-conversation AES-256-GCM encryption.
 *
 * Each conversation (DM or channel) has a shared AES key.
 * Key stored in KMS for each participant (wrapped with their content PGP key).
 * All participants encrypt/decrypt with the same key.
 *
 * Key generation: client-side. Creator generates key, encrypts for self + peers,
 * distributes via /api/chat/keys/distribute.
 *
 * Each wrapped copy is an OpenPGP message signed by the member who made it, with their Content
 * key. Its content names the conversation, the member and the key (`sealConversationKey`). A
 * reader accepts a copy only when the signature is from the Content key that member published
 * and certified, and the copy is for this conversation (`openConversationKey`). The server holds
 * the public Content keys, so without the signature it could store a key of its own for a
 * member who holds none yet, or move a copy from another conversation, and read what that
 * member writes. Not covered: the server decides who is a member (backlog, "The server decides
 * who gets the conversation key").
 */

import * as kmsClient from '$lib/kms/client.js';
import { keyring } from '$lib/kms/keyring.js';
import { vault } from '$lib/vault/vault.svelte.js';
import { APIError, api } from '$lib/api/client.js';
import { peerContentKey } from '$lib/kms/key-trust.js';
import { fromBase64 as base64ToUint8, toBase64 as uint8ToBase64 } from '@faral/keys/utils';

function convKeyRef(conversationId: string): string {
	return `chat-conv_${conversationId}`;
}

const CHAT_KEY_TYPE = 'faral-chat-key';

interface ChatKeyContent {
	v: 1;
	type: typeof CHAT_KEY_TYPE;
	conversation: string;
	by: string;
	key: string;
}

async function ownEmail(): Promise<string> {
	const { auth } = await import('$lib/stores/auth.svelte.js');
	return (auth.user?.email ?? '').trim().toLowerCase();
}

/**
 * Wrap a conversation key for one member: encrypted to their Content key, signed with ours, and
 * naming this conversation and us.
 */
async function sealConversationKey(
	conversationId: string,
	rawKey: Uint8Array,
	recipient: import('openpgp').Key
): Promise<string> {
	if (!vault.contentPrivateKey) throw new Error('Content key not available');
	const content: ChatKeyContent = {
		v: 1,
		type: CHAT_KEY_TYPE,
		conversation: conversationId,
		by: await ownEmail(),
		key: uint8ToBase64(rawKey)
	};
	const { createMessage, encrypt } = await import('openpgp');
	const message = await createMessage({
		binary: new TextEncoder().encode(JSON.stringify(content))
	});
	const sealed = (await encrypt({
		message,
		encryptionKeys: recipient,
		signingKeys: vault.contentPrivateKey,
		format: 'binary'
	})) as Uint8Array;
	return uint8ToBase64(sealed);
}

/**
 * Open our copy of a conversation key, and accept it only when the member it names signed it
 * with their certified Content key and it is for this conversation. Throws otherwise, also for
 * a copy in the unsigned form of before 2026-11-20.
 */
async function openConversationKey(
	conversationId: string,
	wrappedB64: string
): Promise<Uint8Array> {
	if (!vault.contentPrivateKey || !vault.contentPublicKey)
		throw new Error('Content key not available');
	const { readMessage, decrypt } = await import('openpgp');
	const bytes = base64ToUint8(wrappedB64);

	const opened = await decrypt({
		message: await readMessage({ binaryMessage: bytes }),
		decryptionKeys: vault.contentPrivateKey,
		format: 'binary'
	});
	let content: Partial<ChatKeyContent>;
	try {
		content = JSON.parse(new TextDecoder().decode(opened.data as Uint8Array));
	} catch {
		throw new Error('This conversation key is not signed by a member');
	}
	if (
		content?.v !== 1 ||
		content.type !== CHAT_KEY_TYPE ||
		typeof content.by !== 'string' ||
		typeof content.key !== 'string'
	) {
		throw new Error('This conversation key is not signed by a member');
	}
	if (content.conversation !== conversationId)
		throw new Error('This conversation key belongs to another conversation');
	const rawKey = base64ToUint8(content.key);
	if (rawKey.length !== 32) throw new Error('This conversation key has the wrong length');

	// The signer's key: ours, or the Content key the named member published and certified.
	const by = content.by.trim().toLowerCase();
	const signerKey = by === (await ownEmail()) ? vault.contentPublicKey : await peerContentKey(by);
	const { isPostQuantumSigningKey } = await import('@faral/keys/certify');
	if (!isPostQuantumSigningKey(signerKey))
		throw new Error('This conversation key is not signed by a member');
	try {
		await decrypt({
			message: await readMessage({ binaryMessage: bytes }),
			decryptionKeys: vault.contentPrivateKey,
			verificationKeys: signerKey,
			expectSigned: true,
			format: 'binary'
		});
	} catch {
		rawKey.fill(0);
		throw new Error('This conversation key is not signed by a member');
	}
	return rawKey;
}

/** This account holds no copy of the conversation's key: the conversation has none yet. */
export class NoConversationKeyError extends Error {
	constructor(conversationId: string) {
		super(`No key for conversation ${conversationId}`);
		this.name = 'NoConversationKeyError';
	}
}

/** Whether an error is NoConversationKeyError. By name, so it also holds across module copies. */
export function isNoConversationKey(err: unknown): boolean {
	return err instanceof Error && err.name === 'NoConversationKeyError';
}

/** Get the AES key for a conversation from cache or KMS. */
async function getConversationKey(conversationId: string): Promise<CryptoKey> {
	const ref = convKeyRef(conversationId);

	// Try keyring cache
	const aesKey = await keyring.loadContentKey(ref);
	if (aesKey) return aesKey;

	// Fetch from KMS
	await vault.ensureContentKey();
	if (!vault.contentPrivateKey) throw new Error('Content key not available');

	let resp;
	try {
		resp = await kmsClient.fetchContentKey(ref);
	} catch (err) {
		// The one case that means "this account has no copy of the key". Every other failure
		// (the network, a refused signature below) is a failure and stays one.
		if (err instanceof APIError && err.status === 404)
			throw new NoConversationKeyError(conversationId);
		throw err;
	}
	const rawKey = await openConversationKey(conversationId, resp.encrypted_content_key);
	try {
		return await keyring.storeContentKey(
			ref,
			rawKey.buffer.slice(0, rawKey.byteLength) as ArrayBuffer
		);
	} finally {
		rawKey.fill(0);
	}
}

/**
 * Generate a conversation key and distribute to all members, then return the key KMS holds for
 * the caller, which is the one generated here unless another member's got there first.
 *
 * @param conversationId - DM or channel ID
 * @param memberEmails - All participant emails (including self)
 */
export async function generateConversationKey(
	conversationId: string,
	memberEmails: string[]
): Promise<CryptoKey> {
	await vault.ensureContentKey();
	if (!vault.contentPublicKey) throw new Error('Content key not available');

	const ref = convKeyRef(conversationId);
	const rawKey = crypto.getRandomValues(new Uint8Array(32));

	// One signed copy for each member, ours first.
	const keys: Array<{ email: string; encrypted_content_key: string }> = [];
	const selfEmail = await ownEmail();
	keys.push({
		email: selfEmail,
		encrypted_content_key: await sealConversationKey(conversationId, rawKey, vault.contentPublicKey)
	});

	for (const email of memberEmails) {
		if (email.trim().toLowerCase() === selfEmail) continue;
		try {
			// The peer's Content public key, checked against the identity they published.
			const peerKey = await peerContentKey(email);
			keys.push({
				email,
				encrypted_content_key: await sealConversationKey(conversationId, rawKey, peerKey)
			});
		} catch (e) {
			console.error(`[chat-crypto] Failed to encrypt key for ${email}:`, e);
		}
	}

	// Distribute all encrypted copies via backend. KMS keeps any copy a member already holds, so
	// if another member generated the key first, ours is dropped for them and for us.
	await api.post('/chat/keys/distribute', { conversation_ref: ref, keys });

	// Use the key KMS stored for us, never the one generated here: if it lost the race, encrypting
	// with it would leave the message unreadable to everyone holding the winner.
	return await getConversationKey(conversationId);
}

/**
 * Give members who do not yet hold the conversation key a copy of it.
 *
 * A channel key is generated once, for whoever is in the channel at the time. Everyone who
 * joins afterwards holds nothing and reads ciphertext, and the server cannot help — it never
 * sees the key. So an existing member tops it up: the same key, wrapped for the people
 * missing it. Re-wrapping the existing key rather than issuing a new one is what lets them
 * read the history they were invited to.
 *
 * Does nothing when everyone already holds it, which is the usual case, so this is cheap to
 * call on opening a conversation.
 */
export async function ensureKeyDistributed(
	conversationId: string,
	memberEmails: string[]
): Promise<void> {
	const ref = convKeyRef(conversationId);
	const wanted = memberEmails.map((e) => e.toLowerCase()).filter(Boolean);
	if (wanted.length === 0) return;

	const { holders } = await api.get<{ holders: string[] }>(
		`/chat/keys/holders?ref=${encodeURIComponent(ref)}`
	);
	const have = new Set((holders ?? []).map((e) => e.toLowerCase()));
	const missing = wanted.filter((email) => !have.has(email));
	if (missing.length === 0) return;

	// Only a member holding the key can do this, which is the point: it is the proof of
	// membership the server cannot supply.
	const rawKey = await getConversationKeyRaw(conversationId);
	const keys: Array<{ email: string; encrypted_content_key: string }> = [];

	for (const email of missing) {
		try {
			const peerKey = await peerContentKey(email);
			keys.push({
				email,
				encrypted_content_key: await sealConversationKey(conversationId, rawKey, peerKey)
			});
		} catch (e) {
			// Someone who has never signed in has no wrapping key yet. Skip them; the next
			// member to open the conversation will try again.
			console.warn(`[chat-crypto] No key distributed to ${email}:`, e);
		}
	}

	if (keys.length > 0) {
		await api.post('/chat/keys/distribute', { conversation_ref: ref, keys });
	}
}

/** Get the raw AES key bytes for a conversation (for HKDF derivation in LiveKit E2EE). */
export async function getConversationKeyRaw(conversationId: string): Promise<Uint8Array> {
	const ref = convKeyRef(conversationId);

	await vault.ensureContentKey();
	if (!vault.contentPrivateKey) throw new Error('Content key not available');

	// Always fetch from KMS and decrypt to get raw bytes
	// (keyring stores non-extractable CryptoKeys, can't exportKey)
	const resp = await kmsClient.fetchContentKey(ref);
	return openConversationKey(conversationId, resp.encrypted_content_key);
}

/** Encrypt a chat message. */
export async function encryptChatMessage(
	conversationId: string,
	plaintext: string
): Promise<string> {
	const key = await getConversationKey(conversationId);
	const data = new TextEncoder().encode(plaintext);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data);

	const combined = new Uint8Array(iv.length + encrypted.byteLength);
	combined.set(iv, 0);
	combined.set(new Uint8Array(encrypted), iv.length);
	return uint8ToBase64(combined);
}

/** Decrypt a chat message. */
export async function decryptChatMessage(
	conversationId: string,
	encryptedContent: string
): Promise<string> {
	const key = await getConversationKey(conversationId);
	const combined = base64ToUint8(encryptedContent);
	const iv = combined.slice(0, 12);
	const ciphertext = combined.slice(12);
	const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
	return new TextDecoder().decode(decrypted);
}

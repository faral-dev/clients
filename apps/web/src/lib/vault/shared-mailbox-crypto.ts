/**
 * Shared-mailbox decryption (shared-resources Phase 4).
 *
 * Mail arriving at a shared mailbox is encrypted by Stalwart at delivery to the **resource's**
 * public key — the same encrypt-on-arrival mechanism a personal inbox uses, just keyed to the
 * shared resource instead of the member. Stalwart holds no private key, so every reader gets
 * ciphertext and only a resource-key holder can open it.
 *
 * A mailbox accumulates mail across key versions: every time a member leaves, the key rotates
 * and Stalwart is re-keyed, so messages from before the rotation stay under the old version.
 * All versions the member is entitled to are therefore handed to OpenPGP at once and it picks
 * the one matching the message — a member who joined after a rotation simply has no key for
 * the older mail, which is the intended outcome.
 */

import type { PrivateKey } from 'openpgp';
import { fetchResourceKeys } from '$lib/kms/resource-crypto.js';

/** Parsed resource keys, kept per resource for the lifetime of the page. */
const keyCache = new Map<string, PrivateKey[]>();
const pendingKeys = new Map<string, Promise<PrivateKey[]>>();
let cacheGeneration = 0;

/** Drop cached keys for a resource (after a rotation, or on lock). */
export function clearSharedMailboxKeys(resourceId?: string): void {
	cacheGeneration++;
	if (resourceId) {
		keyCache.delete(resourceId);
		pendingKeys.delete(resourceId);
	} else {
		keyCache.clear();
		pendingKeys.clear();
	}
}

/**
 * Every resource private key the caller holds for a shared mailbox, newest version first.
 * Throws when the caller holds none — that is "you are not a member", not "empty mailbox".
 */
export async function sharedMailboxKeys(
	resourceId: string,
	refresh = false
): Promise<PrivateKey[]> {
	const pending = pendingKeys.get(resourceId);
	if (pending) return pending;
	const cached = keyCache.get(resourceId);
	if (cached && !refresh) return cached;

	const request = (async () => {
		const versions = await fetchResourceKeys(resourceId, 'mailbox');
		if (versions.length === 0) throw new Error('You do not have a key for this shared mailbox');
		const { readPrivateKey } = await import('openpgp');
		return Promise.all(versions.map((v) => readPrivateKey({ armoredKey: v.privateKeyArmor })));
	})();
	pendingKeys.set(resourceId, request);
	try {
		const keys = await request;
		// Lock/clear invalidates requests already in flight as well as cached keys.
		if (pendingKeys.get(resourceId) !== request)
			throw new Error('Mailbox keys were cleared while loading');
		keyCache.set(resourceId, keys);
		return keys;
	} finally {
		if (pendingKeys.get(resourceId) === request) pendingKeys.delete(resourceId);
	}
}

/**
 * The caller's resource keys for a shared mailbox with their version numbers, newest first.
 * For data that names the version it was encrypted to, such as the shared search snapshot.
 * Throws when the caller holds none, like sharedMailboxKeys.
 */
export async function sharedMailboxKeyring(
	resourceId: string
): Promise<{ version: number; key: PrivateKey }[]> {
	const versions = await fetchResourceKeys(resourceId, 'mailbox');
	if (versions.length === 0) throw new Error('You do not have a key for this shared mailbox');
	const { readPrivateKey } = await import('openpgp');
	return Promise.all(
		versions.map(async (v) => ({
			version: v.version,
			key: await readPrivateKey({ armoredKey: v.privateKeyArmor })
		}))
	);
}

/** Retry recipient-key mismatches once: history grants and rotations can outlive the cache. */
export async function withSharedMailboxKeys<T>(
	resourceId: string,
	operation: (keys: PrivateKey[]) => Promise<T>
): Promise<T> {
	const generation = cacheGeneration;
	const keys = await sharedMailboxKeys(resourceId);
	try {
		return await operation(keys);
	} catch (error) {
		if (!(error instanceof Error) || !error.message.includes('No decryption key packets found'))
			throw error;
		// A lock must never trigger a new fetch using an old decryption operation.
		const latest = keyCache.get(resourceId);
		if (!latest || generation !== cacheGeneration) throw error;
		// Concurrent messages share the refresh; a completed refresh can be reused too.
		const refreshed = latest !== keys ? latest : await sharedMailboxKeys(resourceId, true);
		return operation(refreshed);
	}
}

export interface SharedMailboxDecryption {
	text: string;
	/** The resource key version that opened the message, when OpenPGP reports it. */
	keyVersion?: number;
}

/**
 * Decrypt an armored PGP body from a shared mailbox.
 *
 * A message encrypted under a version the caller does not hold throws — the caller shows
 * "you joined after this arrived" rather than silently rendering ciphertext.
 */
export async function decryptSharedMailboxBody(
	resourceId: string,
	armoredMessage: string
): Promise<SharedMailboxDecryption> {
	const { readMessage, decrypt } = await import('openpgp');
	return withSharedMailboxKeys(resourceId, async (keys) => {
		const message = await readMessage({ armoredMessage });
		const result = await decrypt({ message, decryptionKeys: keys });
		return { text: result.data as string };
	});
}

/** Same, for the binary OpenPGP packets a PGP/MIME part carries. */
export async function decryptSharedMailboxBinary(
	resourceId: string,
	binaryMessage: Uint8Array
): Promise<SharedMailboxDecryption> {
	const { readMessage, decrypt } = await import('openpgp');
	return withSharedMailboxKeys(resourceId, async (keys) => {
		const message = await readMessage({ binaryMessage });
		const result = await decrypt({ message, decryptionKeys: keys });
		return { text: result.data as string };
	});
}

/** True when a body looks like something only a resource key can open. */
export function isEncryptedBody(body: string | undefined | null): boolean {
	return !!body && body.includes('BEGIN PGP MESSAGE');
}

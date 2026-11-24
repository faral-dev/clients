/**
 * The mail app's trust store: this browser's pins, merged with the copy the account keeps
 * encrypted under its root secret (@faral/keys/trust-store). A new browser, and the admin
 * portal on its own origin, then start from what the account already trusts instead of
 * trusting on first use again.
 */

import { accountOwnerOf } from '@faral/keys/account';
import {
	createTrustStore,
	TrustStoreConflict,
	trustStoreOwnerOf,
	type TrustStore
} from '@faral/keys/trust-store';
import { unwrapWithRoot, wrapWithRoot, WRAP_PURPOSE } from '@faral/keys/wrap';
import { APIError } from '$lib/api/client.js';
import { vault } from '$lib/vault/vault.svelte.js';
import * as kmsClient from './client.js';

function toBase64(bytes: Uint8Array): string {
	let binary = '';
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
	const binary = atob(b64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

function context() {
	return { purpose: WRAP_PURPOSE.trustStore, owner: accountOwnerOf(vault.privateKey!) };
}

function make(): TrustStore {
	return createTrustStore({
		local: () => localStorage,
		async load() {
			const stored = await kmsClient.fetchTrustStore();
			return stored ? { body: fromBase64(stored.body), version: stored.version } : null;
		},
		async save(body, version) {
			try {
				return await kmsClient.putTrustStore(toBase64(body), version);
			} catch (err) {
				if (err instanceof APIError && err.status === 409) throw new TrustStoreConflict();
				throw err;
			}
		},
		seal: async (plaintext) =>
			vault.rootSecret && vault.privateKey
				? wrapWithRoot(vault.rootSecret, plaintext, context())
				: null,
		open: async (blob) => unwrapWithRoot(vault.rootSecret!, blob, context()),
		// Who is signed in. What an earlier account left in this browser is not this account's.
		owner: () => trustStoreOwnerOf(vault.privateKey)
	});
}

let store = make();
// The Master key the store was merged for. Another account, or a lock, starts over.
let hydratedFor: unknown = null;
let hydrating: Promise<void> | null = null;

/** The storage key trust reads and writes through. */
export function trustStorage(): Pick<Storage, 'getItem' | 'setItem'> {
	return store.storage();
}

/**
 * Merge this browser's pins with the account's, once per unlocked account. Resolves at once
 * while the vault is locked: the browser's own pins are then used alone. Never throws.
 */
export function trustStoreReady(): Promise<void> {
	const key = vault.privateKey;
	if (!key) return Promise.resolve();
	if (hydratedFor !== key) {
		hydratedFor = key;
		store = make();
		hydrating = store.hydrate();
	}
	return hydrating ?? Promise.resolve();
}

/** Resolves when every pending write to the account has finished (for tests and sign-out). */
export function trustStoreSettled(): Promise<void> {
	return store.settled();
}

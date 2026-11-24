/**
 * The admin portal's trust store: this browser's pins, merged with the copy the account
 * keeps encrypted under its root secret (@faral/keys/trust-store). The portal runs on its own
 * origin, so without this it would trust every member on first use again, whatever the mail
 * app had already pinned.
 */

import {
	createTrustStore,
	TrustStoreConflict,
	trustStoreOwnerOf,
	type TrustStore
} from '@faral/keys/trust-store';
import { api } from '$lib/api.js';
import { vault } from './vault.svelte.js';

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

const statusOf = (err: unknown) => (err as { status?: number })?.status;

function make(): TrustStore {
	return createTrustStore({
		local: () => localStorage,
		async load() {
			try {
				const stored = await api.get<{ body: string; version: number }>('/kms/keys/trust-store');
				return { body: fromBase64(stored.body), version: stored.version };
			} catch (err) {
				if (statusOf(err) === 404) return null; // none yet; any other failure is passed on
				throw err;
			}
		},
		async save(body, version) {
			try {
				return (
					await api.put<{ version: number }>('/kms/keys/trust-store', {
						body: toBase64(body),
						version
					})
				).version;
			} catch (err) {
				if (statusOf(err) === 409) throw new TrustStoreConflict();
				throw err;
			}
		},
		seal: (plaintext) => vault.sealTrustStore(plaintext),
		open: (blob) => vault.openTrustStore(blob),
		// Who is signed in. What an earlier account left in this browser is not this account's.
		owner: () => trustStoreOwnerOf(vault.privateKey)
	});
}

let store = make();
let hydratedFor: unknown = null;
let hydrating: Promise<void> | null = null;

/** The storage key trust reads and writes through. */
export function trustStorage(): Pick<Storage, 'getItem' | 'setItem'> {
	return store.storage();
}

/**
 * Merge this browser's pins with the account's, once per unlocked account. Resolves at once
 * while the vault is locked. Never throws.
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

/** Resolves when every pending write to the account has finished. */
export function trustStoreSettled(): Promise<void> {
	return store.settled();
}

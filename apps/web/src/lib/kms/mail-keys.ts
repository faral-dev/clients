/**
 * The account's Mail keys: the key for a new address, and making sure senders and the mail
 * server have the main address's current key.
 *
 * A Mail key is what mail is encrypted to: by other Faral users, by Faral's mail server for
 * storage, and by outside senders. It is a version 4 key with a classical subkey, which
 * outside PGP software needs, and an ML-KEM-768 with X25519 subkey, which Faral's own apps
 * and mail server use. Every address of the account has its own key.
 */

import { accountOwnerOf } from '@faral/keys/account';
import { generateMailKeyPair, hasPostQuantumSubkey } from '@faral/keys/post-quantum';
import { vault } from '$lib/vault/vault.svelte.js';
import * as kmsClient from './client.js';

/** The key for a new address of the account: a Mail key with both subkeys. */
export async function newAddressKey(
	name: string,
	email: string
): Promise<{ privateKeyArmor: string; publicKeyArmor: string }> {
	const { privateKeyArmor, publicKeyArmor } = await generateMailKeyPair(name, email);
	return { privateKeyArmor, publicKeyArmor };
}

export interface MailKeyPublishOutcome {
	/**
	 * Whether the address lookup and the mail server have the main address's current key:
	 * true when this run published it, false when publishing failed, or null when there was
	 * nothing to publish.
	 */
	published: boolean | null;
	/** Why the Mail keys could not be read; nothing was published then. */
	failed?: string;
}

/**
 * Whether senders and the mail server do not have the main address's current key. The server
 * updates the address lookup's copy last, after the mail server, so the lookup tells for
 * both.
 */
async function mainKeyUnpublished(owner: string): Promise<boolean> {
	const own = vault.mailKeysByAddress.get(owner);
	if (!own || !(await hasPostQuantumSubkey(own.armor()))) return false;
	try {
		const served = await kmsClient.lookupPublicKey(owner);
		if (!served || !(await hasPostQuantumSubkey(served))) return true;
		// Another key altogether: the account replaced its key and the new one did not get out.
		const { readKey } = await import('openpgp');
		return (await readKey({ armoredKey: served })).getFingerprint() !== own.getFingerprint();
	} catch {
		// Not known: try to publish; it changes nothing when everything is in place.
		return true;
	}
}

let running: Promise<MailKeyPublishOutcome> | null = null;

/**
 * Publish the main address's Mail key when senders and the mail server do not have it. Asked
 * at every sign-in: a key that one browser replaced (mail-key-rollover.ts) but could not
 * publish is published by whichever browser signs in next. Never throws.
 */
export function publishMainMailKeyIfNeeded(): Promise<MailKeyPublishOutcome> {
	running ??= publishIfNeeded().finally(() => {
		running = null;
	});
	return running;
}

async function publishIfNeeded(): Promise<MailKeyPublishOutcome> {
	const master = vault.privateKey;
	if (!master) return { published: null };

	// Every address of the account, as KMS holds them now: not a copy cached before another
	// browser replaced a key.
	try {
		await vault.reloadMailKeys();
	} catch (err) {
		return {
			published: null,
			failed: err instanceof Error ? err.message : 'the Mail keys could not be loaded'
		};
	}
	if (!(await mainKeyUnpublished(accountOwnerOf(master)))) return { published: null };
	try {
		await kmsClient.publishMailKey();
		return { published: true };
	} catch {
		return { published: false };
	}
}

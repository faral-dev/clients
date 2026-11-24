/**
 * Publishing this account's Master public key and certifications of its own keys
 * (docs/designs/key-certification.md), so that other people's clients can tell a key this
 * account made from one the server made.
 *
 * Only keys this session opened itself are certified, and the certified public key is derived
 * from the private key, never taken from the server: a certification of a served key would
 * vouch for whatever the server chose to serve.
 *
 * The account's key wraps are made under the account root, which the server does not have,
 * so this session knows that the account made the keys it opened.
 */

import { accountOwnerOf } from '@faral/keys/account';
import {
	CERT_PURPOSE,
	certifyKey,
	verifyCertification,
	type CertPurpose
} from '@faral/keys/certify';
import { vault } from '$lib/vault/vault.svelte.js';
import * as kmsClient from './client.js';

export type PublishOutcome =
	| { status: 'skipped' } // locked
	| { status: 'current' } // everything was already published
	| { status: 'published'; count: number }
	| { status: 'conflict' } // another Master key is published for this account
	| { status: 'failed'; reason: string };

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

let running: Promise<PublishOutcome> | null = null;

/** Publish what is missing. Safe to call on every sign-in and after a new Mail key is stored. */
export function publishOwnCertifications(): Promise<PublishOutcome> {
	running ??= publish()
		.catch((err): PublishOutcome => ({
			status: 'failed',
			reason: err instanceof Error ? err.message : 'could not publish'
		}))
		.finally(() => {
			running = null;
		});
	return running;
}

async function publish(): Promise<PublishOutcome> {
	const master = vault.privateKey;
	if (!master) return { status: 'skipped' };

	const owner = accountOwnerOf(master);
	const masterPublic = master.toPublic();
	const published = await kmsClient.fetchPublishedKeys(owner);
	if (published) {
		const { readKey } = await import('openpgp');
		const theirs = await readKey({ armoredKey: published.master_public_key });
		if (theirs.getFingerprint() !== masterPublic.getFingerprint()) return { status: 'conflict' };
	}

	// The account's own keys, each with the public key derived from the private key in hand.
	await vault.ensureContentKey();
	await vault.ensureMailKey();
	const wanted: { purpose: CertPurpose; ref: string; publicKeyArmor: string }[] = [];
	if (vault.contentPublicKey) {
		wanted.push({
			purpose: CERT_PURPOSE.contentKey,
			ref: '',
			publicKeyArmor: vault.contentPublicKey.armor()
		});
	}
	for (const key of await kmsClient.fetchAllMailKeys()) {
		const address = key.email_address.toLowerCase();
		await vault.ensureMailKey(address);
		const mailKey = vault.getMailKey(address);
		if (mailKey)
			wanted.push({
				purpose: CERT_PURPOSE.mailKey,
				ref: address,
				publicKeyArmor: mailKey.toPublic().armor()
			});
	}

	const missing: kmsClient.PublishedCertification[] = [];
	for (const key of wanted) {
		const existing = published?.certifications.find(
			(c) => c.purpose === key.purpose && c.ref === key.ref
		);
		if (existing) {
			try {
				await verifyCertification(fromBase64(existing.certification), masterPublic, {
					owner,
					...key
				});
				continue; // Still describes the key in hand.
			} catch {
				// Stale (the key was replaced) or damaged: certify again.
			}
		}
		missing.push({
			purpose: key.purpose,
			ref: key.ref,
			certification: toBase64(await certifyKey(master, { owner, ...key }))
		});
	}

	if (!published || missing.length > 0) {
		await kmsClient.publishCertifications(published ? '' : masterPublic.armor(), missing);
	}
	// The identity is published now. The keys this account replaced get their statement too;
	// a failure here leaves them for the next sign-in and does not change the outcome above.
	try {
		await certifyReplacedKeys(master, owner);
	} catch (err) {
		console.warn('[vault] statements for replaced Mail keys were not stored:', err);
	}
	return published && missing.length === 0
		? { status: 'current' }
		: { status: 'published', count: missing.length };
}

/**
 * Sign for the Mail keys this account replaced that have no statement yet. Mail the account
 * signed with such a key is still in other people's mailboxes; with the statement their apps
 * can still check that signature. Only a key this session holds is signed for, and the
 * public key in the statement comes from that private key.
 */
async function certifyReplacedKeys(
	master: NonNullable<typeof vault.privateKey>,
	owner: string
): Promise<number> {
	const rows = (await kmsClient.fetchRetiredMailKeys()).filter((row) => !row.certification);
	if (rows.length === 0) return 0;
	const { readKey } = await import('openpgp');
	const held = vault.retiredMailKeys;
	const statements: { id: string; certification: string }[] = [];
	for (const row of rows) {
		const fingerprint = (await readKey({ armoredKey: row.public_key_armor })).getFingerprint();
		const key = held.find((k) => k.getFingerprint() === fingerprint);
		if (!key) continue;
		// The purpose of a replaced key, not of a current one: this statement is made now,
		// so with the purpose of a current key it would rank as the newest key of the address.
		const certification = await certifyKey(master, {
			owner,
			purpose: CERT_PURPOSE.retiredMailKey,
			ref: row.email_address.toLowerCase(),
			publicKeyArmor: key.toPublic().armor()
		});
		statements.push({ id: row.id, certification: toBase64(certification) });
	}
	if (statements.length > 0) await kmsClient.certifyRetiredMailKeys(statements);
	return statements.length;
}

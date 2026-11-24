/**
 * Checking another person's key before encrypting to it. The rules are in
 * `@faral/keys/trust` (shared with the admin portal); this is the mail app's instance: it reads
 * the published statements through the KMS client and keeps its pins in localStorage.
 */

import { CERT_PURPOSE } from '@faral/keys/certify';
import {
	createKeyTrust,
	KeyTrustError,
	type MailboxKeyHistory,
	type ResourceKeyRef
} from '@faral/keys/trust';
import { api } from '$lib/api/client.js';
import * as kmsClient from './client.js';
import { lookupSafetyCode, type SafetyCodeResult } from '@faral/keys/safety-code';
import { vault } from '$lib/vault/vault.svelte.js';
import { reporting } from './trust-notice.svelte.js';
import { trustStorage, trustStoreReady } from './trust-store.js';

export { KeyTrustError };

const trust = createKeyTrust({
	fetchPublished: (email) => kmsClient.fetchPublishedKeys(email),
	// This browser's pins, merged with the ones the account keeps (trust-store.ts).
	storage: trustStorage
});

/** The pinned identity of an address. Call `trustStoreReady()` first to include the account's pins. */
export const pinnedIdentity = trust.pinnedIdentity;
/** Whether a mailbox address was seen with a key that its organization vouched for. */
export const knownMailbox = trust.knownMailbox;
export { trustStoreReady };

/** Trust a person again after their identity changed; only on the user's deliberate choice. */
export const acceptIdentity = trust.acceptIdentity;

// A refusal is remembered for the on-screen notice (trust-notice.svelte.ts) and thrown on.
export const checkPeerKey: typeof trust.checkPeerKey = (...args) =>
	reporting(async () => {
		await trustStoreReady();
		return trust.checkPeerKey(...args);
	});
export const checkPeerWrappingKey: typeof trust.checkPeerWrappingKey = (...args) =>
	reporting(async () => {
		await trustStoreReady();
		return trust.checkPeerWrappingKey(...args);
	});

/**
 * The keys an address had before its current one, as parsed public keys, for checking a
 * signature on older mail. Never for encrypting. Empty when there are none. For a person:
 * the Mail keys their identity vouches for. For a mailbox: the keys its organization vouches
 * for.
 */
export async function previousSenderKeys(email: string): Promise<import('openpgp').Key[]> {
	await trustStoreReady();
	let armors = await trust.previousMailKeys(email);
	// Only for an address this browser knows as a mailbox, and never for one it knows as a
	// person: the answer names its own organization and administrators, so for any other
	// address the server could make all of it (`previousMailboxKeys` refuses that as well).
	if (armors.length === 0 && trust.knownMailbox(email) && trust.pinnedIdentity(email) === null) {
		// Not a person with replaced keys. A mailbox of its own (shared, or an extra personal
		// one) signs with its mailbox key, and its organization vouches for the keys it had.
		try {
			const history = await api.get<MailboxKeyHistory>(
				`/keys/mailbox-history?email=${encodeURIComponent(email.trim().toLowerCase())}`
			);
			armors = await trust.previousMailboxKeys(email, history);
		} catch {
			// Not a mailbox, or the history could not be read: there are no earlier keys.
		}
	}
	const { readKey } = await import('openpgp');
	return Promise.all(armors.map((armoredKey) => readKey({ armoredKey })));
}

export type { SafetyCodeResult };

/**
 * The safety code between this account and another person: a number both can compare outside
 * Faral. Looking it up does not change what the app trusts.
 */
export async function safetyCodeFor(email: string): Promise<SafetyCodeResult> {
	await trustStoreReady();
	return lookupSafetyCode(vault.privateKey?.getFingerprint() ?? null, email, trust.peekIdentity);
}

/**
 * Record that the user compared the safety code with this person and it was the same. Kept
 * with the pins, so every browser of the account knows.
 */
export async function markSafetyCodeChecked(email: string, fingerprint: string): Promise<void> {
	await trustStoreReady();
	trust.markChecked(email, fingerprint);
}

/**
 * Check the served key of a shared or personal mailbox against its organization's statement,
 * before mail is encrypted to it. `statement` comes with the key from the key lookup.
 */
export const checkMailboxKey: typeof trust.checkMailboxKey = (...args) =>
	reporting(async () => {
		await trustStoreReady();
		return trust.checkMailboxKey(...args);
	});

/**
 * Check the current key of a shared resource that this member holds, before anything is
 * encrypted to it. `publicKeyArmor` is the public half of the private key that was just
 * decrypted; `statement` is what KMS served with it. The organization key and its
 * certifications are read here. Throws KeyTrustError when the key must not be used: there is
 * no "unsigned but used" for a resource key.
 */
export function checkResourceKey(
	resource: ResourceKeyRef,
	publicKeyArmor: string,
	statement: {
		org_id: string;
		certification?: string | null;
		chain?: { public_key: string; certification: string }[];
	}
) {
	return reporting(async () => {
		await trustStoreReady();
		const [org, certifications] = await Promise.all([
			api.get<{ public_key_armor?: string }>('/org/public-key'),
			kmsClient.fetchOrgKeyCertifications(statement.org_id)
		]);
		return trust.checkResourceKey(resource, publicKeyArmor, {
			...statement,
			org_public_key: org.public_key_armor ?? '',
			org_key_certifications: certifications
		});
	});
}

/**
 * Check an organization key the server named, against the administrators' certifications of
 * it. A member's Master key is encrypted to this key. Throws KeyTrustError when it must not be
 * used; a failed read of the certifications also throws.
 */
export function checkOrgKey(orgId: string, orgPublicKeyArmor: string) {
	return reporting(async () => {
		await trustStoreReady();
		return trust.checkOrgKey(
			orgId,
			orgPublicKeyArmor,
			await kmsClient.fetchOrgKeyCertifications(orgId)
		);
	});
}

/**
 * Another person's Content public key, checked. This is the key a content key is wrapped to
 * when something is shared with them.
 */
export async function peerContentKey(email: string) {
	const { readKey } = await import('openpgp');
	const res = await api.get<{ public_key_armor: string }>(
		`/kms/keys/content-wrapping-public/${encodeURIComponent(email)}`
	);
	await checkPeerKey(email, CERT_PURPOSE.contentKey, '', res.public_key_armor);
	return readKey({ armoredKey: res.public_key_armor });
}

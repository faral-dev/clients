/**
 * Checking a member's key before something is wrapped to it. The rules are in
 * `@faral/keys/trust` (shared with the mail app); this is the admin portal's instance.
 *
 * The admin portal wraps resource keys, and during a rotation the organization key, to public
 * keys the server supplies. Every member publishes an identity when the account is made; a
 * key is checked against it, and the identity is pinned in this browser. Pins here are separate from the mail app's: the two run on different origins.
 */

import {
	createKeyTrust,
	KeyTrustError,
	OwnershipKeyError,
	type OrgKeyCertification,
	type PublishedKeys,
	type ResourceKeyRef,
	type ServedOwnershipKey
} from '@faral/keys/trust';
import { trustStoreOwnerOf } from '@faral/keys/trust-store';
import { lookupSafetyCode, type SafetyCodeResult } from '@faral/keys/safety-code';
import { api } from '$lib/api.js';
import { vault } from './vault.svelte.js';
import { reporting } from './trust-notice.svelte.js';
import { trustStorage, trustStoreReady } from './trust-store.js';

export { KeyTrustError, OwnershipKeyError };

const trust = createKeyTrust({
	async fetchPublished(email) {
		try {
			return await api.get<PublishedKeys>(`/kms/keys/certifications/${encodeURIComponent(email)}`);
		} catch (err) {
			// Only "nothing published" is null. A failed read must not look like that.
			if ((err as { status?: number })?.status === 404) return null;
			throw err;
		}
	},
	// This browser's pins, merged with the ones the account keeps (trust-store.ts).
	storage: trustStorage
});

export const pinnedIdentity = trust.pinnedIdentity;

/** Trust a person again after their identity changed; only on the user's deliberate choice. */
export const acceptIdentity = trust.acceptIdentity;

/**
 * The safety code between this administrator and a member: a number both can compare outside
 * Faral. Looking it up does not change what the portal trusts. No code while the
 * administrator's keys are locked: it is made from their own identity too.
 */
export async function safetyCodeFor(email: string): Promise<SafetyCodeResult> {
	await trustStoreReady();
	return lookupSafetyCode(vault.privateKey?.getFingerprint() ?? null, email, trust.peekIdentity);
}

/** Record that the administrator compared the safety code with this member and it was the same. */
export async function markSafetyCodeChecked(email: string, fingerprint: string): Promise<void> {
	await trustStoreReady();
	trust.markChecked(email, fingerprint);
}

// A refusal is remembered for the on-screen notice (trust-notice.svelte.ts) and thrown on.
export const checkPeerWrappingKey: typeof trust.checkPeerWrappingKey = (...args) =>
	reporting(async () => {
		await trustStoreReady();
		return trust.checkPeerWrappingKey(...args);
	});

/** Another administrator's Master public key, checked against the pin; null when they published none. */
export const identityOf: typeof trust.identityOf = (email) =>
	reporting(async () => {
		await trustStoreReady();
		return trust.identityOf(email);
	});

/**
 * Check the organization key the server named, against the administrators' certifications of
 * it, before a resource key is escrowed to it. Throws KeyTrustError when it must not be used;
 * a failed read of the certifications also throws.
 */
export function checkOrgKey(orgId: string, orgPublicKeyArmor: string): Promise<void> {
	return reporting(async () => {
		await trustStoreReady();
		const { certifications } = await api.get<{ certifications: OrgKeyCertification[] }>(
			`/kms/keys/org/${encodeURIComponent(orgId)}/certifications`
		);
		await trust.checkOrgKey(orgId, orgPublicKeyArmor, certifications ?? []);
	});
}

/**
 * Check the current key of a shared mailbox or calendar, opened from the copy escrowed to the
 * organization key, before it is wrapped to a member. Anyone can encrypt a key to the
 * organization key, the server included, so the copy alone proves nothing: the key must be the
 * one the organization signed for. `orgPublicKeyArmor` is the public half of the organization
 * private key this administrator holds, not a key the server named. Throws KeyTrustError when
 * the key must not be handed on.
 */
export function checkResourceKey(
	resource: ResourceKeyRef,
	publicKeyArmor: string,
	statement: { org_id: string; org_public_key: string; certification?: string | null }
): Promise<void> {
	return reporting(async () => {
		await trustStoreReady();
		const { certifications } = await api.get<{ certifications: OrgKeyCertification[] }>(
			`/kms/keys/org/${encodeURIComponent(statement.org_id)}/certifications`
		);
		await trust.checkResourceKey(resource, publicKeyArmor, {
			...statement,
			org_key_certifications: certifications ?? []
		});
	});
}

/** Check every target of a set of wraps before any wrap is made. */
export async function checkWrappingTargets(
	targets: { email: string; wrapping_public_key: string }[]
): Promise<void> {
	await Promise.all(targets.map((t) => checkPeerWrappingKey(t.email, t.wrapping_public_key)));
}

/**
 * Check the ownership key that the server shows for an organization, before the new
 * organization key is encrypted to it. The owner's statement about the key must verify
 * against the owner's identity, and the owner must be the one this account remembers for the
 * organization: the first check remembers the owner, in the trust store that the account
 * keeps. Throws OwnershipKeyError when the key must not be used; the caller then sends
 * nothing.
 */
export async function checkOwnershipKey(
	orgId: string,
	served: ServedOwnershipKey
): Promise<{ fingerprint: string }> {
	await trustStoreReady();
	// The account that is signed in is checked with its own Master key, which is in hand.
	const own = trustStoreOwnerOf(vault.privateKey);
	return trust.checkOwnershipKey(
		orgId,
		served,
		own && vault.privateKey
			? { address: own.address, masterPublicKey: vault.privateKey.toPublic() }
			: null
	);
}

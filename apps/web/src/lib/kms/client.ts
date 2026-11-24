/**
 * KMS client — all requests go through the API server which proxies to KMS.
 * The KMS access token is sent via X-KMS-Token header (injected by api client).
 * Token refresh is handled automatically by the api client on 401.
 */

import { api, APIError } from '$lib/api/client.js';

export interface MailKeyResponse {
	id: string;
	user_id: string;
	email_address: string;
	encrypted_private_key: string; // base64
	public_key_armor: string;
	/** Only on a key the account replaced: the Master key's statement about it (base64), when it has one. */
	certification?: string;
}

export interface ContentWrappingKeyResponse {
	user_id: string;
	encrypted_private_key: string; // base64
	public_key_armor: string;
}

export interface MasterKeyResponse {
	encrypted_private_key: string; // base64
	key_iv: string; // base64
}

export interface OrgPublicKeyResponse {
	org_id: string;
	public_key_armor: string;
}

export interface ContentKeyResponse {
	id: string;
	resource_ref: string;
	encrypted_content_key: string; // base64
}

// --- Master Key ---

export function fetchMasterKey(): Promise<MasterKeyResponse> {
	return api.get<MasterKeyResponse>('/kms/keys/master');
}

// --- Mail Keys ---

export function fetchMailKey(email: string): Promise<MailKeyResponse> {
	return api.get<MailKeyResponse>(`/kms/keys/mail/${encodeURIComponent(email)}`);
}

export function fetchAllMailKeys(): Promise<MailKeyResponse[]> {
	return api.get<MailKeyResponse[]>('/kms/keys/mail');
}

export function storeMailKey(
	email: string,
	encryptedPrivateKey: string,
	publicKeyArmor: string
): Promise<void> {
	return api.put<void>(`/kms/keys/mail/${encodeURIComponent(email)}`, {
		encrypted_private_key: encryptedPrivateKey,
		public_key_armor: publicKeyArmor
	});
}

/**
 * Replace the Mail key of one of the caller's addresses by a new key (mail-key-rollover.ts).
 * `certification` is the Master key's signed statement for the new key.
 */
export function rolloverMailKey(
	email: string,
	request: { encrypted_private_key: string; public_key_armor: string; certification: string }
): Promise<void> {
	return api.put<void>(`/kms/keys/mail/${encodeURIComponent(email)}/rollover`, request);
}

/** The Mail keys the account replaced. They still open mail that arrived while they were current. */
export function fetchRetiredMailKeys(): Promise<MailKeyResponse[]> {
	return api.get<MailKeyResponse[]>('/kms/keys/mail/retired');
}

/**
 * Store the Master key's statements for Mail keys the account replaced, so that other
 * people's apps can still check signatures made with them. `id` is the replaced key's id.
 */
export function certifyRetiredMailKeys(
	certifications: { id: string; certification: string }[]
): Promise<void> {
	return api.put<void>('/kms/keys/mail/retired/certifications', { certifications });
}

/**
 * Publish the account's own Mail key again after it changed form: to the address lookup and
 * to the mail server, which encrypts arriving mail to it. The server reads the key from KMS.
 */
export function publishMailKey(): Promise<void> {
	return api.post<void>('/keys/mail/publish');
}

/** The public key the address lookup serves for an address, or null when it has none. */
export async function lookupPublicKey(email: string): Promise<string | null> {
	const found = await api.get<{ publicKeyArmor?: string }>(
		`/keys/lookup?email=${encodeURIComponent(email)}`
	);
	return found.publicKeyArmor ?? null;
}

export function revokeMailKey(email: string): Promise<void> {
	return api.delete<void>(`/kms/keys/mail/${encodeURIComponent(email)}`);
}

// --- Content Wrapping Key ---

export function fetchContentWrappingKey(): Promise<ContentWrappingKeyResponse> {
	return api.get<ContentWrappingKeyResponse>('/kms/keys/content-wrapping');
}

// --- AES Content Keys ---

/** What a re-wrap request carries: the row again, and the Content key's signature for it. */
export interface RewrapBody {
	blob: string; // base64
	authorization: string; // base64
}

/** Replace the caller's copy of a shared resource's key, for one key version. */
export function rewrapResourceMemberKey(
	resourceId: string,
	version: number,
	body: RewrapBody
): Promise<void> {
	return api.put<void>(`/kms/keys/resource/${encodeURIComponent(resourceId)}/post-quantum`, {
		...body,
		version
	});
}

// --- Key certification (docs/designs/key-certification.md) ---

export interface PublishedCertification {
	purpose: string;
	ref: string;
	certification: string; // base64
}

export interface OrgKeyCertification {
	certified_by: string;
	master_public_key: string;
	certification: string; // base64
}

export interface PublishedKeys {
	user_id: string;
	master_public_key: string;
	certifications: PublishedCertification[];
	/** Mail keys the account replaced, with the Master key's statement about each (base64). */
	previous_mail_keys?: { ref: string; public_key_armor: string; certification: string }[];
}

/** What an account has published to check its keys with, or null when it has published nothing. */
export async function fetchPublishedKeys(email: string): Promise<PublishedKeys | null> {
	try {
		return await api.get<PublishedKeys>(`/kms/keys/certifications/${encodeURIComponent(email)}`);
	} catch (err) {
		// Only "nothing published" is null. A failed read must not look like that.
		if (err instanceof APIError && err.status === 404) return null;
		throw err;
	}
}

/** The caller's trust store blob (base64) and its version, or null when the account has none. */
export async function fetchTrustStore(): Promise<{ body: string; version: number } | null> {
	try {
		return await api.get<{ body: string; version: number }>('/kms/keys/trust-store');
	} catch (err) {
		// Only "none yet" is null: a failed read must not make the client start an empty store.
		if (err instanceof APIError && err.status === 404) return null;
		throw err;
	}
}

/** Replace the caller's trust store if it is still at `version`. Throws an APIError with status 409 otherwise. */
export async function putTrustStore(body: string, version: number): Promise<number> {
	return (await api.put<{ version: number }>('/kms/keys/trust-store', { body, version })).version;
}

/** Who vouches for an organization's current key. Empty when nobody has certified it. */
export async function fetchOrgKeyCertifications(orgId: string): Promise<OrgKeyCertification[]> {
	const res = await api.get<{ certifications: OrgKeyCertification[] }>(
		`/kms/keys/org/${encodeURIComponent(orgId)}/certifications`
	);
	return res.certifications ?? [];
}

/** Publish the caller's Master public key (empty when already published) and certifications. */
export function publishCertifications(
	masterPublicKey: string,
	certifications: PublishedCertification[]
): Promise<void> {
	return api.put<void>('/kms/keys/certifications', {
		master_public_key: masterPublicKey,
		certifications
	});
}

export function fetchContentKey(resourceRef: string): Promise<ContentKeyResponse> {
	return api.get<ContentKeyResponse>(`/kms/keys/content/${encodeURIComponent(resourceRef)}`);
}

/**
 * Create the caller's copy of a content key. Insert-only: KMS answers 409 (an APIError) when one
 * already exists and leaves it as it was. Callers then fetch the stored key and use that; see
 * `getOrCreateContentKey` in content-crypto.ts.
 */
export function createContentKey(
	resourceRef: string,
	encryptedContentKey: Uint8Array,
	contentType: string
): Promise<void> {
	return api.put<void>(`/kms/keys/content/${encodeURIComponent(resourceRef)}`, {
		encrypted_content_key: uint8ToBase64(encryptedContentKey),
		content_type: contentType
	});
}

export function deleteContentKey(resourceRef: string): Promise<void> {
	return api.delete<void>(`/kms/keys/content/${encodeURIComponent(resourceRef)}`);
}

// --- Org Key Hierarchy (Family/Business) ---

/**
 * The org's PGP public key. Every member's Master private key is escrowed to it
 * (org_recovery_keys) so an org admin can recover an account; shared-resource private keys
 * are escrowed to it too (shared-resources Phase 2). Self-scoped in KMS: only a caller who
 * already holds a key row for the org can read it, so this 404s for any other org.
 */
export function fetchOrgPublicKey(orgId: string): Promise<OrgPublicKeyResponse> {
	return api.get<OrgPublicKeyResponse>(`/kms/keys/org/${encodeURIComponent(orgId)}/public`);
}

// The org PRIVATE key is deliberately not reachable from here. The server serves it only to an
// admin-portal session (apps/admin), never to this app, which holds the admin's unlocked Master
// key it is wrapped to.

// --- Shared resource keys (shared-resources Phase 2) ---

export interface ResourceMemberKeyResponse {
	key_version: number;
	encrypted_private_key: string; // base64, wrapped to the caller's Mail or Content key
	wrapping_key_type: 'mail' | 'content';
	/** The organization's statement about this version's key (base64). Absent when it has none. */
	certification?: string;
	/** Set when the mailbox's owner replaced the key: each key's statement about the next. */
	chain?: { public_key: string; certification: string }[];
}

/**
 * Every version of a shared resource's private key the CALLER holds, newest first.
 * Self-scoped in KMS: a resource the caller has no grant on comes back with an empty list.
 */
export function fetchResourceKeys(
	resourceId: string
): Promise<{ resource_id: string; keys: ResourceMemberKeyResponse[] }> {
	return api.get<{ resource_id: string; keys: ResourceMemberKeyResponse[] }>(
		`/kms/keys/resource/${encodeURIComponent(resourceId)}`
	);
}

// --- Helpers ---

function uint8ToBase64(data: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < data.length; i++) {
		binary += String.fromCharCode(data[i]);
	}
	return btoa(binary);
}

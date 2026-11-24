/**
 * Shared resources — E2E shared mailboxes, calendars and drives (admin portal).
 *
 * These are the management calls, all behind `requireAdmin`. The member-facing reads that
 * let someone OPEN a shared mailbox live in the mail app, which is where mailboxes are read.
 * Key blobs never travel through these endpoints — the browser fetches them from KMS and
 * wraps them itself (see `$lib/crypto/resource-crypto.ts`).
 */

import { api } from '$lib/api.js';

export type SharedResourceType = 'mailbox' | 'calendar' | 'drive';

/** Stalwart-side state: a resource is only visible to members once it is `ready`. */
export type ProvisioningStatus = 'pending' | 'ready' | 'error';

export interface SharedResource {
	id: string;
	tenant_id: string;
	type: SharedResourceType;
	name: string;
	address?: string;
	/** Set when this is a member's extra mailbox rather than a shared resource. */
	owner_user_id?: string;
	stalwart_account_id?: string;
	stalwart_calendar_id?: string;
	provisioning_status: ProvisioningStatus;
	provisioning_error?: string;
	provisioned_at?: string;
	current_key_version: number;
	created_at: string;
}

export interface SharedResourceWithPermissions extends SharedResource {
	permissions: string[];
}

export interface ResourceGrant {
	id: string;
	resource_id: string;
	principal_type: 'user' | 'group';
	principal_id: string;
	permissions: string[];
	created_at: string;
	email?: string;
	first_name?: string;
	last_name?: string;
}

export interface EffectiveMember {
	user_id: string;
	email: string;
}

export interface RotationPlan {
	resource_id: string;
	current_key_version: number;
	wrapping_key_type: 'mail' | 'content';
	org_public_key: string;
	members: { user_id: string; email: string; wrapping_public_key: string }[];
}

export interface ShareCandidate {
	user_id: string;
	email: string;
	first_name?: string;
	last_name?: string;
	wrapping_public_key: string;
	/** Set when the member has no wrapping key yet — they cannot be added. */
	unavailable_reason?: string;
}

export interface ShareCandidates {
	wrapping_key_type: 'mail' | 'content';
	org_public_key: string;
	members: ShareCandidate[];
}

/** Tenant members a resource can be shared with, plus the keys to wrap their copies to. */
export function getShareCandidates(
	type: SharedResourceType = 'calendar'
): Promise<ShareCandidates> {
	return api.get<ShareCandidates>(
		`/admin/shared-resources/candidates?type=${encodeURIComponent(type)}`
	);
}

export interface WrappedMemberKey {
	user_id: string;
	encrypted_private_key: string;
	permissions?: string[];
}

export function listSharedResources(): Promise<SharedResource[]> {
	return api.get<SharedResource[]>('/admin/shared-resources');
}

export function getSharedResource(id: string): Promise<{
	resource: SharedResource;
	grants: ResourceGrant[];
	effective_members: EffectiveMember[];
}> {
	return api.get(`/admin/shared-resources/${encodeURIComponent(id)}`);
}

/**
 * Who must hold a key and what to wrap each copy to. `exclude` drops a member who is about
 * to be removed, so the plan is the post-removal set the server will verify against.
 */
export function getRotationPlan(id: string, excludeUserId?: string): Promise<RotationPlan> {
	const q = excludeUserId ? `?exclude=${encodeURIComponent(excludeUserId)}` : '';
	return api.get<RotationPlan>(
		`/admin/shared-resources/${encodeURIComponent(id)}/rotation-plan${q}`
	);
}

export function createSharedResource(body: {
	type: SharedResourceType;
	name: string;
	address?: string;
	public_key: string;
	org_encrypted_private_key: string;
	members: WrappedMemberKey[];
}): Promise<SharedResource> {
	return api.post<SharedResource>('/admin/shared-resources', body);
}

export function addSharedResourceMember(
	id: string,
	body: {
		user_id: string;
		permissions: string[];
		encrypted_private_key: string;
		key_version?: number;
	}
): Promise<{ status: string; key_version: number }> {
	return api.post(`/admin/shared-resources/${encodeURIComponent(id)}/members`, body);
}

/**
 * Remove a member and rotate the key in one call. The body carries the new key version
 * wrapped for exactly the remaining members — the server rejects a rotation that leaves
 * someone out or includes a non-member.
 */
export function removeSharedResourceMember(
	id: string,
	userId: string,
	body: { public_key: string; org_encrypted_private_key: string; members: WrappedMemberKey[] }
): Promise<{ status: string; key_version: number }> {
	return api.post(
		`/admin/shared-resources/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}/remove`,
		body
	);
}

/** Re-run Stalwart provisioning (create anything missing, re-push every ACL). */
export function provisionSharedResource(id: string): Promise<SharedResource> {
	return api.post<SharedResource>(
		`/admin/shared-resources/${encodeURIComponent(id)}/provision`,
		{}
	);
}

export function deleteSharedResource(id: string): Promise<void> {
	return api.delete<void>(`/admin/shared-resources/${encodeURIComponent(id)}`);
}

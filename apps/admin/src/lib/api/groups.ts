/**
 * Groups and custom roles (shared-resources Phase 5).
 *
 * A group grant means everyone in the group can open the resource, so membership changes move
 * key material: the key-plan endpoint says what has to be wrapped (or rotated), and the
 * add/remove calls carry that material with them.
 */

import { api } from '$lib/api.js';
import type { SharedResource, WrappedMemberKey } from './shared-resources.js';

export type GroupType = 'security' | 'distribution';

export interface Group {
	id: string;
	tenant_id: string;
	name: string;
	type: GroupType;
	description?: string;
	email?: string;
	member_count: number;
	created_at: string;
}

export interface GroupMember {
	user_id: string;
	email: string;
	first_name?: string;
	last_name?: string;
	added_at: string;
}

export interface GroupDetail {
	group: Group;
	members: GroupMember[];
	resources: SharedResource[];
}

/** What a membership change costs in key work, computed server-side. */
export interface GroupKeyPlan {
	group_id: string;
	user_id: string;
	email: string;
	action: 'add' | 'remove';
	org_public_key: string;
	resources: GroupKeyPlanResource[];
}

export interface GroupKeyPlanResource {
	resource_id: string;
	name: string;
	type: SharedResource['type'];
	current_key_version: number;
	wrapping_key_type: 'mail' | 'content';
	/** A mailbox's address; it becomes the User ID of its key, which is what WKD binds to. */
	address?: string;
	/** add: the joiner already reaches this resource, so no key is needed. */
	already_has_access?: boolean;
	/** add: what to wrap the joiner's copy to. */
	wrapping_public_key?: string;
	/** remove: false when another grant still covers them. */
	rotation_required?: boolean;
	/** remove: who must hold the new version. */
	members?: { user_id: string; email: string; wrapping_public_key: string }[];
}

export interface GroupRotation {
	resource_id: string;
	public_key: string;
	org_encrypted_private_key: string;
	members: WrappedMemberKey[];
}

export function listGroups(): Promise<Group[]> {
	return api.get<Group[]>('/admin/groups');
}

export function getGroup(id: string): Promise<GroupDetail> {
	return api.get<GroupDetail>(`/admin/groups/${encodeURIComponent(id)}`);
}

export function createGroup(body: {
	name: string;
	type: GroupType;
	description?: string;
	email?: string;
}): Promise<Group> {
	return api.post<Group>('/admin/groups', body);
}

export function deleteGroup(id: string): Promise<void> {
	return api.delete<void>(`/admin/groups/${encodeURIComponent(id)}`);
}

export function getGroupKeyPlan(
	id: string,
	action: 'add' | 'remove',
	userId: string
): Promise<GroupKeyPlan> {
	return api.get<GroupKeyPlan>(
		`/admin/groups/${encodeURIComponent(id)}/key-plan?action=${action}&user=${encodeURIComponent(userId)}`
	);
}

/** Add someone to a group, carrying a wrapped key for every resource the group opens. */
export function addGroupMember(
	id: string,
	body: { user_id: string; resource_keys: { resource_id: string; encrypted_private_key: string }[] }
): Promise<{ status: string; resources_keyed: number }> {
	return api.post(`/admin/groups/${encodeURIComponent(id)}/members`, body);
}

/** Remove someone, rotating the key of every resource they lose. */
export function removeGroupMember(
	id: string,
	userId: string,
	body: { rotations: GroupRotation[] }
): Promise<{ status: string; resources_rotated: number }> {
	return api.post(
		`/admin/groups/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}/remove`,
		body
	);
}

/** Give a group access to a shared resource (everyone in it gets a key). */
export function grantResourceToGroup(
	resourceId: string,
	body: { group_id: string; permissions: string[]; members: WrappedMemberKey[] }
): Promise<{ status: string; members_keyed: number }> {
	return api.post(`/admin/shared-resources/${encodeURIComponent(resourceId)}/groups`, body);
}

/** Take a group's access away, rotating for whoever loses it. */
export function revokeResourceFromGroup(
	resourceId: string,
	groupId: string,
	body: { public_key: string; org_encrypted_private_key: string; members: WrappedMemberKey[] }
): Promise<{ status: string; key_version: number; lost_access: number }> {
	return api.post(
		`/admin/shared-resources/${encodeURIComponent(resourceId)}/groups/${encodeURIComponent(groupId)}/remove`,
		body
	);
}

// --- Custom roles ---
//
// Roles are directory information: they say what an admin intends someone to be able to do and
// ride in the OIDC token. Access to a specific shared resource still comes from its grants,
// which is what key material is wrapped for.

export interface CustomRole {
	id: string;
	tenant_id: string;
	name: string;
	description?: string;
	permissions: string[];
	created_at: string;
}

export function listCustomRoles(): Promise<{
	roles: CustomRole[];
	available_permissions: string[];
}> {
	return api.get('/admin/roles');
}

export function createCustomRole(body: {
	name: string;
	description?: string;
	permissions: string[];
}): Promise<CustomRole> {
	return api.post<CustomRole>('/admin/roles', body);
}

export function deleteCustomRole(id: string): Promise<void> {
	return api.delete<void>(`/admin/roles/${encodeURIComponent(id)}`);
}

export function assignCustomRole(roleId: string, userId: string): Promise<void> {
	return api.post<void>(
		`/admin/roles/${encodeURIComponent(roleId)}/assign/${encodeURIComponent(userId)}`,
		{}
	);
}

export function unassignCustomRole(roleId: string, userId: string): Promise<void> {
	return api.delete<void>(
		`/admin/roles/${encodeURIComponent(roleId)}/assign/${encodeURIComponent(userId)}`
	);
}

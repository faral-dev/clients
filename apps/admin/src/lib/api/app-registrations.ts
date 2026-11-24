/**
 * OIDC app registrations for the organization.
 *
 * Hydra owns the client protocol record. These calls own tenant ownership, assignments and
 * revocation. The client secret is returned once on create and rotation; it is never read
 * back.
 */

import { api } from '$lib/api.js';

export type AppClientType = 'confidential' | 'public';
export type AppAudienceMode = 'all_members' | 'assigned' | 'disabled';
export type AppStatus = 'pending' | 'active' | 'disabled' | 'error';

export interface AppRegistration {
	id: string;
	tenant_id: string;
	name: string;
	client_id: string;
	client_type: AppClientType;
	redirect_uris: string[];
	post_logout_redirect_uris: string[];
	scopes: string[];
	audience_mode: AppAudienceMode;
	status: AppStatus;
	created_by?: string;
	created_at: string;
	updated_at: string;
	secret_rotated_at?: string;
	assignment_count: number;
}

export interface AppAssignment {
	principal_type: 'user' | 'group';
	principal_id: string;
	name?: string;
	email?: string;
	created_at: string;
}

export interface AppEffectiveMember {
	user_id: string;
	email: string;
	first_name: string;
	last_name: string;
}

export interface AppRegistrationDetail {
	app: AppRegistration;
	assignments: AppAssignment[];
	issuer?: string;
}

export interface CreatedAppRegistration {
	app: AppRegistration;
	client_secret: string;
}

export interface CreateAppRegistrationBody {
	name: string;
	client_type: AppClientType;
	redirect_uris: string[];
	post_logout_redirect_uris?: string[];
	scopes: string[];
	audience_mode: AppAudienceMode;
}

export interface UpdateAppRegistrationBody {
	name?: string;
	redirect_uris?: string[];
	post_logout_redirect_uris?: string[];
	scopes?: string[];
	audience_mode?: AppAudienceMode;
}

export function listAppRegistrations(): Promise<AppRegistration[]> {
	return api.get<AppRegistration[]>('/admin/apps');
}

export function createAppRegistration(
	body: CreateAppRegistrationBody
): Promise<CreatedAppRegistration> {
	return api.post<CreatedAppRegistration>('/admin/apps', body);
}

export function getAppRegistration(id: string): Promise<AppRegistrationDetail> {
	return api.get<AppRegistrationDetail>(`/admin/apps/${encodeURIComponent(id)}`);
}

export function updateAppRegistration(
	id: string,
	body: UpdateAppRegistrationBody
): Promise<AppRegistration> {
	return api.patch<AppRegistration>(`/admin/apps/${encodeURIComponent(id)}`, body);
}

export function deleteAppRegistration(id: string): Promise<void> {
	return api.delete<void>(`/admin/apps/${encodeURIComponent(id)}`);
}

export function disableAppRegistration(
	id: string
): Promise<{ status: string; revoked: number; failed: number }> {
	return api.post<{ status: string; revoked: number; failed: number }>(
		`/admin/apps/${encodeURIComponent(id)}/disable`
	);
}

export function enableAppRegistration(id: string): Promise<{ status: string }> {
	return api.post<{ status: string }>(`/admin/apps/${encodeURIComponent(id)}/enable`);
}

export function rotateAppSecret(id: string): Promise<{ client_secret: string }> {
	return api.post<{ client_secret: string }>(`/admin/apps/${encodeURIComponent(id)}/secret/rotate`);
}

export function listAppAssignments(id: string): Promise<AppAssignment[]> {
	return api.get<AppAssignment[]>(`/admin/apps/${encodeURIComponent(id)}/assignments`);
}

export function addAppAssignment(
	id: string,
	principalType: 'user' | 'group',
	principalId: string
): Promise<void> {
	return api.post<void>(`/admin/apps/${encodeURIComponent(id)}/assignments`, {
		principal_type: principalType,
		principal_id: principalId
	});
}

export function removeAppAssignment(
	id: string,
	principalType: 'user' | 'group',
	principalId: string
): Promise<{ status: string; revoked: number; failed: number }> {
	return api.delete<{ status: string; revoked: number; failed: number }>(
		`/admin/apps/${encodeURIComponent(id)}/assignments/${principalType}/${encodeURIComponent(principalId)}`
	);
}

export function listAppMembers(id: string): Promise<AppEffectiveMember[]> {
	return api.get<AppEffectiveMember[]>(`/admin/apps/${encodeURIComponent(id)}/members`);
}

export function revokeAppConsents(
	id: string
): Promise<{ status: string; revoked: number; failed: number }> {
	return api.post<{ status: string; revoked: number; failed: number }>(
		`/admin/apps/${encodeURIComponent(id)}/revoke`
	);
}

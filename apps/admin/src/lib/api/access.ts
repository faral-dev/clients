import { translate as faralTranslate } from '@faral/i18n';
import { translate } from '@faral/i18n';
import { api, type Member, type Department } from '$lib/api.js';
import type { Group } from './groups.js';
import type { SharedResource, ResourceGrant } from './shared-resources.js';
export interface AccessDirectory {
	members: Member[];
	departments: Department[];
	groups: Group[];
	manual: { group_id: string; user_id: string }[];
	department_groups: { department_id: string; group_id: string }[];
	resources: SharedResource[];
	grants: ResourceGrant[];
}
export interface AccessChange {
	kind: 'department' | 'department_group' | 'group_member' | 'grant' | 'rekey';
	user_id?: string;
	department_id?: string | null;
	group_id?: string;
	resource_id?: string;
	principal_type?: 'user' | 'group';
	principal_id?: string;
	permissions?: string[];
	remove?: boolean;
}
export interface AccessPerson {
	user_id: string;
	email: string;
	permissions: string[];
	sources: string[];
}
export interface AccessPlan {
	revision: string;
	change: AccessChange;
	org_public_key: string;
	resources: {
		resource: SharedResource;
		before: AccessPerson[];
		after: AccessPerson[];
		added: AccessPerson[];
		removed: AccessPerson[];
		rotate: boolean;
		targets: { user_id: string; email: string; wrapping_public_key: string }[];
		history: { version: number; org_encrypted_private_key: string; certification?: string }[];
	}[];
}
export interface AccessOperation {
	id: string;
	status: 'applying' | 'needs_attention' | 'completed';
}
export const getAccessDirectory = () =>
	api.get<{ directory: AccessDirectory; operation: AccessOperation | null }>(
		'/admin/access/directory'
	);
export const previewAccess = (change: AccessChange) =>
	api.post<AccessPlan>('/admin/access/plan', change);
export const retryAccess = (id: string) =>
	api.post<{ operation: AccessOperation }>(
		`/admin/access/operations/${encodeURIComponent(id)}/retry`
	);
export function groupSources(d: AccessDirectory, group: string, user: string): string[] {
	const sources = d.manual.some((m) => m.group_id === group && m.user_id === user)
		? [faralTranslate('helper.56b0b0d376d1752c')]
		: [];
	const department = d.members.find((m) => m.user_id === user)?.department_id;
	if (
		department &&
		d.department_groups.some((l) => l.group_id === group && l.department_id === department)
	) {
		sources.push(
			translate('admin.access.via', {
				departmentName:
					d.departments.find((dep) => dep.id === department)?.name ??
					translate('admin.access.department')
			})
		);
	}
	return sources;
}
export function resourcePeople(d: AccessDirectory, resourceId: string): AccessPerson[] {
	return d.members.flatMap((m) => {
		const grants = d.grants.filter(
			(g) =>
				g.resource_id === resourceId &&
				(g.principal_type === 'user'
					? g.principal_id === m.user_id
					: groupSources(d, g.principal_id, m.user_id).length > 0)
		);
		if (!grants.length) return [];
		return [
			{
				user_id: m.user_id,
				email: m.email,
				permissions: [...new Set(grants.flatMap((g) => g.permissions))].sort(),
				sources: grants.map((g) =>
					g.principal_type === 'user'
						? faralTranslate('helper.b426137080456883')
						: (d.groups.find((group) => group.id === g.principal_id)?.name ?? 'Group')
				)
			}
		];
	});
}

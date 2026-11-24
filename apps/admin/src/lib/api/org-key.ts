/**
 * Organization key status and rotation (shared-resources Phase 6).
 *
 * The owner and the administrators can replace the key: each of them holds it. The bundle
 * carries every member's escrowed Master key, since wrapping them again is the point. An
 * administrator replaces the key to remove another administrator (`exclude`); the server
 * requires that the owner and every administrator who stays get the new one.
 */

import { api } from '$lib/api.js';
import type { OrgRotationBundle, OrgRotationPayload } from '$lib/crypto/org-rotation.js';

export interface OrgKeyStatus {
	has_org_key: boolean;
	rotation_count?: number;
	key_holders?: string[];
	escrowed_users?: number;
}

export function getOrgKeyStatus(): Promise<OrgKeyStatus> {
	return api.get<OrgKeyStatus>('/admin/org/key');
}

/** What must be wrapped again. `exclude` (user ids) leaves people out of the new key holders. */
export function getOrgRotationBundle(exclude: string[] = []): Promise<OrgRotationBundle> {
	const query = exclude.map((id) => `exclude=${encodeURIComponent(id)}`).join('&');
	return api.get<OrgRotationBundle>(`/admin/org/rotation-bundle${query ? `?${query}` : ''}`);
}

export function rotateOrgKey(
	payload: OrgRotationPayload
): Promise<{ status: string; admins: number }> {
	return api.post('/admin/org/rotate-key', payload);
}

export interface ProvisionOrgKeyPayload {
	public_key: string;
	/** The org private key wrapped to the caller's Master public key. */
	encrypted_org_private_key: string;
	/** The caller's own Master private key wrapped to the new org public key. */
	org_encrypted_private_key: string;
}

/**
 * Create the organization's first keypair.
 *
 * For a tenant that predates the org key hierarchy, or one upgraded from personal. Refused
 * with 409 when a key already exists — replacing one is a rotation, which re-wraps every
 * escrow blob rather than stranding them.
 */
export function provisionOrgKey(payload: ProvisionOrgKeyPayload): Promise<{ status: string }> {
	return api.post<{ status: string }>('/admin/org/key', payload);
}

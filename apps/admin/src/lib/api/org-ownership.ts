/**
 * The organization recovery phrase: its status, and the owner's routes to store and test it.
 *
 * The owner and the administrators read the status. Only the owner stores, renews and tests
 * the phrase; the server refuses anybody else. Nothing here carries the phrase or a private
 * key: the kit is made and proven in this browser first (crypto/org-ownership.ts).
 */

import { api } from '$lib/api.js';
import type { OwnershipKitUpload } from '@faral/keys/ownership';

export interface OrgOwnershipStatus {
	/** Whether the organization has a recovery phrase. */
	exists: boolean;
	version: number;
	created_at: string | null;
	created_by: string;
	/** How many people hold a copy of the organization key. */
	key_holders: number;
	/**
	 * Whether the phrase gives the organization key that is in use. False only for an
	 * organization whose key was replaced before the recovery copy moved with the key.
	 */
	copy_current: boolean;
	/** For the owner only: what the proof of a typed phrase is derived from. */
	salt?: string;
	params?: { time: number; mem: number; parallelism: number };
}

export function getOrgOwnership(): Promise<OrgOwnershipStatus> {
	return api.get<OrgOwnershipStatus>('/admin/org/ownership');
}

/** Store the phrase, or replace the one the organization has. */
export function putOrgOwnership(kit: OwnershipKitUpload): Promise<{ version: number }> {
	return api.put<{ version: number }>('/admin/org/ownership', kit);
}

/** Ask whether `auth` is the proof of the organization's phrase. Changes nothing. */
export function testOrgOwnership(auth: string): Promise<{ ok: boolean }> {
	return api.post<{ ok: boolean }>('/admin/org/ownership/test', { auth });
}

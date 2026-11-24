/**
 * Shared mailboxes and calendars, as a MEMBER sees them.
 *
 * Only the reads are here. Creating a shared resource, changing who can open it, and
 * replacing the organization key all live in the admin portal (`apps/admin`), because they
 * are administrator actions and this is the app ordinary users live in — a member has no
 * business being offered a "create a shared mailbox" button they would be refused for.
 *
 * The server agrees: everything under `/api/admin` is behind `requireAdmin`.
 *
 * Key blobs never travel through these endpoints — the browser fetches them from KMS and
 * unwraps them itself (see `$lib/kms/resource-crypto.ts`).
 */

import { api } from './client.js';
import type { Email, Mailbox } from './types.js';

export type SharedResourceType = 'mailbox' | 'calendar' | 'drive';

/** Stalwart-side state: a resource is only openable once it is `ready`. */
export type ProvisioningStatus = 'pending' | 'ready' | 'error';

export interface SharedResource {
	id: string;
	tenant_id: string;
	type: SharedResourceType;
	name: string;
	address?: string;
	/** Set when this is somebody's extra personal mailbox rather than a shared resource. */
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

/**
 * Give an extra personal mailbox the caller owns a new key. `certification` (base64) is the
 * statement about the new key, signed with the mailbox's current key.
 */
export function replacePersonalMailboxKey(
	resourceId: string,
	body: {
		public_key: string;
		owner_encrypted_private_key: string;
		encrypted_private_key: string;
		certification: string;
	}
): Promise<{ key_version: number; mail_server_updated: boolean }> {
	return api.post<{ key_version: number; mail_server_updated: boolean }>(
		`/personal-mailboxes/${encodeURIComponent(resourceId)}/key`,
		body
	);
}

/** Resources the current user can actually open. Never lists anything they cannot. */
export function listMySharedResources(): Promise<SharedResourceWithPermissions[]> {
	return api.get<SharedResourceWithPermissions[]>('/shared-resources');
}

/** Folders of a shared mailbox the caller has `read` on. */
export function listSharedMailboxFolders(resourceId: string): Promise<Mailbox[]> {
	return api.get<Mailbox[]>(`/shared-resources/${encodeURIComponent(resourceId)}/mailboxes`);
}

/** Message list from a shared mailbox folder. Bodies stay encrypted until the client opens one. */
export function listSharedMailboxEmails(
	resourceId: string,
	opts: { mailboxId?: string; position?: number; limit?: number } = {}
): Promise<{ emails: Email[]; total: number; position: number }> {
	const params = new URLSearchParams();
	if (opts.mailboxId) params.set('mailboxId', opts.mailboxId);
	if (opts.position !== undefined) params.set('position', String(opts.position));
	if (opts.limit !== undefined) params.set('limit', String(opts.limit));
	const q = params.toString();
	return api.get(`/shared-resources/${encodeURIComponent(resourceId)}/emails${q ? `?${q}` : ''}`);
}

/** One message with its (PGP-encrypted) body — decrypt with `shared-mailbox-crypto.ts`. */
export function getSharedMailboxEmail(resourceId: string, emailId: string): Promise<Email> {
	return api.get<Email>(
		`/shared-resources/${encodeURIComponent(resourceId)}/emails/${encodeURIComponent(emailId)}`
	);
}

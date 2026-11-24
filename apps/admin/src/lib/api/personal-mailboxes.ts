/**
 * Extra mailboxes — administrator management.
 *
 * A second mailbox that is genuinely separate from a member's main one: its own address, its
 * own inbox and folders, its own encryption key. An alias delivers into the SAME inbox, so it
 * cannot do this; keeping private mail out of a work inbox is the case it is for.
 *
 * An administrator provisions it, but cannot read it. Both copies of the key are wrapped to
 * the OWNER's public Mail key — see `$lib/crypto/personal-mailbox-crypto.ts` — so the owner
 * recovers it along their own path and nobody else gains a way in.
 */

import { api } from '$lib/api.js';
import type { SharedResource } from './shared-resources.js';

/** A personal mailbox is a shared-resource row with an owner, so it carries the same shape. */
export type PersonalMailbox = SharedResource & {
	owner_email?: string;
	owner_first_name?: string;
	owner_last_name?: string;
};

/** Every extra mailbox in the tenant, with its owner. */
export function listPersonalMailboxes(): Promise<PersonalMailbox[]> {
	return api.get<PersonalMailbox[]>('/admin/personal-mailboxes');
}

export interface CreatePersonalMailboxBody {
	/** The member this mailbox belongs to. */
	owner_user_id: string;
	name: string;
	address: string;
	public_key: string;
	/** Recovery copy, wrapped to the owner's Mail key (the same bytes as the working copy). Never to the org key. */
	owner_encrypted_private_key: string;
	/** Working copy, wrapped to the owner's Mail key. */
	encrypted_private_key: string;
}

export function createPersonalMailbox(body: CreatePersonalMailboxBody): Promise<PersonalMailbox> {
	return api.post<PersonalMailbox>('/admin/personal-mailboxes', body);
}

/** Destroys the mailbox and its mail. The caller confirms first. */
export function deletePersonalMailbox(id: string): Promise<void> {
	return api.delete<void>(`/admin/personal-mailboxes/${encodeURIComponent(id)}`);
}

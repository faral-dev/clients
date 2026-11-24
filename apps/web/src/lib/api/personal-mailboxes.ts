/**
 * Extra mailboxes, as the OWNER sees them.
 *
 * A separate inbox with its own address and its own key — not another address into this one,
 * which is what an alias is. Only the owner can read it: both copies of the key are wrapped
 * to them, so even the administrator who created it cannot open it.
 *
 * Only the listing is here, because that is all a member does with one. Creating and removing
 * a mailbox is provisioning, which belongs to the admin portal — the same reason shared
 * resources are managed there rather than in the app ordinary users live in.
 */

import { api } from './client.js';
import type { SharedResource } from './shared-resources.js';

/** An extra mailbox is a shared-resource row with an owner, so it carries the same shape. */
export type PersonalMailbox = SharedResource;

/** The extra mailboxes the signed-in user owns. Feeds the mailbox picker. */
export function listPersonalMailboxes(): Promise<PersonalMailbox[]> {
	return api.get<PersonalMailbox[]>('/personal-mailboxes');
}

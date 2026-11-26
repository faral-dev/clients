/**
 * Replacing the organization key, start to finish, and removing an administrator with it.
 *
 * An administrator keeps the organization key they were given: taking away their role does
 * not take away the key. So the server refuses to demote, suspend or remove an administrator
 * who holds a copy (`409`, code `rotation_required`) until the key was replaced by one they do
 * not get. `afterReplacingKeyWithout` does both steps as one action.
 */

import { getOrgRotationBundle, rotateOrgKey } from '$lib/api/org-key.js';
import { buildOrgRotation, type OrgRotationBundle } from './org-rotation.js';
import { certifyOrgKey, storeMailboxStatements, type OrgCertifyOutcome } from './org-certify.js';
import { rekeySharedResources, type RekeyOutcome } from './access.js';
import { orgOwnership } from '$lib/stores/org-ownership.svelte.js';

export interface OrgKeyReplaced {
	counts: { admins: number; members: number; resourceVersions: number };
	/** Whether this administrator's statement about the new key was stored. */
	certified: OrgCertifyOutcome;
	/** The shared mailboxes and calendars that got new keys, and those that did not. */
	rekeyed: RekeyOutcome;
	/** Mailboxes that kept their key and could not be confirmed again with the new one. */
	mailboxesUnconfirmed: number;
}

/**
 * Make a new organization key from a rotation bundle and put it in use: every escrowed key is
 * wrapped again, this administrator vouches for the new key, and every shared mailbox and
 * calendar gets a new key, because whoever held the old organization key could open theirs.
 *
 * An organization with a recovery phrase also gets a recovery copy of the new key, so the
 * phrase stays valid. When the ownership key that the server shows cannot be verified,
 * `buildOrgRotation` throws OwnershipKeyError and nothing is sent.
 *
 * `exclude` names the people (user ids) the bundle was made without. The server refuses a
 * copy for any of them.
 */
export async function replaceOrgKey(
	bundle: OrgRotationBundle,
	orgName: string,
	exclude: string[] = []
): Promise<OrgKeyReplaced> {
	const { payload, counts, mailboxStatements, mailboxStatementsLost } = await buildOrgRotation(
		bundle,
		orgName
	);
	await rotateOrgKey(exclude.length ? { ...payload, exclude } : payload);
	// The recovery copy moved with the key. What the portal shows about the recovery phrase
	// is read again; a reading that fails changes nothing here.
	void orgOwnership.refresh();
	// The key was made in this browser, so this is the moment to vouch for it.
	const certified = await certifyOrgKey(bundle.org_id, payload.public_key);
	const rekeyed = await rekeySharedResources(bundle.org_id);
	const done = new Set(rekeyed.replaced);
	// What was not re-keyed keeps its old key (a member's own extra mailbox always does). The
	// old key's statement is made again by the new organization key; one that cannot be made
	// or stored leaves that mailbox unconfirmed.
	const stored = await storeMailboxStatements(
		mailboxStatements.filter((s) => !done.has(s.resource_id))
	);
	const lost = new Set(mailboxStatementsLost.filter((id) => !done.has(id))).size;
	return { counts, certified, rekeyed, mailboxesUnconfirmed: stored.failed + lost };
}

/** Whether a failed member change means "replace the organization key without them first". */
export function needsKeyReplacement(err: unknown): boolean {
	return (
		typeof err === 'object' &&
		err !== null &&
		(err as { code?: unknown }).code === 'rotation_required'
	);
}

/**
 * Replace the organization key without one administrator, then make the change to them.
 *
 * If the change fails after the key was replaced, the key stays replaced: the person holds no
 * copy any more, so the change can simply be made again.
 */
export async function afterReplacingKeyWithout<T>(
	userId: string,
	orgName: string,
	change: () => Promise<T>
): Promise<{ replaced: OrgKeyReplaced; result: T }> {
	const bundle = await getOrgRotationBundle([userId]);
	const replaced = await replaceOrgKey(bundle, orgName, [userId]);
	return { replaced, result: await change() };
}

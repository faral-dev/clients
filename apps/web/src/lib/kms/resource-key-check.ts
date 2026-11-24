/**
 * The check a member runs on the key of a shared mailbox or calendar before using it.
 *
 * The private key arrives from the server, wrapped to the member. A server knows every
 * member's public key, so it could wrap a key of its own and serve that. The organization
 * signs a statement about each resource key (design: docs/designs/resource-key-check.md); a
 * key without one that verifies is refused. There is no fallback.
 *
 * Only the current key is checked: it is the one content is encrypted to. An older version is
 * used to read what was stored under it, and a key that is not the real one reads nothing.
 */

import type { ResourceKeyRef } from '@faral/keys/trust';
import { listMySharedResources, type SharedResource } from '$lib/api/shared-resources.js';
import { listPersonalMailboxes } from '$lib/api/personal-mailboxes.js';
import type { ResourceMemberKeyResponse } from './client.js';
import { checkResourceKey } from './key-trust.js';

// What a resource is: its organization, and for a mailbox its address. Read from the lists
// the app shows, so the address checked is the address the user sees.
let known: Promise<Map<string, SharedResource>> | null = null;

async function loadResources(): Promise<Map<string, SharedResource>> {
	const [shared, personal] = await Promise.all([
		listMySharedResources(),
		// Not every account may list personal mailboxes; then it has none.
		listPersonalMailboxes().catch(() => [])
	]);
	return new Map([...shared, ...personal].map((r) => [r.id, r]));
}

async function resourceById(resourceId: string): Promise<SharedResource | undefined> {
	let found = (
		await (known ??= loadResources().catch((err) => {
			known = null;
			throw err;
		}))
	).get(resourceId);
	if (!found) {
		// Granted since the lists were read: read them once more.
		known = loadResources().catch((err) => {
			known = null;
			throw err;
		});
		found = (await known).get(resourceId);
	}
	return found;
}

// Keys that passed, for this page's lifetime: resource, version and fingerprint.
const passed = new Set<string>();

/** Forget what was checked and what is known about resources (sign-out, tests). */
export function resetResourceKeyChecks(): void {
	passed.clear();
	known = null;
}

/**
 * Check the current private key of a resource against the organization's statement that KMS
 * served with it. Throws when the key must not be used; the trust notice then says why.
 */
export async function checkCurrentResourceKey(
	resourceId: string,
	type: 'mailbox' | 'calendar' | 'drive',
	row: ResourceMemberKeyResponse,
	privateKeyArmor: string
): Promise<void> {
	const { readPrivateKey } = await import('openpgp');
	const publicKey = (await readPrivateKey({ armoredKey: privateKeyArmor })).toPublic();
	const mark = `${resourceId}:${row.key_version}:${publicKey.getFingerprint()}`;
	if (passed.has(mark)) return;

	const resource = await resourceById(resourceId);
	if (!resource)
		throw new Error('This shared resource is not one of yours, so its key was not used.');
	let ref: ResourceKeyRef;
	if (type === 'mailbox') {
		if (!resource.address)
			throw new Error('This mailbox has no address, so its key could not be checked.');
		ref = { kind: 'mailbox', address: resource.address };
	} else if (type === 'calendar') {
		ref = { kind: 'calendar', resourceId };
	} else {
		throw new Error(
			'The key of this kind of shared resource cannot be checked, so it was not used.'
		);
	}
	await checkResourceKey(ref, publicKey.armor(), {
		org_id: resource.tenant_id,
		certification: row.certification ?? null,
		chain: row.chain
	});
	passed.add(mark);
}

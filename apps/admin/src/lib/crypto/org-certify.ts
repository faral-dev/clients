import { translate as faralTranslate } from '@faral/i18n';
/**
 * Vouching for the organization key (docs/designs/key-certification.md, phase 3).
 *
 * A member's Master key is encrypted to the organization key, so it is the key a server would
 * most want to replace with its own. An administrator therefore signs a statement with their
 * Master key: "this is the key of organization X". A member's client checks that statement,
 * against an administrator identity it has pinned, before it encrypts anything to the key.
 *
 * It is done only at the two moments this browser MADE the key: when the organization key is
 * created and when it is rotated. It is not done when an existing key is merely opened. The
 * administrator's stored copy of the organization key is an OpenPGP message to their public
 * key, which anyone who has that public key can produce; a copy the server planted would open
 * just as well, and vouching for it would vouch for the server's key.
 */

import type { PublishedKeys } from '@faral/keys/trust';
import { trustStoreOwnerOf } from '@faral/keys/trust-store';
import { api } from '$lib/api.js';
import type { PrivateKey } from 'openpgp';
import { loadOrgPrivateKey, type MailboxStatement } from './org-rotation.js';
import { vault } from './vault.svelte.js';

export type OrgCertifyOutcome =
	| { status: 'certified' }
	| { status: 'skipped'; reason: string }
	| { status: 'failed'; reason: string };

function toBase64(bytes: Uint8Array): string {
	let binary = '';
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary);
}

/**
 * Certify an organization key this browser just created or rotated to. `orgPublicKeyArmor` is
 * the public key that was generated here, not one fetched from the server. Never throws: the
 * key change already happened, and a missing certification is reported, not fatal.
 */
export async function certifyOrgKey(
	orgId: string,
	orgPublicKeyArmor: string
): Promise<OrgCertifyOutcome> {
	try {
		const master = vault.privateKey;
		if (!master) return { status: 'skipped', reason: faralTranslate('helper.1edddcce97806aca') };
		// The account's address, also when the key names it as `master+<address>`.
		const owner = trustStoreOwnerOf(master)?.address ?? '';
		if (!owner) return { status: 'skipped', reason: faralTranslate('helper.6f2c5e72858aef81') };

		// The identity is published once. If one is there, it must be this Master key.
		let published: PublishedKeys | null = null;
		try {
			published = await api.get<PublishedKeys>(
				`/kms/keys/certifications/${encodeURIComponent(owner)}`
			);
		} catch (err) {
			if ((err as { status?: number })?.status !== 404) throw err;
		}
		const masterPublic = master.toPublic();
		if (published) {
			const { readKey } = await import('openpgp');
			const theirs = await readKey({ armoredKey: published.master_public_key });
			if (theirs.getFingerprint() !== masterPublic.getFingerprint()) {
				return { status: 'failed', reason: faralTranslate('helper.17528bc58268b0c8') };
			}
		}

		const { certifyKey, CERT_PURPOSE } = await import('@faral/keys/certify');
		const certification = await certifyKey(master, {
			owner,
			purpose: CERT_PURPOSE.orgKey,
			ref: orgId,
			publicKeyArmor: orgPublicKeyArmor
		});
		await api.put('/kms/keys/certifications', {
			master_public_key: published ? '' : masterPublic.armor(),
			certifications: [
				{
					purpose: CERT_PURPOSE.orgKey,
					ref: orgId.toLowerCase(),
					certification: toBase64(certification)
				}
			]
		});
		return { status: 'certified' };
	} catch (err) {
		return {
			status: 'failed',
			reason: err instanceof Error ? err.message : faralTranslate('helper.ccd30d11d10f81fd')
		};
	}
}

/**
 * Vouch for the key of a mailbox or a shared calendar with the organization key, right after
 * this browser made that key (creating the resource, or replacing its key). A member gets the
 * private key from the server, and a sender gets a mailbox's public key from it; this
 * statement lets their apps tell the real key from one the server made.
 *
 * It needs the organization private key, so the administrator's keys must be unlocked. They
 * normally are: the portal receives them from sign-in. When they are not, nothing is asked,
 * and the key is not vouched for. Members' apps refuse a key that is not vouched for, so the
 * caller must tell the administrator. Never throws.
 */
export async function certifyMailboxKey(opts: {
	orgId: string;
	resourceId: string;
	/** A mailbox's address. Leave out for a shared calendar, which has none. */
	address?: string;
	/** The public key generated in this browser, not one fetched from the server. */
	publicKeyArmor: string;
	/** The organization private key, when the caller already holds it. */
	orgPrivateKey?: PrivateKey;
}): Promise<OrgCertifyOutcome> {
	try {
		if (!vault.unlocked)
			return { status: 'skipped', reason: faralTranslate('helper.4ceda9e07b926b72') };
		const orgKey = opts.orgPrivateKey ?? (await loadOrgPrivateKey(opts.orgId));
		const { certifyKey, CERT_PURPOSE } = await import('@faral/keys/certify');
		// A mailbox is named by its address. A calendar has none, so its statement is about
		// its resource id, under a purpose of its own.
		const certification = await certifyKey(orgKey, {
			owner: opts.orgId,
			purpose: opts.address ? CERT_PURPOSE.resourceKey : CERT_PURPOSE.calendarKey,
			ref: opts.address || opts.resourceId,
			publicKeyArmor: opts.publicKeyArmor
		});
		await api.put(
			`/admin/shared-resources/${encodeURIComponent(opts.resourceId)}/key-certification`,
			{
				certification: toBase64(certification)
			}
		);
		return { status: 'certified' };
	} catch (err) {
		return {
			status: 'failed',
			reason: err instanceof Error ? err.message : faralTranslate('helper.8e8eb59e5b49eb7f')
		};
	}
}

/**
 * Store the mailbox statements a rotation made with the new organization key. Returns how
 * many mailboxes are vouched for again and how many could not be stored. Never throws.
 *
 * The server keeps a statement only for a mailbox's current key, which is the one senders
 * receive. So for each mailbox only the statement about its newest key version is sent, and
 * every refusal counts as a failure. An earlier version sent every statement and ignored a
 * refusal with status 400 as "an older version"; that also hid a refused statement for the
 * current key, and a mailbox then lost its confirmation at a rotation without a word.
 */
export async function storeMailboxStatements(
	statements: MailboxStatement[]
): Promise<{ stored: number; failed: number }> {
	const newest = new Map<string, MailboxStatement>();
	for (const s of statements) {
		const held = newest.get(s.resource_id);
		if (!held || s.version > held.version) newest.set(s.resource_id, s);
	}
	let stored = 0;
	let failed = 0;
	for (const s of newest.values()) {
		try {
			await api.put(
				`/admin/shared-resources/${encodeURIComponent(s.resource_id)}/key-certification`,
				{ certification: s.certification }
			);
			stored++;
		} catch {
			failed++;
		}
	}
	return { stored, failed };
}

/**
 * A sentence for the administrator about whether a new mailbox key was vouched for. Empty
 * when it was (the normal case) and when there was nothing to vouch for.
 */
/**
 * What to tell the administrator when the key of a shared calendar was not signed. Members'
 * apps refuse a key the organization did not sign, so the calendar does not open for anyone
 * until its key is replaced with the administrator's keys unlocked.
 */
export function calendarKeyNote(outcome: OrgCertifyOutcome | null): string {
	if (outcome?.status === 'certified') return '';
	return ` Its key is not signed by your organization (${outcome?.reason ?? 'your organization could not be read'}), so members cannot open it. Unlock your keys and use "Replace key".`;
}

export function mailboxKeyNote(outcome: OrgCertifyOutcome | null): string {
	if (!outcome || outcome.status === 'certified') return '';
	return ` Its key is not signed by your organization yet (${outcome.reason}), so members cannot open it and people who write to it cannot check that they reach this mailbox. Unlock your keys and use "Replace key".`;
}

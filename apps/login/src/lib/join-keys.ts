/**
 * The key checks and statements of the join page.
 *
 * A joining member encrypts their Master key to the organization key the invite names. That
 * is the first contact with the organization, so the check here cannot be stronger than
 * "administrators vouch for this key, and I will remember who they are". From then on this
 * browser refuses a different administrator identity, and the mail app does the same.
 */

import { CERT_PURPOSE, certifyAccountKeys, type AccountCertifications } from '@faral/keys/certify';
import { createKeyTrust, KeyTrustError, nothingPublished } from '@faral/keys/trust';
import type { PublicInvite } from './api/srp.js';

export { KeyTrustError };
/**
 * The first owner's copy of the organization key, signed with their Master key. The admin
 * portal uses only a signed copy, and a signed copy names its organization. An invite that
 * names none can therefore not set up an organization: the page stops here.
 */
export async function firstOwnerOrgCopy(opts: {
	orgId: string | undefined;
	orgPrivateKeyArmor: string;
	email: string;
	master: { privateKeyArmor: string; publicKeyArmor: string };
	/** The copy is encrypted to the owner's Content key. */
	contentPublicKeyArmor: string;
}): Promise<string> {
	if (!opts.orgId) {
		throw new Error(
			'This invitation is incomplete, so your organization could not be set up. Ask for a new invitation.'
		);
	}
	const { sealOwnOrgAdminKey } = await import('@faral/keys/org-admin-key');
	return sealOwnOrgAdminKey({ ...opts, orgId: opts.orgId });
}

const trust = createKeyTrust({
	// The join page asks about no person's keys, only about the organization key, whose
	// certifications arrive with the invite.
	fetchPublished: nothingPublished,
	storage: () => localStorage
});

/** The invitation link names another organization key than the one the server gave. */
export class InviteKeyMismatchError extends Error {
	constructor() {
		super('The invitation link names another organization key than the one the server gave.');
		this.name = 'InviteKeyMismatchError';
	}
}

/** The invitation is for an organization with a key, and the link does not name that key. */
export class InviteLinkIncompleteError extends Error {
	constructor() {
		super('The invitation link does not name the key of the organization.');
		this.name = 'InviteLinkIncompleteError';
	}
}

/**
 * The fingerprint of the organization key that the invitation link carries, or null.
 *
 * The administrator's browser adds it to the link after `#`, from the organization key that
 * the administrator holds (the admin portal, `invite-link.ts`). A browser does not send that
 * part of an address to a server, so the server that hands out the invitation cannot have
 * chosen it. Only an invitation for an organization that has no key yet (its first owner)
 * has none.
 */
export function inviteLinkFingerprint(hash: string): string | null {
	const value = new URLSearchParams(hash.replace(/^#/, '')).get('org');
	return value && /^[0-9a-f]{40,64}$/i.test(value) ? value.toLowerCase() : null;
}

/**
 * Check the organization key of an invite before a Master key is encrypted to it. Resolves
 * with the administrators who vouch for it (none only when the invite carries no organization
 * key); throws KeyTrustError when the key must not be used, which includes a key that nobody
 * has certified.
 *
 * `expected` is the fingerprint from the invitation link. A new member has never seen this
 * organization, so the certifications alone prove nothing to them: a server could make an
 * organization key and an administrator to vouch for it. With the fingerprint, the key must
 * be the one the inviting administrator holds, or the registration stops. An invitation that
 * carries an organization key and a link with no fingerprint stops too.
 */
export async function checkInviteOrgKey(
	invite: PublicInvite,
	expected: string | null = null
): Promise<string[]> {
	if (expected) {
		if (!invite.org_public_key) throw new InviteKeyMismatchError();
		const { fingerprintOf } = await import('@faral/keys/certify');
		if ((await fingerprintOf(invite.org_public_key)) !== expected)
			throw new InviteKeyMismatchError();
	}
	if (!invite.org_public_key) return [];
	// The fingerprint is required. Without it the key would be accepted on the word of the
	// server alone, which is what the link is there to prevent.
	if (!expected) throw new InviteLinkIncompleteError();
	return (
		await trust.checkOrgKey(
			invite.org_id ?? '',
			invite.org_public_key,
			invite.org_key_certifications ?? []
		)
	).by;
}

/**
 * The identity and statements a new account sends with its registration: about
 * its Mail key, its Content key, and, for the first owner, the organization key that owner
 * just generated.
 */
export function newAccountCertifications(opts: {
	email: string;
	master: { privateKeyArmor: string; publicKeyArmor: string };
	mailPublicKeyArmor: string;
	contentPublicKeyArmor: string;
	/** Set only when this account generated the organization key in this browser. */
	newOrgKey?: { orgId: string; publicKeyArmor: string };
}): Promise<AccountCertifications> {
	return certifyAccountKeys({
		masterPrivateKeyArmor: opts.master.privateKeyArmor,
		masterPublicKeyArmor: opts.master.publicKeyArmor,
		owner: opts.email,
		keys: [
			{ purpose: CERT_PURPOSE.mailKey, ref: opts.email, publicKeyArmor: opts.mailPublicKeyArmor },
			{ purpose: CERT_PURPOSE.contentKey, ref: '', publicKeyArmor: opts.contentPublicKeyArmor },
			...(opts.newOrgKey
				? [
						{
							purpose: CERT_PURPOSE.orgKey,
							ref: opts.newOrgKey.orgId,
							publicKeyArmor: opts.newOrgKey.publicKeyArmor
						}
					]
				: [])
		]
	});
}

/**
 * The catalog key for a refusal of the registration that the server names in fixed words, or
 * null for any other failure. The page shows the translated sentence, not the server's words.
 */
export function registrationErrorKey(error: unknown): 'join.mailServiceNotReady' | null {
	if (error instanceof Error && error.message === 'mail service is not ready') {
		return 'join.mailServiceNotReady';
	}
	return null;
}

/**
 * The fingerprint of the organization key in an invitation link.
 *
 * A person who joins has never seen the organization, so nothing in the server's answer
 * proves to them which key is the organization's: a server could make a key and an
 * administrator to vouch for it. The inviting administrator's browser therefore puts the
 * fingerprint of the key it holds in the link, after `#`. A browser does not send that part
 * to a server. The join page refuses a key with another fingerprint
 * (`apps/login/src/lib/join-keys.ts`).
 *
 * The fingerprint comes from the organization private key that this administrator opened,
 * never from a public key that the server names.
 */
import { loadOrgPrivateKey } from './org-rotation.js';

/** The fingerprint of the organization key this browser holds, or null when it holds none. */
export async function orgKeyFingerprint(orgId: string | undefined): Promise<string | null> {
	if (!orgId) return null;
	try {
		return (await loadOrgPrivateKey(orgId)).toPublic().getFingerprint().toLowerCase();
	} catch {
		// The keys are locked, or this organization has no key yet (its first owner makes it).
		return null;
	}
}

/** The link with the fingerprint after `#`; the link as it is when there is none. */
export function inviteLink(link: string, fingerprint: string | null): string {
	if (!fingerprint || !link) return link;
	return `${link.split('#')[0]}#org=${fingerprint}`;
}

import { translate as faralTranslate } from '@faral/i18n';
/**
 * Escrow: adding your own Master key to your organization's key when it is missing.
 *
 * A member of a Family or Business tenant has their Master private key wrapped to the org
 * public key, so an administrator can recover their account. Registration writes that row —
 * which is no help to anyone who was already a member when the org key was created. An
 * organization that predates the key hierarchy, or a personal tenant upgraded to family, ends
 * up with members whose accounts cannot be recovered. Only this browser can fix it: the escrow
 * blob is the Master PRIVATE key, and nowhere else holds it.
 *
 * It is never done without asking. Everything that decides it comes from the server: whether
 * this account is in an organization at all, and which public key that organization has. A
 * server that could trigger the upload by itself could name a key of its own for any account —
 * a personal one included — and receive that account's Master key. So the app finds out whether
 * an escrow is pending (`findPendingEscrow`), shows the user whose key it is and its
 * fingerprint, and uploads only on their confirmation (`escrowMasterKey`).
 *
 * The confirmed key is remembered. If the server later names a different key for the same
 * organization, that is reported as a change rather than offered as a fresh question.
 */

import { authFetch } from '$lib/api/client.js';
import { vault } from '$lib/vault/vault.svelte.js';
import * as kmsClient from './client.js';
import { encodeVaultPayload } from '@faral/keys/account';
import { checkOrgKey, KeyTrustError } from './key-trust.js';
import { trustStorage, trustStoreReady } from './trust-store.js';

/** An escrow this member has not made yet, to put in front of them. */
export interface PendingEscrow {
	tenantId: string;
	orgPublicKeyArmor: string;
	/** Upper-case hex fingerprint of the organization key the server named. */
	fingerprint: string;
	/** The fingerprint confirmed earlier on this device, when it differs from this one. */
	changedFrom?: string;
	/** Administrators whose certification of this key was verified. Empty when nobody certified it. */
	certifiedBy: string[];
	/**
	 * Set when the key must not be used: it comes with certifications that do not verify, or
	 * without the certification it had before. The escrow is then not offered, only reported.
	 */
	refused?: string;
}

const PIN_PREFIX = 'faral:org-key-pin:';

// The pin goes through the trust store, so it is kept in the account as well as in this
// browser (trust-store.ts).
function readPin(tenantId: string): string | null {
	try {
		return trustStorage().getItem(PIN_PREFIX + tenantId);
	} catch {
		return null;
	}
}

function writePin(tenantId: string, fingerprint: string) {
	try {
		trustStorage().setItem(PIN_PREFIX + tenantId, fingerprint);
	} catch {
		// Storage is unavailable: the next escrow question simply has nothing to compare with.
	}
}

function uint8ToBase64(bytes: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
	return btoa(binary);
}

/** A fingerprint in groups of four, the way people compare them. */
export function formatFingerprint(fingerprint: string): string {
	return fingerprint.toUpperCase().replace(/(.{4})(?=.)/g, '$1 ');
}

/**
 * Find out whether this member's organization has a key and the member has no escrow row.
 * Uploads nothing. Best-effort: it runs on every unlock, usually finds nothing to do, and must
 * never block somebody from reading their mail, so every failure is "nothing pending".
 */
export async function findPendingEscrow(opts: {
	tenantId?: string | null;
	tenantType?: string | null;
}): Promise<PendingEscrow | null> {
	const isOrg = opts.tenantType === 'organization' || opts.tenantType === 'family';
	if (!isOrg || !opts.tenantId) return null;
	if (!vault.privateKey) return null;

	// KMS's member-facing route proves membership by HOLDING a key row, so a 200 here means
	// there is already one — nothing to do. Any failure means "maybe not", and the
	// tenant-scoped read below settles it.
	try {
		const { public_key_armor } = await kmsClient.fetchOrgPublicKey(opts.tenantId);
		if (public_key_armor) return null;
	} catch {
		// Fall through: either the org has no key, or this member has no row.
	}

	try {
		const resp = await authFetch('/api/org/public-key');
		if (!resp.ok) return null; // the organization genuinely has no key yet
		const orgPublicKeyArmor: string = (await resp.json()).public_key_armor ?? '';
		if (!orgPublicKeyArmor) return null;

		const { readKey } = await import('openpgp');
		const fingerprint = (await readKey({ armoredKey: orgPublicKeyArmor }))
			.getFingerprint()
			.toUpperCase();
		await trustStoreReady();
		const pinned = readPin(opts.tenantId);

		// Who vouches for this key. A key an administrator the member knows has certified is
		// what a rotation looks like; one that fails the check is what a substitution looks like.
		let certifiedBy: string[] = [];
		let refused: string | undefined;
		try {
			// Resolves only for a key an administrator certified; any other key is refused.
			certifiedBy = (await checkOrgKey(opts.tenantId, orgPublicKeyArmor)).by;
		} catch (err) {
			refused =
				err instanceof KeyTrustError ? err.message : faralTranslate('helper.a9d74d4c1999d8f2');
		}
		return {
			tenantId: opts.tenantId,
			orgPublicKeyArmor,
			fingerprint,
			certifiedBy,
			...(refused ? { refused } : {}),
			...(pinned && pinned !== fingerprint ? { changedFrom: pinned } : {})
		};
	} catch {
		return null;
	}
}

/**
 * Wrap the Master private key to the organization key the user just confirmed, upload it, and
 * remember that key. Returns whether the row was written.
 *
 * The key is taken from `pending` — the one whose fingerprint was shown — and not fetched
 * again, so what is encrypted to is what was confirmed.
 */
export async function escrowMasterKey(pending: PendingEscrow): Promise<boolean> {
	const masterKey = vault.privateKey;
	const root = vault.rootSecret;
	if (!masterKey || !root) return false;
	if (pending.refused) return false; // never encrypt a Master key to a key that failed the check
	if (pending.certifiedBy.length === 0) return false; // nor to one that nobody certified

	try {
		const { createMessage, encrypt, readKey } = await import('openpgp');
		const orgKey = await readKey({ armoredKey: pending.orgPublicKeyArmor });
		if (orgKey.getFingerprint().toUpperCase() !== pending.fingerprint) return false;

		const wrapped = (await encrypt({
			// What recovery needs: the Master key and the account root.
			message: await createMessage({
				text: encodeVaultPayload({ format: 2, masterArmor: masterKey.armor(), root })
			}),
			encryptionKeys: orgKey,
			format: 'binary'
		})) as Uint8Array;

		const resp = await authFetch('/api/org/escrow-my-key', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ org_encrypted_private_key: uint8ToBase64(wrapped) })
		});
		if (!resp.ok) return false;
		writePin(pending.tenantId, pending.fingerprint);
		return true;
	} catch {
		return false;
	}
}

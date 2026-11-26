/**
 * Org key rotation (shared-resources Phase 6 / e2ee Step 12b).
 *
 * An admin who leaves keeps whatever copy of the org private key they had — a database row is
 * not a memory wipe. The remedy is a new org keypair they were never given, with everything
 * escrowed to the old one re-wrapped to the new one: every member's Master private key, and
 * every shared-resource key version.
 *
 * All of that happens here, in the rotating owner's browser, because only it can hold the old
 * org private key in the clear. That does mean every member's Master key passes through this
 * code during a rotation — which is inherent to escrow (an org admin can already recover any
 * account) but is why rotation is owner-only and why nothing is kept after the call returns.
 */

import type { PrivateKey } from 'openpgp';
import { api } from '$lib/api.js';
import { kmsPaths, vault } from './vault.svelte.js';
import { checkOwnershipKey, checkWrappingTargets, identityOf } from './key-trust.js';
import { trustStoreOwnerOf } from '@faral/keys/trust-store';

/** The caller's copy of the org private key, encrypted to their Content key. */
async function fetchOrgAdminKey(orgId: string): Promise<{
	encrypted_org_private_key: string;
	wrapping_key_type?: string;
}> {
	return api.get(kmsPaths.orgAdminKey(orgId));
}

export interface OrgAdminTarget {
	user_id: string;
	email: string;
	role: string;
	wrapping_public_key: string;
}

export interface OrgEscrowBlob {
	user_id: string;
	org_encrypted_private_key: string;
}

export interface OrgResourceBlob {
	resource_id: string;
	version: number;
	org_encrypted_private_key: string;
	/**
	 * In a rotation bundle only: this version's public key and the organization's statement
	 * about it, when it has one. The statement is signed by the key being replaced.
	 */
	public_key?: string;
	certification?: string;
}

/** A mailbox key statement made again with a new organization key. */
export interface MailboxStatement {
	resource_id: string;
	version: number;
	certification: string;
}

/**
 * The ownership key of an organization that has a recovery phrase, as the bundle carries it.
 * Every value is public. The server names it, so it is checked before it is used
 * (`checkOwnershipKey`).
 */
export interface OrgOwnershipKey {
	/** The ownership public key, armored. */
	public_key: string;
	/** The owner's statement about that key, base64. */
	statement: string;
	/** The address of the owner who made the phrase. */
	created_by: string;
	/** The version of the ownership key. */
	version: number;
}

/** The recovery copy of a new organization key: encrypted to the ownership key. */
export interface OrgOwnershipCopy {
	/** The version of the ownership key that the copy is encrypted to. */
	ownership_key_version: number;
	encrypted_org_private_key: string;
}

export interface OrgRotationBundle {
	org_id: string;
	public_key: string;
	rotation_count: number;
	current_admins: {
		user_id: string;
		encrypted_org_private_key: string;
		wrapping_key_type: string;
	}[];
	recovery_keys: OrgEscrowBlob[];
	resource_keys: OrgResourceBlob[];
	new_admins: OrgAdminTarget[];
	/** Only when the organization has a recovery phrase. */
	ownership?: OrgOwnershipKey | null;
}

export interface OrgRotationPayload {
	public_key: string;
	rotation_count: number;
	admins: { email: string; encrypted_org_private_key: string }[];
	recovery_keys: OrgEscrowBlob[];
	resource_keys: OrgResourceBlob[];
	/** User ids that get no copy of the new key: administrators about to be removed. */
	exclude?: string[];
	/**
	 * Only for an organization with a recovery phrase: the new key for the ownership key, so
	 * the phrase stays valid. The server refuses the replacement without it.
	 */
	ownership_copy?: OrgOwnershipCopy;
}

function uint8ToBase64(data: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < data.length; i++) binary += String.fromCharCode(data[i]);
	return btoa(binary);
}

function base64ToUint8(b64: string): Uint8Array {
	const binary = atob(b64);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
	return out;
}

/** PGP-encrypt an armored private key to a public key, returning base64. */
async function wrapTo(publicKeyArmor: string, privateKeyArmor: string): Promise<string> {
	const { createMessage, encrypt, readKey } = await import('openpgp');
	const wrapped = (await encrypt({
		message: await createMessage({ text: privateKeyArmor }),
		encryptionKeys: await readKey({ armoredKey: publicKeyArmor }),
		format: 'binary'
	})) as Uint8Array;
	return uint8ToBase64(wrapped);
}

/**
 * Proof before commit. A rotation replaces every
 * copy that the old organization key could open. A copy that does not open with the new key
 * is a member or a mailbox that can no longer be recovered, and the rotation deletes the old
 * copies. So every new copy is opened again in this browser before anything is sent, and
 * the rotation stops at the first one that does not give back what went in.
 */
function notProven(): Error {
	return new Error(
		'The new organization key could not be checked, so nothing was changed. Try again; if this keeps happening, contact support.'
	);
}

/** wrapTo, and then opened again with the private key of the recipient, which is in hand. */
async function wrapProven(
	publicKeyArmor: string,
	privateKey: PrivateKey,
	plaintext: string
): Promise<string> {
	const blob = await wrapTo(publicKeyArmor, plaintext);
	let again: string | null = null;
	try {
		again = await unwrapWith(privateKey, blob);
	} catch {
		// Reported below.
	}
	if (again !== plaintext) throw notProven();
	return blob;
}

/**
 * Check an administrator's new copy of the organization key. This administrator's own copy is
 * opened with their own key and must hold the new key, signed. A copy for somebody else
 * cannot be opened here; it must name that person's key as its only recipient.
 */
async function proveAdminCopy(
	orgId: string,
	copy: string,
	orgPrivateKeyArmor: string,
	recipient: { email: string; publicKeyArmor: string },
	masterKey: PrivateKey,
	ownKeys: PrivateKey[]
): Promise<void> {
	const blob = base64ToUint8(copy);
	try {
		if (recipient.email.trim().toLowerCase() !== emailOf(masterKey)) {
			const { isEncryptedTo } = await import('@faral/keys/post-quantum');
			if (!(await isEncryptedTo(blob, recipient.publicKeyArmor))) throw notProven();
			return;
		}
		const { openOrgAdminKey } = await import('@faral/keys/org-admin-key');
		let opened: Awaited<ReturnType<typeof openOrgAdminKey>> | null = null;
		for (const decryptionKey of ownKeys) {
			try {
				opened = await openOrgAdminKey({
					blob,
					decryptionKey,
					orgId,
					me: emailOf(masterKey),
					ownMasterPublicKey: masterKey.toPublic(),
					makerIdentity: async () => null
				});
				break;
			} catch {
				// Not the key this copy was made for; the next one is tried.
			}
		}
		if (!opened || opened.privateKeyArmor !== orgPrivateKeyArmor) throw notProven();
	} catch {
		throw notProven();
	}
}

const ARMOR_HEADER = '-----BEGIN PGP MESSAGE-----';

/**
 * Unwrap a base64 PGP blob with a private key, returning the armored key inside.
 *
 * The org escrow holds blobs in two encodings. This portal and the web app write a binary
 * message; onboarding (the login join page and the system-admin user form) writes through
 * @faral/keys `encryptChildKey`, which produces ASCII armor. Both are base64 on the wire, and
 * both are live: an owner's first copy of the org key and every Master key escrowed at signup
 * are armored. Reading only one of them locks those owners out of the org key and makes every
 * rotation fail on the first member who joined through an invite.
 */
async function unwrapWith(key: PrivateKey, blob: string): Promise<string> {
	const { readMessage, decrypt } = await import('openpgp');
	const bytes = base64ToUint8(blob);
	const head = new TextDecoder().decode(bytes.subarray(0, ARMOR_HEADER.length));
	const message =
		head === ARMOR_HEADER
			? await readMessage({ armoredMessage: new TextDecoder().decode(bytes) })
			: await readMessage({ binaryMessage: bytes });
	const result = await decrypt({
		message,
		decryptionKeys: key,
		format: 'utf8'
	});
	return typeof result.data === 'string'
		? result.data
		: new TextDecoder().decode(result.data as Uint8Array);
}

/**
 * Recover the caller's copy of the *current* org private key. Every copy is encrypted to the
 * administrator's Content key and signed by its maker.
 */
export async function loadOrgPrivateKey(orgId: string): Promise<PrivateKey> {
	const { encrypted_org_private_key, wrapping_key_type } = await fetchOrgAdminKey(orgId);
	if (!encrypted_org_private_key) {
		throw new Error('You do not hold this organization’s key');
	}
	// A copy that is encrypted to another key than the Content key is one no writer makes.
	if (wrapping_key_type && wrapping_key_type !== 'content') {
		throw new Error(
			'The stored copy of the organization key is in a form that Faral no longer reads. Ask the owner or another administrator to replace the organization key.'
		);
	}

	const masterKey = vault.privateKey;
	if (!masterKey) {
		throw new Error('Unlock your keys to use the organization key');
	}
	const unwrapKey = await vault.ensureContentKey();

	// A copy is an encrypted message, and anyone holding this administrator's public key can
	// make one, the server included. Copies are therefore signed by their maker and name the
	// organization and the recipient (@faral/keys/org-admin-key). Only a signed copy is used:
	// one with no signature, or one whose maker has published no identity to check the
	// signature against, is refused (OrgAdminKeyError), whatever this browser has seen before.
	const { openOrgAdminKey } = await import('@faral/keys/org-admin-key');
	const opened = await openOrgAdminKey({
		blob: base64ToUint8(encrypted_org_private_key),
		decryptionKey: unwrapKey,
		orgId,
		me: emailOf(masterKey),
		ownMasterPublicKey: masterKey.toPublic(),
		makerIdentity: identityOf
	});

	const { readPrivateKey } = await import('openpgp');
	return readPrivateKey({ armoredKey: opened.privateKeyArmor });
}

/**
 * The account a Master key belongs to. A key made with the account names it as
 * `master+<address>`; an older one names the address itself. Reading the first user ID as it
 * stands gave `master+…` for every account made today, and this portal then refused its own
 * copy of the organization key as "made for another administrator".
 */
function emailOf(masterKey: PrivateKey): string {
	return trustStoreOwnerOf(masterKey)?.address ?? '';
}

/** A signed copy of an organization private key for one administrator, as base64. */
async function sealFor(
	orgId: string,
	orgPrivateKeyArmor: string,
	recipient: { email: string; publicKeyArmor: string },
	masterKey: PrivateKey
): Promise<string> {
	const { sealOrgAdminKey } = await import('@faral/keys/org-admin-key');
	return uint8ToBase64(
		await sealOrgAdminKey({
			orgId,
			orgPrivateKeyArmor,
			recipientEmail: recipient.email,
			recipientPublicKeyArmor: recipient.publicKeyArmor,
			makerEmail: emailOf(masterKey),
			makerMasterKey: masterKey
		})
	);
}

export interface RotationResult {
	payload: OrgRotationPayload;
	/** What was re-wrapped, for the confirmation the operator sees. */
	counts: { admins: number; members: number; resourceVersions: number };
	/**
	 * Statements about mailbox keys, signed with the new organization key. Each replaces a
	 * statement the old organization key had made and that still verified. They are stored
	 * after the server has accepted the rotation (org-certify.ts storeMailboxStatements):
	 * without them, senders would find a mailbox they knew as vouched for suddenly not.
	 */
	mailboxStatements: MailboxStatement[];
	/** The mailboxes (resource ids) whose statement could not be made again; see buildOrgRotation. */
	mailboxStatementsLost: string[];
}

/**
 * Build a complete rotation: a new org keypair, wrapped to each admin who should keep access,
 * plus every escrow blob moved from the old key to the new one.
 *
 * Every blob in the bundle is re-wrapped — there is no partial rotation. A member left behind
 * would lose admin recovery, and a resource version left behind would be openable only with
 * the key the departing admin kept; both stay silent until the day someone needs them.
 */
export async function buildOrgRotation(
	bundle: OrgRotationBundle,
	orgName: string
): Promise<RotationResult> {
	if (bundle.new_admins.length === 0) {
		throw new Error('A rotation must leave at least one administrator holding the key');
	}

	const oldOrgKey = await loadOrgPrivateKey(bundle.org_id);
	const masterKey = vault.privateKey;
	if (!masterKey) throw new Error('Unlock your keys to replace the organization key');

	// An organization with a recovery phrase: the new key is also encrypted to the ownership
	// key. The server names that key, so it is checked first, before a new organization key
	// exists: the owner's statement about it, and that the owner is the one this account
	// remembers. A refusal (OwnershipKeyError) stops here, and nothing is made or sent.
	const ownership = bundle.ownership ?? null;
	if (ownership) await checkOwnershipKey(bundle.org_id, ownership);

	// ML-KEM-768 with X25519 only: what is escrowed to this key is stored for years.
	const { generateOrgKeyPair } = await import('@faral/keys');
	const made = await generateOrgKeyPair(orgName, `org+${bundle.org_id}@faral.local`);
	const fresh = { publicKey: made.publicKeyArmor, privateKey: made.privateKeyArmor };
	const { readPrivateKey } = await import('openpgp');
	const freshPrivate = await readPrivateKey({ armoredKey: fresh.privateKey });

	// The new organization key opens every member's Master key. Each administrator's key it is
	// wrapped to must be one that administrator certified, if they have published an identity.
	await checkWrappingTargets(bundle.new_admins);

	// This administrator's own new copy is made for their Content key, as every copy is.
	const ownKeys: PrivateKey[] = [await vault.ensureContentKey()];
	// One at a time, as the copies below: each is made and then checked before the next.
	const admins: { email: string; encrypted_org_private_key: string }[] = [];
	for (const adm of bundle.new_admins) {
		const recipient = { email: adm.email, publicKeyArmor: adm.wrapping_public_key };
		// Signed by this owner, so each administrator can tell the copy from one the
		// server made.
		const copy = await sealFor(bundle.org_id, fresh.privateKey, recipient, masterKey);
		await proveAdminCopy(bundle.org_id, copy, fresh.privateKey, recipient, masterKey, ownKeys);
		admins.push({ email: adm.email, encrypted_org_private_key: copy });
	}
	// The administrator who replaces the key must be able to open the new one. A rotation
	// that leaves them without a copy would lock the organization out of its own key.
	if (!bundle.new_admins.some((adm) => adm.email.trim().toLowerCase() === emailOf(masterKey)))
		throw notProven();

	// The recovery copy: the new key in the same signed envelope, for the ownership key that
	// was checked above. This browser cannot open it, so the proof is that the ownership key
	// is its only recipient.
	let ownership_copy: OrgOwnershipCopy | undefined;
	if (ownership) {
		const { sealRecoveryCopy } = await import('@faral/keys/ownership');
		const { proveRecoveryCopyRecipient } = await import('@faral/keys/prove');
		const copy = await sealRecoveryCopy({
			orgId: bundle.org_id,
			orgPrivateKeyArmor: fresh.privateKey,
			ownershipPublicKeyArmor: ownership.public_key,
			makerEmail: emailOf(masterKey),
			makerMasterKey: masterKey
		});
		try {
			await proveRecoveryCopyRecipient(copy, ownership.public_key);
		} catch {
			throw notProven();
		}
		ownership_copy = {
			ownership_key_version: ownership.version,
			encrypted_org_private_key: uint8ToBase64(copy)
		};
	}

	// Members' Master keys: unwrap with the old org key, wrap to the new one. Sequential on
	// purpose — a browser re-wrapping a large org in parallel is a good way to be killed by
	// the tab's memory limit mid-rotation.
	const recovery_keys: OrgEscrowBlob[] = [];
	for (const blob of bundle.recovery_keys) {
		const masterKey = await unwrapWith(oldOrgKey, blob.org_encrypted_private_key);
		recovery_keys.push({
			user_id: blob.user_id,
			org_encrypted_private_key: await wrapProven(fresh.publicKey, freshPrivate, masterKey)
		});
	}

	// Shared-resource key versions, same move.
	const resource_keys: OrgResourceBlob[] = [];
	const mailboxStatements: MailboxStatement[] = [];
	// Mailbox key versions that carry a statement which could not be made again. They lose
	// their confirmation with this rotation, and the administrator must hear that.
	const mailboxStatementsLost: string[] = [];
	const { certifyKey, openCertification, fingerprintOf, CERT_PURPOSE } =
		await import('@faral/keys/certify');
	const oldOrgPublic = oldOrgKey.toPublic();
	for (const blob of bundle.resource_keys) {
		const resourceKey = await unwrapWith(oldOrgKey, blob.org_encrypted_private_key);
		resource_keys.push({
			resource_id: blob.resource_id,
			version: blob.version,
			org_encrypted_private_key: await wrapProven(fresh.publicKey, freshPrivate, resourceKey)
		});

		// A mailbox key the old organization key vouched for is vouched for again by the new
		// one. Only a statement that verifies is carried over: this browser did not make the
		// mailbox key, so it does not vouch for one the old key had not.
		if (!blob.certification || !blob.public_key) continue;
		try {
			const statement = await openCertification(base64ToUint8(blob.certification), oldOrgPublic);
			// A mailbox statement or a calendar statement: both are the organization's, and
			// both are signed again with the new key, with the purpose and the reference
			// (the address, or the calendar's id) they had.
			if (
				(statement.purpose !== CERT_PURPOSE.resourceKey &&
					statement.purpose !== CERT_PURPOSE.calendarKey) ||
				statement.owner !== bundle.org_id.toLowerCase() ||
				statement.fingerprint !== (await fingerprintOf(blob.public_key))
			) {
				mailboxStatementsLost.push(blob.resource_id);
				continue;
			}
			mailboxStatements.push({
				resource_id: blob.resource_id,
				version: blob.version,
				certification: uint8ToBase64(
					await certifyKey(freshPrivate, {
						owner: bundle.org_id,
						purpose: statement.purpose,
						ref: statement.ref,
						publicKeyArmor: blob.public_key
					})
				)
			});
		} catch {
			// Not a statement by the organization key that is being replaced: this browser
			// cannot vouch for that mailbox key, so the statement is not carried over.
			mailboxStatementsLost.push(blob.resource_id);
		}
	}

	return {
		payload: {
			public_key: fresh.publicKey,
			// Sent back unchanged: the server refuses the rotation if the org key moved while
			// this was being built.
			rotation_count: bundle.rotation_count,
			admins,
			recovery_keys,
			resource_keys,
			// No field at all for an organization without a recovery phrase.
			...(ownership_copy ? { ownership_copy } : {})
		},
		counts: {
			admins: admins.length,
			members: recovery_keys.length,
			resourceVersions: resource_keys.length
		},
		mailboxStatements,
		mailboxStatementsLost
	};
}

/** Who holds the org key today but would not after this rotation. */
export function departingKeyHolders(bundle: OrgRotationBundle): string[] {
	const keeping = new Set(bundle.new_admins.map((a) => a.email.toLowerCase()));
	return bundle.current_admins
		.map((a) => a.user_id.toLowerCase())
		.filter((email) => !keeping.has(email));
}

/**
 * Build an organization's FIRST keypair, for a tenant that has none.
 *
 * Only the owner's browser can do this. The org private key is wrapped to their Content public
 * key so they hold it, and their Master private key is wrapped to the new org public key so
 * the organization can recover them — which is the point of the key, and is also a real
 * change in what their account is exposed to. The caller is expected to have said so before
 * getting here.
 *
 * Only the owner is escrowed: nobody else's Master private key exists in this browser. Other
 * members add their own escrow row the next time they sign in.
 */
export async function buildInitialOrgKey(
	orgId: string,
	orgName: string
): Promise<{
	public_key: string;
	encrypted_org_private_key: string;
	org_encrypted_private_key: string;
}> {
	const masterKey = vault.privateKey;
	if (!masterKey) {
		throw new Error('Unlock your keys to create the organization key');
	}

	const { generateOrgKeyPair } = await import('@faral/keys');
	const made = await generateOrgKeyPair(orgName, `org+${orgId}@faral.local`);
	const fresh = { publicKey: made.publicKeyArmor, privateKey: made.privateKeyArmor };

	// Proof before commit: the owner's copy must open with the owner's key and hold the new
	// key, and the escrow copy must open with the new key, before either is sent.
	const { readPrivateKey } = await import('openpgp');
	// The owner's copy of the org key: encrypted to the owner's Content key, as every
	// administrator's copy is, and signed by the owner's Master key.
	const contentKey = await vault.ensureContentKey();
	const owner = { email: emailOf(masterKey), publicKeyArmor: contentKey.toPublic().armor() };
	const ownCopy = await sealFor(orgId, fresh.privateKey, owner, masterKey);
	await proveAdminCopy(orgId, ownCopy, fresh.privateKey, owner, masterKey, [contentKey]);

	return {
		public_key: fresh.publicKey,
		encrypted_org_private_key: ownCopy,
		// The owner's escrow copy, so the org key can recover them: the Master key and the
		// account root.
		org_encrypted_private_key: await wrapProven(
			fresh.publicKey,
			await readPrivateKey({ armoredKey: fresh.privateKey }),
			await vault.recoveryPayload()
		)
	};
}

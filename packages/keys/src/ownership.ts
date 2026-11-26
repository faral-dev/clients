/**
 * The organization recovery phrase.
 *
 * The owner of an organization makes a phrase of 24 words. The phrase opens the ownership
 * key: an OpenPGP key pair of the same kind as the organization key. A copy of the
 * organization private key, encrypted to the ownership key, is stored with it. So the phrase
 * gives the organization key, and it stays valid when the organization key is replaced.
 *
 * What the browser makes, and what it sends (the kit):
 *
 *   phrase key          = deriveRecoveryKeys(phrase, salt, parameters): a wrap key and a proof
 *   wrapped_private_key = wrap(wrap key, ownership private key armor)   key format 2, purpose
 *                         `ownership-key`, owner = the owner's address, ref = the organization id
 *   statement           = the owner's Master key signs for the ownership public key
 *                         (purpose `org-ownership-key`, ref = the organization id)
 *   recovery_copy       = the organization private key, encrypted to the ownership key and
 *                         signed by the owner's Master key (the envelope of org-admin-key.ts)
 *   params.auth_hash    = SHA-256(proof)
 *
 * The phrase, the wrap key, the proof and the ownership private key never leave the browser
 * in the clear. The server keeps the hash of the proof and answers yes or no to a proof.
 */

import type * as openpgp from 'openpgp';
import { deriveRecoveryKeys, recoveryParamsForUpload } from './account.js';
import { CERT_PURPOSE, certifyKey } from './certify.js';
import {
	openOrgAdminKey,
	OrgAdminKeyError,
	ownershipKeyRecipient,
	sealOrgAdminKey
} from './org-admin-key.js';
import {
	defaultKeyParams,
	generateSalt,
	keyParamsWithFloor,
	type KeyParams
} from './passphrase.js';
import { generatePostQuantumKeyPair, isFaralOnlyKey } from './post-quantum.js';
import { detectPhraseFormat, generateRecoveryPhrase } from './recovery.js';
import { fromBase64, toBase64 } from './utils.js';
import { unwrap, wrap, WRAP_PURPOSE, type WrapContext } from './wrap.js';

/** What the browser sends to store or renew the phrase. Binary values are base64. */
export interface OwnershipKitUpload {
	/** The ownership public key, armored. */
	public_key: string;
	/** The owner's statement about the ownership key. */
	statement: string;
	/** The ownership private key, wrapped under the phrase key. */
	wrapped_private_key: string;
	salt: string;
	/** The parameters of the phrase key, with the hash of the proof as `auth_hash`. */
	params: KeyParams & { auth_hash: string };
	/** The organization private key, encrypted to the ownership key. */
	recovery_copy: string;
	/** The version of the organization key that the recovery copy holds. */
	org_key_version: number;
}

export interface OwnershipKit {
	/** The 24 words. Shown once, never stored and never sent. */
	phrase: string;
	upload: OwnershipKitUpload;
}

const lower = (s: string) => s.trim().toLowerCase();

/** What the wrapped ownership private key is bound to. */
export function ownershipWrapContext(ownerEmail: string, orgId: string): WrapContext {
	return { purpose: WRAP_PURPOSE.ownershipKey, owner: lower(ownerEmail), ref: lower(orgId) };
}

/** A typed phrase in the form the phrase key is derived from: lower case, single spaces. */
export function normalizeOwnershipPhrase(typed: string): string {
	return typed.trim().toLowerCase().split(/\s+/).filter(Boolean).join(' ');
}

/** True when the text is a phrase of 24 words from the word list, with a correct checksum. */
export function isOwnershipPhrase(typed: string): boolean {
	return detectPhraseFormat(normalizeOwnershipPhrase(typed)) === 'bip39-24';
}

/**
 * Make a new phrase, a new ownership key, and everything the server stores for them. Nothing
 * is sent here. The caller proves the kit (`proveOwnershipKit` in prove.ts) and shows the
 * phrase before it uploads.
 */
export async function makeOwnershipKit(o: {
	orgId: string;
	/** The name in the user ID of the ownership key, as for the organization key. */
	orgName: string;
	/** The owner's sign-in address. */
	ownerEmail: string;
	ownerMasterKey: openpgp.PrivateKey;
	/** The organization private key that is in use now, armored. */
	orgPrivateKeyArmor: string;
	/** The version of that key (its replacement count). */
	orgKeyVersion: number;
}): Promise<OwnershipKit> {
	const orgId = lower(o.orgId);
	const owner = lower(o.ownerEmail);
	if (!orgId || !owner) throw new Error('An ownership key needs an organization and an owner');

	const phrase = generateRecoveryPhrase();
	const salt = generateSalt();
	const params = defaultKeyParams();
	const { wrapKey, auth } = await deriveRecoveryKeys(phrase, salt, params);

	// The same kind of key as the organization key, with a user ID of the same form.
	const key = await generatePostQuantumKeyPair(o.orgName, `ownership+${orgId}@faral.local`);

	const statement = await certifyKey(o.ownerMasterKey, {
		owner,
		purpose: CERT_PURPOSE.orgOwnershipKey,
		ref: orgId,
		publicKeyArmor: key.publicKeyArmor
	});
	const wrapped = await wrap(
		wrapKey,
		new TextEncoder().encode(key.privateKeyArmor),
		ownershipWrapContext(owner, orgId)
	);
	const copy = await sealRecoveryCopy({
		orgId,
		orgPrivateKeyArmor: o.orgPrivateKeyArmor,
		ownershipPublicKeyArmor: key.publicKeyArmor,
		makerEmail: owner,
		makerMasterKey: o.ownerMasterKey
	});

	return {
		phrase,
		upload: {
			public_key: key.publicKeyArmor,
			statement: toBase64(statement),
			wrapped_private_key: toBase64(wrapped),
			salt: toBase64(salt),
			params: await recoveryParamsForUpload(params, auth),
			recovery_copy: toBase64(copy),
			org_key_version: o.orgKeyVersion
		}
	};
}

/**
 * The proof of a typed phrase, as base64, from the salt and the parameters that the server
 * stores. The server compares its hash with the hash it keeps and answers yes or no.
 *
 * The parameters come from the server: one below the default is raised to the default, and
 * one out of range is refused (keyParamsWithFloor).
 */
export async function deriveOwnershipProof(
	typedPhrase: string,
	salt: string,
	params: Partial<KeyParams> | null | undefined
): Promise<string> {
	const { auth } = await deriveRecoveryKeys(
		normalizeOwnershipPhrase(typedPhrase),
		fromBase64(salt),
		keyParamsWithFloor(params)
	);
	return toBase64(auth);
}

/**
 * The recovery copy of an organization private key: encrypted to the ownership key, and
 * signed by the Master key of the person who makes it. The owner makes the first one with
 * the phrase. Whoever replaces the organization key makes the next one, for the new key, so
 * the phrase stays valid.
 *
 * The caller has checked the ownership key first (`checkOwnershipKey` in trust.ts) when a
 * server named it.
 */
export async function sealRecoveryCopy(o: {
	orgId: string;
	orgPrivateKeyArmor: string;
	ownershipPublicKeyArmor: string;
	/** The sign-in address of the person who makes the copy. */
	makerEmail: string;
	makerMasterKey: openpgp.PrivateKey;
}): Promise<Uint8Array> {
	const { readKey } = await import('openpgp');
	const fingerprint = (await readKey({ armoredKey: o.ownershipPublicKeyArmor })).getFingerprint();
	return sealOrgAdminKey({
		orgId: o.orgId,
		orgPrivateKeyArmor: o.orgPrivateKeyArmor,
		recipientEmail: ownershipKeyRecipient(fingerprint),
		recipientPublicKeyArmor: o.ownershipPublicKeyArmor,
		makerEmail: o.makerEmail,
		makerMasterKey: o.makerMasterKey
	});
}

/** The phrase did not open the organization key. The message says which step failed. */
export class OwnershipOpenError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'OwnershipOpenError';
	}
}

/**
 * Open the organization private key with the phrase, from the values that the server stores.
 *
 * The phrase key is derived from the typed phrase, the salt and the parameters. It opens the
 * wrapped ownership private key, which is bound to the address of the owner who made the
 * phrase and to the organization. The ownership key opens the recovery copy, with every check
 * of `openOrgAdminKey`: the copy names this organization and this ownership key, and the
 * Master key of the person who is named as its maker signed it, with a post-quantum
 * signature.
 *
 * The caller gives the maker's Master public key, checked against what it knows of that
 * person. A copy that another person made, or that nobody signed, is refused.
 *
 * Nothing calls this from a screen or a route yet. Throws OwnershipOpenError.
 */
export async function openOrgKeyWithPhrase(o: {
	typedPhrase: string;
	orgId: string;
	/** The address of the owner who made the phrase: the wrap is bound to it. */
	ownerEmail: string;
	/** Base64, as stored. */
	salt: string;
	params: Partial<KeyParams> | null | undefined;
	/** The wrapped ownership private key, base64. */
	wrappedPrivateKey: string;
	/** The recovery copy, base64. */
	recoveryCopy: string;
	/** Who made the recovery copy, and that person's Master public key. */
	maker: { email: string; masterPublicKey: openpgp.Key };
}): Promise<{ orgPrivateKeyArmor: string; maker: string }> {
	const { readPrivateKey } = await import('openpgp');
	let ownershipKey: openpgp.PrivateKey;
	try {
		const { wrapKey } = await deriveRecoveryKeys(
			normalizeOwnershipPhrase(o.typedPhrase),
			fromBase64(o.salt),
			keyParamsWithFloor(o.params)
		);
		const armor = new TextDecoder().decode(
			await unwrap(
				wrapKey,
				fromBase64(o.wrappedPrivateKey),
				ownershipWrapContext(o.ownerEmail, o.orgId)
			)
		);
		ownershipKey = await readPrivateKey({ armoredKey: armor });
	} catch {
		throw new OwnershipOpenError('The phrase does not open the ownership key');
	}
	if (!(await isFaralOnlyKey(ownershipKey.toPublic().armor()))) {
		throw new OwnershipOpenError('The ownership key is of a kind that Faral does not accept');
	}

	const maker = lower(o.maker.email);
	let opened: Awaited<ReturnType<typeof openOrgAdminKey>>;
	try {
		opened = await openOrgAdminKey({
			blob: fromBase64(o.recoveryCopy),
			decryptionKey: ownershipKey,
			orgId: o.orgId,
			me: ownershipKeyRecipient(ownershipKey.getFingerprint()),
			// The reader is a key and not a person, so no copy is "its own": the maker's key
			// is the only key a signature is checked with.
			ownMasterPublicKey: o.maker.masterPublicKey,
			makerIdentity: async (email) => (email === maker ? o.maker.masterPublicKey : null)
		});
	} catch (err) {
		throw new OwnershipOpenError(
			err instanceof OrgAdminKeyError
				? err.message
				: 'The recovery copy does not open with the ownership key'
		);
	}
	if (opened.maker !== maker) {
		throw new OwnershipOpenError('The recovery copy was made by another person than the one named');
	}
	return { orgPrivateKeyArmor: opened.privateKeyArmor, maker: opened.maker };
}

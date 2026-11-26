/**
 * An administrator's copy of the organization private key.
 *
 * The copy is an OpenPGP message encrypted to one of the administrator's own keys. An
 * encrypted message says nothing about who made it: anyone who has the public key can make
 * one, and the server has it. A copy the server made would open just as well, and the admin
 * portal would then work with an organization key of the server's choosing.
 *
 * So a copy is also SIGNED, with the Master key of whoever made it, over a statement that
 * names the organization and the recipient:
 *
 *   {"type":"faral-org-admin-key","v":1,"org":"<id>","recipient":"<email>","maker":"<email>","key":"<armored private key>"}
 *
 * The reader accepts a copy it made itself (signed by its own Master key), or one made by
 * another administrator whose published identity it can check. Anything else is refused: a
 * bare armored key, a copy whose maker has no identity to check against, and a copy whose
 * signature is not a post-quantum one by a Master key.
 *
 * The same envelope holds the recovery copy of an organization: the organization private key
 * encrypted to the organization's ownership key. Its recipient is not a person. It is the
 * name that `ownershipKeyRecipient` gives for the fingerprint of the ownership key, which no
 * address can be equal to. The reader passes that name as `me`, so a copy made for another
 * ownership key, or for a person, is refused as a copy for another recipient.
 */

import type * as openpgp from 'openpgp';
import { isPostQuantumSignature, isPostQuantumSigningKey } from './certify.js';

const TYPE = 'faral-org-admin-key';
const ARMOR_HEADER = '-----BEGIN PGP MESSAGE-----';

interface Envelope {
	type: typeof TYPE;
	v: 1;
	org: string;
	recipient: string;
	maker: string;
	key: string;
}

/** A copy was refused. */
export class OrgAdminKeyError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'OrgAdminKeyError';
	}
}

const norm = (s: string) => s.trim().toLowerCase();

const OWNERSHIP_RECIPIENT_PREFIX = 'ownership-key:';

/**
 * The recipient that a recovery copy names: the ownership key with this fingerprint. It has
 * no `@`, so it is never the address of an administrator.
 */
export function ownershipKeyRecipient(fingerprint: string): string {
	const hex = norm(fingerprint);
	if (!/^[0-9a-f]{40,64}$/.test(hex)) throw new Error('Not a key fingerprint');
	return OWNERSHIP_RECIPIENT_PREFIX + hex;
}

/** Make a copy of the organization private key for one administrator. */
export async function sealOrgAdminKey(opts: {
	orgId: string;
	orgPrivateKeyArmor: string;
	recipientEmail: string;
	/** One of the recipient's own public keys (Master or Content). */
	recipientPublicKeyArmor: string;
	makerEmail: string;
	makerMasterKey: openpgp.PrivateKey;
}): Promise<Uint8Array> {
	const { createMessage, encrypt, readKey } = await import('openpgp');
	const envelope: Envelope = {
		type: TYPE,
		v: 1,
		org: norm(opts.orgId),
		recipient: norm(opts.recipientEmail),
		maker: norm(opts.makerEmail),
		key: opts.orgPrivateKeyArmor
	};
	return (await encrypt({
		message: await createMessage({ text: JSON.stringify(envelope) }),
		encryptionKeys: await readKey({ armoredKey: opts.recipientPublicKeyArmor }),
		signingKeys: opts.makerMasterKey,
		format: 'binary'
	})) as Uint8Array;
}

export interface OpenedOrgAdminKey {
	privateKeyArmor: string;
	/** Who made the copy: the administrator whose Master key signed it. */
	maker: string;
}

/**
 * Open an administrator's copy of the organization key.
 *
 * `makerIdentity` returns the Master public key of another administrator, checked by the
 * caller against its pins, or null when that administrator has published none. It is not
 * asked about the reader's own address: a copy the reader made is checked with
 * `ownMasterPublicKey`.
 *
 * Throws OrgAdminKeyError for a signed copy that names another organization or recipient, or
 * whose signature does not verify, and for a copy that is not signed.
 */
export async function openOrgAdminKey(opts: {
	blob: Uint8Array;
	decryptionKey: openpgp.PrivateKey;
	orgId: string;
	me: string;
	ownMasterPublicKey: openpgp.Key;
	makerIdentity: (email: string) => Promise<openpgp.Key | null>;
}): Promise<OpenedOrgAdminKey> {
	const { readMessage, decrypt } = await import('openpgp');
	const read = () => {
		const head = new TextDecoder().decode(opts.blob.subarray(0, ARMOR_HEADER.length));
		return head === ARMOR_HEADER
			? readMessage({ armoredMessage: new TextDecoder().decode(opts.blob) })
			: readMessage({ binaryMessage: opts.blob });
	};

	const first = await decrypt({
		message: await read(),
		decryptionKeys: opts.decryptionKey,
		format: 'utf8'
	});
	const text = String(first.data);

	let envelope: Envelope | null = null;
	try {
		const parsed = JSON.parse(text) as Envelope;
		if (parsed && parsed.type === TYPE) envelope = parsed;
	} catch {
		// Not JSON: a bare armored key.
	}
	// A bare key, with no statement of who made the copy and for whom, is not a copy this
	// app makes or reads.
	if (!envelope)
		throw new OrgAdminKeyError('This copy of the organization key is not signed. It was not used.');

	if (envelope.v !== 1 || typeof envelope.key !== 'string') {
		throw new OrgAdminKeyError(
			'This copy of the organization key has a format this app does not know'
		);
	}
	if (envelope.org !== norm(opts.orgId)) {
		throw new OrgAdminKeyError(
			'This copy of the organization key was made for another organization'
		);
	}
	if (envelope.recipient !== norm(opts.me)) {
		throw new OrgAdminKeyError(
			'This copy of the organization key was made for another administrator'
		);
	}

	const maker = norm(envelope.maker ?? '');
	const verificationKey =
		maker === norm(opts.me) ? opts.ownMasterPublicKey : await opts.makerIdentity(maker);
	if (!verificationKey) {
		// The maker has no identity to check against, so the signature proves nothing.
		throw new OrgAdminKeyError(
			`Couldn't confirm that ${maker} made this copy of the organization key. It was not used.`
		);
	}
	if (!isPostQuantumSigningKey(verificationKey)) {
		throw new OrgAdminKeyError(
			`The key of ${maker} is of a kind that Faral does not accept. This copy of the organization key was not used.`
		);
	}
	try {
		const verified = await decrypt({
			message: await read(),
			decryptionKeys: opts.decryptionKey,
			verificationKeys: verificationKey,
			expectSigned: true,
			format: 'utf8'
		});
		if (String(verified.data) !== text) throw new Error('content changed');
		// decrypt() checks the signatures lazily: `verified` rejects when one does not hold.
		await verified.signatures[0]?.verified;
		if (!(await isPostQuantumSignature(verified.signatures[0])))
			throw new Error('not a post-quantum signature');
	} catch {
		throw new OrgAdminKeyError(
			`This copy of the organization key is not signed by ${maker}. It was not used.`
		);
	}
	return { privateKeyArmor: envelope.key, maker };
}

/**
 * The copy a first owner keeps of the organization key they just generated, as base64:
 * signed with their Master key, and encrypted to their own Content key when
 * `contentPublicKeyArmor` is given, else to their Master key.
 *
 * A key format 2 account passes its Content key, which has a post-quantum subkey; the copy is
 * then registered with `org_admin_key_wrapping: 'content'`, so a reader opens it with the
 * Content key. The Master key has no such subkey: it signs.
 */
export async function sealOwnOrgAdminKey(opts: {
	orgId: string;
	orgPrivateKeyArmor: string;
	email: string;
	master: { privateKeyArmor: string; publicKeyArmor: string };
	contentPublicKeyArmor?: string;
}): Promise<string> {
	const { readPrivateKey } = await import('openpgp');
	const bytes = await sealOrgAdminKey({
		orgId: opts.orgId,
		orgPrivateKeyArmor: opts.orgPrivateKeyArmor,
		recipientEmail: opts.email,
		recipientPublicKeyArmor: opts.contentPublicKeyArmor ?? opts.master.publicKeyArmor,
		makerEmail: opts.email,
		makerMasterKey: await readPrivateKey({ armoredKey: opts.master.privateKeyArmor })
	});
	let binary = '';
	for (const b of bytes) binary += String.fromCharCode(b);
	return btoa(binary);
}

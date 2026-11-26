/**
 * Key certification: the Master key vouches for the account's other keys.
 *
 * A client that encrypts to another person gets that person's key from the server. Nothing in
 * the key says whose it is. A certification is a statement, signed with the person's Master
 * key, that names the account, what the key is for, the address it is for, and its
 * fingerprint. A client that has pinned the person's Master key can then tell a key the person
 * made from one the server made.
 *
 * The certification is an OpenPGP signed message (binary, inline signature) whose content is
 * the JSON statement. The verifier parses the bytes that were signed, so no canonical form is
 * needed.
 */

// openpgp is loaded on first use, not at import: an app that only imports this module (for
// its types, or before any key is needed) must not pay for, or depend on, loading it.
import type * as openpgp from 'openpgp';

export const CERT_TYPE = 'faral-key-certification';
export const CERT_VERSION = 1;

export const CERT_PURPOSE = {
	mailKey: 'mail-key',
	/**
	 * A Mail key that its owner replaced. The statement lets other people check a signature
	 * on old mail. Its purpose is its own, so that it can never stand in for the statement of
	 * the current Mail key: a person who holds a replaced key, with the server, could
	 * otherwise have new mail encrypted to it.
	 */
	retiredMailKey: 'mail-key-retired',
	contentKey: 'content-key',
	/** An organization's key, vouched for by one of its administrators. `ref` is the organization id. */
	orgKey: 'org-key',
	/**
	 * A shared or personal mailbox's key, vouched for by the organization key. The statement's
	 * `owner` is the organization id, and `ref` the mailbox address.
	 */
	resourceKey: 'resource-key',
	/**
	 * A shared calendar's key, vouched for by the organization key. A calendar has no address,
	 * so `ref` is its resource id. The purpose is its own, so that a statement about a mailbox
	 * key can never stand in for a calendar key or the reverse.
	 */
	calendarKey: 'calendar-key',
	/**
	 * An organization's ownership key, vouched for by the owner of the organization. `owner`
	 * is the owner's sign-in address and `ref` the organization id. The purpose is its own, so
	 * that a statement about an organization key can never stand in for an ownership key.
	 */
	orgOwnershipKey: 'org-ownership-key'
} as const;
export type CertPurpose = (typeof CERT_PURPOSE)[keyof typeof CERT_PURPOSE];

export interface KeyStatement {
	type: typeof CERT_TYPE;
	v: typeof CERT_VERSION;
	/** The account's sign-in address, lower case. */
	owner: string;
	purpose: CertPurpose;
	/**
	 * For a Mail key, the address it is for (lower case). For an organization key, the
	 * organization id. Empty for the Content key.
	 */
	ref: string;
	/** Fingerprint of the certified key's primary key, lower-case hex. */
	fingerprint: string;
	/** Unix seconds. */
	created: number;
}

/** What a caller expects a certification to say. */
export interface ExpectedKey {
	owner: string;
	purpose: CertPurpose;
	ref: string;
	/** The armored public key that was served. */
	publicKeyArmor: string;
}

/** Why a certification was refused. */
export class CertificationError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'CertificationError';
	}
}

function refFor(purpose: CertPurpose, ref: string): string {
	return purpose === CERT_PURPOSE.contentKey ? '' : ref.trim().toLowerCase();
}

/** OpenPGP public-key algorithm 30: ML-DSA-65 with Ed25519 (RFC 9980). */
export const ML_DSA_65_ED25519 = 30;

function algorithmNumber(algorithm: unknown): number {
	if (typeof algorithm === 'number') return algorithm;
	return algorithm === 'pqc_mldsa_ed25519' ? ML_DSA_65_ED25519 : -1;
}

/**
 * Whether a key is of the kind that signs for other keys in Faral: an OpenPGP version 6 key
 * whose primary key is ML-DSA-65 with Ed25519. A Master key, a Content key and an organization
 * key are of this kind and of no other. A Mail key and a mailbox key are not: outside PGP
 * software must read them, so they are version 4 keys that sign with Ed25519.
 */
export function isPostQuantumSigningKey(key: openpgp.Key): boolean {
	const packet = key.keyPacket as unknown as { version: number; algorithm: unknown };
	return packet.version === 6 && algorithmNumber(packet.algorithm) === ML_DSA_65_ED25519;
}

/** Who signed a statement, which decides what kind of signature is accepted. */
export interface SignerKind {
	/**
	 * True only for a statement that a Mail key or a mailbox key signs for the key that
	 * replaces it. Every other statement is signed by a Master key or an organization key and
	 * must carry the post-quantum signature.
	 */
	mailKeySigner?: boolean;
}

/** Fingerprint of an armored key's primary key, lower-case hex. */
export async function fingerprintOf(publicKeyArmor: string): Promise<string> {
	const { readKey } = await import('openpgp');
	const key = await readKey({ armoredKey: publicKeyArmor });
	return key.getFingerprint().toLowerCase();
}

/**
 * Certify one of the account's keys with its Master private key.
 * Returns the certification as bytes, to store next to the key.
 */
export async function certifyKey(
	masterPrivateKey: openpgp.PrivateKey,
	key: ExpectedKey,
	now: Date = new Date()
): Promise<Uint8Array> {
	const statement: KeyStatement = {
		type: CERT_TYPE,
		v: CERT_VERSION,
		owner: key.owner.trim().toLowerCase(),
		purpose: key.purpose,
		ref: refFor(key.purpose, key.ref),
		fingerprint: await fingerprintOf(key.publicKeyArmor),
		created: Math.floor(now.getTime() / 1000)
	};
	const { createMessage, sign } = await import('openpgp');
	const message = await createMessage({ text: JSON.stringify(statement) });
	return (await sign({ message, signingKeys: masterPrivateKey, format: 'binary' })) as Uint8Array;
}

/** True when every signature packet of a verified signature is ML-DSA-65 with Ed25519. */
export async function isPostQuantumSignature(
	verified: { signature: Promise<openpgp.Signature> } | undefined
): Promise<boolean> {
	if (!verified) return false;
	const packets = (await verified.signature).packets as unknown as {
		publicKeyAlgorithm: unknown;
	}[];
	return (
		packets.length > 0 &&
		packets.every((p) => algorithmNumber(p.publicKeyAlgorithm) === ML_DSA_65_ED25519)
	);
}

/**
 * Check that a certification is a statement signed by `signerPublicKey`, and return the
 * statement. It does not judge what the statement says: use `verifyCertification` when the
 * caller knows what it expects.
 */
export async function openCertification(
	certification: Uint8Array,
	signerPublicKey: openpgp.Key,
	signer: SignerKind = {}
): Promise<KeyStatement> {
	// A key that signs for other keys is post-quantum, and so is its signature. A statement
	// with an Ed25519 signature alone is refused, also when that signature verifies: a quantum
	// computer could have made it.
	if (!signer.mailKeySigner && !isPostQuantumSigningKey(signerPublicKey)) {
		throw new CertificationError(
			'The certification is signed by a key of a kind that Faral does not accept'
		);
	}
	let text: string;
	try {
		const { readMessage, verify } = await import('openpgp');
		const message = await readMessage({ binaryMessage: certification });
		const result = await verify({ message, verificationKeys: signerPublicKey, expectSigned: true });
		if (!signer.mailKeySigner && !(await isPostQuantumSignature(result.signatures[0]))) {
			throw new Error('not a post-quantum signature');
		}
		text = result.data as string;
	} catch {
		throw new CertificationError('The certification is not signed by this Master key');
	}

	let statement: KeyStatement;
	try {
		statement = JSON.parse(text) as KeyStatement;
	} catch {
		throw new CertificationError('The certification is not a statement');
	}
	if (!statement || statement.type !== CERT_TYPE || statement.v !== CERT_VERSION) {
		throw new CertificationError('The certification has an unknown type or version');
	}
	return statement;
}

/**
 * Check a certification against the signer's public key and against what the caller expects.
 * Returns the statement, or throws CertificationError naming what is wrong.
 */
export async function verifyCertification(
	certification: Uint8Array,
	masterPublicKey: openpgp.Key,
	expected: ExpectedKey,
	signer: SignerKind = {}
): Promise<KeyStatement> {
	const statement = await openCertification(certification, masterPublicKey, signer);
	if (statement.owner !== expected.owner.trim().toLowerCase()) {
		throw new CertificationError('The certification is for another account');
	}
	if (statement.purpose !== expected.purpose) {
		throw new CertificationError('The certification is for another kind of key');
	}
	if (statement.ref !== refFor(expected.purpose, expected.ref)) {
		throw new CertificationError(
			expected.purpose === CERT_PURPOSE.orgKey || expected.purpose === CERT_PURPOSE.orgOwnershipKey
				? 'The certification is for another organization'
				: 'The certification is for another address'
		);
	}
	let fingerprint: string;
	try {
		fingerprint = await fingerprintOf(expected.publicKeyArmor);
	} catch {
		throw new CertificationError('The served key cannot be read');
	}
	if (statement.fingerprint !== fingerprint) {
		throw new CertificationError('The certification is for another key');
	}
	return statement;
}

/** A certification as it is uploaded: base64, with what it is about. */
export interface UploadedCertification {
	purpose: CertPurpose;
	ref: string;
	certification: string;
}

/** The identity and statements a new account sends with its registration. */
export interface AccountCertifications {
	master_public_key: string;
	key_certifications: UploadedCertification[];
}

/**
 * Certify the keys of an account that is being created, so that it is verifiable from the
 * moment it exists rather than from its first sign-in. `keys` are the account's own keys, as
 * generated here: its Mail key, its Content key, and for the first owner of an organization
 * the organization key that owner just generated.
 */
export async function certifyAccountKeys(opts: {
	masterPrivateKeyArmor: string;
	masterPublicKeyArmor: string;
	owner: string;
	keys: { purpose: CertPurpose; ref: string; publicKeyArmor: string }[];
}): Promise<AccountCertifications> {
	const { readPrivateKey } = await import('openpgp');
	const master = await readPrivateKey({ armoredKey: opts.masterPrivateKeyArmor });
	const key_certifications: UploadedCertification[] = [];
	for (const key of opts.keys) {
		const bytes = await certifyKey(master, { owner: opts.owner, ...key });
		let binary = '';
		for (const b of bytes) binary += String.fromCharCode(b);
		key_certifications.push({
			purpose: key.purpose,
			ref: refFor(key.purpose, key.ref),
			certification: btoa(binary)
		});
	}
	return { master_public_key: opts.masterPublicKeyArmor, key_certifications };
}

/**
 * Post-quantum encryption subkeys: ML-KEM-768 with X25519 (RFC 9980, algorithm 35).
 *
 * What is encrypted to a person's Content key, to a shared calendar key or to the organization
 * key is stored for years. A subkey of this kind keeps it closed to someone who copies the
 * ciphertext today and has a quantum computer later; the X25519 half keeps it at least as
 * strong as before if ML-KEM turns out to have a flaw.
 *
 * Two ways to get one:
 *  - a new key is generated with this subkey only (`generatePostQuantumKeyPair`);
 *  - a Mail key gets the subkey added next to its classical one
 *    (`addPostQuantumSubkeyToMailKey`). Its primary key, and so its fingerprint, does not
 *    change: pins and signed statements about the key stay valid.
 *
 * The OpenPGP library is loaded lazily: this module is used by code that also runs where the
 * library must not load at import time.
 */

const ML_KEM_X25519 = 35;

export interface PostQuantumKeypair {
	publicKeyArmor: string;
	privateKeyArmor: string;
	fingerprint: string;
}

/**
 * A new OpenPGP version 6 key: an ML-DSA-65 with Ed25519 primary (signing, algorithm 30) and
 * one ML-KEM-768 with X25519 subkey (encryption). Both halves of each pair must be broken to
 * forge a signature or to read a message. Only Faral's own apps read such a key: GnuPG cannot
 * (docs/designs/openpgp-v6-and-pq-signatures.md), so a published Mail key is not made this way.
 */
export async function generatePostQuantumKeyPair(
	name: string,
	email: string
): Promise<PostQuantumKeypair> {
	const openpgp = await import('openpgp');
	const { privateKey, publicKey } = await openpgp.generateKey({
		type: 'pqc',
		userIDs: [{ name, email }],
		format: 'armored',
		config: { v6Keys: true }
	});
	const pub = await openpgp.readKey({ armoredKey: publicKey });
	return {
		publicKeyArmor: publicKey,
		privateKeyArmor: privateKey,
		fingerprint: pub.getFingerprint().toUpperCase()
	};
}

/**
 * Whether a key is of the kind that only Faral's own apps read: an OpenPGP version 6 key that
 * signs with ML-DSA-65 with Ed25519 and whose every encryption subkey is ML-KEM-768 with
 * X25519. A Master key, a Content key, an organization key and a shared calendar key are of
 * this kind and of no other; a key of an older kind in their place is refused. A Mail key and
 * a mailbox key are not of this kind, on purpose (see generateMailKeyPair).
 */
export async function isFaralOnlyKey(publicKeyArmor: string): Promise<boolean> {
	try {
		const { readKey } = await import('openpgp');
		const { isPostQuantumSigningKey } = await import('./certify.js');
		const key = await readKey({ armoredKey: publicKeyArmor });
		if (!isPostQuantumSigningKey(key)) return false;
		const algorithms = key.subkeys
			.map((sub) => sub.keyPacket.algorithm as unknown)
			.map((a) => (typeof a === 'number' ? a : algorithmNumber(a)));
		return algorithms.length > 0 && algorithms.every((a) => a === ML_KEM_X25519);
	} catch {
		return false;
	}
}

/** The encryption subkey algorithms of a key (public or private armor). */
async function subkeyAlgorithms(armor: string): Promise<number[]> {
	const { readKey } = await import('openpgp');
	const key = await readKey({ armoredKey: armor });
	return key.subkeys
		.map((s) => s.keyPacket.algorithm as unknown as number)
		.map((a) => (typeof a === 'number' ? a : algorithmNumber(a)));
}

function algorithmNumber(name: unknown): number {
	return name === 'pqc_mlkem_x25519' ? ML_KEM_X25519 : -1;
}

/** Whether a key has an ML-KEM subkey at all. */
export async function hasPostQuantumSubkey(armor: string): Promise<boolean> {
	return (await subkeyAlgorithms(armor)).includes(ML_KEM_X25519);
}

/**
 * Whether everything encrypted to this public key is protected by ML-KEM: it has an
 * encryption subkey, and every one it has is ML-KEM-768 with X25519.
 */
export async function isPostQuantumKey(publicKeyArmor: string): Promise<boolean> {
	const algorithms = await subkeyAlgorithms(publicKeyArmor);
	return algorithms.length > 0 && algorithms.every((a) => a === ML_KEM_X25519);
}

/**
 * The public key to hand to others: the primary key, its user IDs, and only the ML-KEM
 * subkeys. Throws when the key has none.
 */
export async function postQuantumPublicKey(armor: string): Promise<string> {
	const openpgp = await import('openpgp');
	const key = (await openpgp.readKey({ armoredKey: armor })).toPublic();
	const kept = key.subkeys.filter((s) => {
		const a = s.keyPacket.algorithm as unknown;
		return a === ML_KEM_X25519 || a === 'pqc_mlkem_x25519';
	});
	if (kept.length === 0) throw new Error('This key has no post-quantum subkey');
	key.subkeys = kept;
	return key.armor();
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
	const digest = new Uint8Array(
		await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
	);
	return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// --- Moving a stored key copy to another recipient key (a replaced Mail key) ---

const TAG_PKESK = 1;
const TAG_SKESK = 3;

/**
 * Where the first packet that is not a session-key packet starts. An encrypted OpenPGP message
 * is its session-key packets followed by one encrypted data packet; session-key packets have
 * a definite length, so skipping them needs no more than their headers.
 */
export function encryptedDataOffset(message: Uint8Array): number {
	let at = 0;
	while (at < message.length) {
		const first = message[at];
		if ((first & 0x80) === 0) throw new Error('Not an OpenPGP message');
		let tag: number;
		let header: number;
		let length: number;
		if (first & 0x40) {
			// New packet format.
			tag = first & 0x3f;
			const l = message[at + 1];
			if (l < 192) {
				header = 2;
				length = l;
			} else if (l < 224) {
				header = 3;
				length = ((l - 192) << 8) + message[at + 2] + 192;
			} else if (l === 255) {
				header = 6;
				length =
					((message[at + 2] << 24) |
						(message[at + 3] << 16) |
						(message[at + 4] << 8) |
						message[at + 5]) >>>
					0;
			} else {
				// A partial length: only data packets use it.
				if (tag === TAG_PKESK || tag === TAG_SKESK) throw new Error('Malformed session-key packet');
				return at;
			}
		} else {
			// Old packet format.
			tag = (first & 0x3c) >> 2;
			const type = first & 0x03;
			if (type === 0) {
				header = 2;
				length = message[at + 1];
			} else if (type === 1) {
				header = 3;
				length = (message[at + 1] << 8) | message[at + 2];
			} else if (type === 2) {
				header = 5;
				length =
					((message[at + 1] << 24) |
						(message[at + 2] << 16) |
						(message[at + 3] << 8) |
						message[at + 4]) >>>
					0;
			} else {
				if (tag === TAG_PKESK || tag === TAG_SKESK) throw new Error('Malformed session-key packet');
				return at;
			}
		}
		if (tag !== TAG_PKESK && tag !== TAG_SKESK) return at;
		at += header + length;
	}
	throw new Error('The message has no encrypted data');
}

/** The public-key algorithms of a message's recipient packets, in order. */
export async function recipientAlgorithms(message: Uint8Array | string): Promise<number[]> {
	const openpgp = await import('openpgp');
	const parsed =
		typeof message === 'string'
			? await openpgp.readMessage({ armoredMessage: message })
			: await openpgp.readMessage({ binaryMessage: message });
	return parsed.packets
		.filterByTag(openpgp.enums.packet.publicKeyEncryptedSessionKey)
		.map((p) => (p as unknown as { publicKeyAlgorithm: unknown }).publicKeyAlgorithm)
		.map((a) => (typeof a === 'number' ? a : algorithmNumber(a)));
}

/**
 * Whether every recipient of a message gets it by ML-KEM. A mail has a recipient packet for
 * each person and one for the sender's own copy; a single classical one leaves the message
 * as strong as that one.
 */
export async function everyRecipientPostQuantum(message: Uint8Array | string): Promise<boolean> {
	const algorithms = await recipientAlgorithms(message);
	return algorithms.length > 0 && algorithms.every((a) => a === ML_KEM_X25519);
}

/** Whether a message is encrypted to exactly one recipient, by ML-KEM. */
export async function isPostQuantumMessage(message: Uint8Array | string): Promise<boolean> {
	const algorithms = await recipientAlgorithms(message);
	return algorithms.length === 1 && algorithms[0] === ML_KEM_X25519;
}

/**
 * The same encrypted data for ANOTHER key of the account: one recipient packet for the ML-KEM
 * subkey of `recipientKeyArmor`. Used when a Mail key is replaced by a new one: what was
 * encrypted to the old key (a copy of a mailbox key) is opened with it and handed to the new
 * key. `openWithArmors` are the private keys that may open the message.
 */
export async function rewrapToKey(
	message: Uint8Array,
	openWithArmors: string[],
	recipientKeyArmor: string
): Promise<Uint8Array> {
	const openpgp = await import('openpgp');
	if (!(await hasPostQuantumSubkey(recipientKeyArmor)))
		throw new Error('This key has no post-quantum subkey');
	const keys = await Promise.all(
		openWithArmors.map((armoredKey) => openpgp.readPrivateKey({ armoredKey }))
	);
	return oneRecipient(message, keys, recipientKeyArmor);
}

/** Whether every recipient packet of a message is for a key or subkey of `keyArmor`. */
export async function isEncryptedTo(message: Uint8Array, keyArmor: string): Promise<boolean> {
	const openpgp = await import('openpgp');
	const own = (await openpgp.readKey({ armoredKey: keyArmor })).getKeys().map((k) => k.getKeyID());
	const ids = (await openpgp.readMessage({ binaryMessage: message })).getEncryptionKeyIDs();
	return ids.length > 0 && ids.every((id) => own.some((o) => o.equals(id)));
}

/** The encrypted data of `binary` behind one new recipient packet, for the ML-KEM subkey of a key. */
async function oneRecipient(
	binary: Uint8Array,
	decryptionKeys: import('openpgp').PrivateKey[],
	recipientKeyArmor: string
): Promise<Uint8Array> {
	const openpgp = await import('openpgp');
	const parsed = await openpgp.readMessage({ binaryMessage: binary });
	const sessionKeys = await openpgp.decryptSessionKeys({ message: parsed, decryptionKeys });
	// The types of the library do not carry the AEAD algorithm of a session key or the return
	// type per format; both are passed through as they come.
	const sessionKey = sessionKeys[0] as {
		data: Uint8Array;
		algorithm: string;
		aeadAlgorithm?: string;
	};
	const header = (await openpgp.encryptSessionKey({
		data: sessionKey.data,
		algorithm: sessionKey.algorithm,
		...(sessionKey.aeadAlgorithm ? { aeadAlgorithm: sessionKey.aeadAlgorithm } : {}),
		encryptionKeys: await openpgp.readKey({
			armoredKey: await postQuantumPublicKey(recipientKeyArmor)
		}),
		format: 'binary'
	} as Parameters<typeof openpgp.encryptSessionKey>[0])) as unknown as Uint8Array;

	const body = binary.subarray(encryptedDataOffset(binary));
	const out = new Uint8Array(header.length + body.length);
	out.set(header, 0);
	out.set(body, header.length);
	if (!(await isPostQuantumMessage(out)))
		throw new Error('The re-wrapped message does not have one post-quantum recipient');
	// Proof before commit: the row this replaces is overwritten. When the recipient's private
	// key is in hand, the new message must give the same session key before it is returned.
	if (recipientKeyArmor.includes('PRIVATE KEY BLOCK')) {
		let same = false;
		try {
			const recipient = await openpgp.readPrivateKey({ armoredKey: recipientKeyArmor });
			const again = await openpgp.decryptSessionKeys({
				message: await openpgp.readMessage({ binaryMessage: out }),
				decryptionKeys: recipient
			});
			const got = again[0]?.data;
			same =
				!!got &&
				got.length === sessionKey.data.length &&
				got.every((b, i) => b === sessionKey.data[i]);
		} catch {
			// Reported below.
		}
		if (!same) throw new Error('The re-wrapped message does not open again. Nothing was changed.');
	}
	return out;
}

/** The kinds of row a recipient may re-wrap, as the server names them. */
export const REWRAP_KIND = {
	/** A content key someone else gave the account (a chat conversation key). `ref`: the content ref. */
	contentKey: 'content-key',
	/** The account's copy of a shared resource's key. `ref`: `<resource id>:<key version>`. */
	resourceMemberKey: 'resource-member-key',
	/** An administrator's copy of the organization key. `ref`: the organization id. */
	orgAdminKey: 'org-admin-key',
	/** The account's row of a Drive share. `ref`: `<node id>:<key version>`. */
	driveMemberRow: 'drive-member-row'
} as const;
export type RewrapKind = (typeof REWRAP_KIND)[keyof typeof REWRAP_KIND];

/**
 * The statement that lets the server accept a re-wrapped row: signed with the Content key,
 * naming the account, the row and the SHA-256 of the new blob. These rows are otherwise
 * written only by whoever shares; this keeps a session without the Content private key from
 * replacing one.
 */
export async function authorizeRewrap(opts: {
	contentPrivateKeyArmor: string;
	owner: string;
	kind: RewrapKind;
	ref: string;
	blob: Uint8Array;
}): Promise<Uint8Array> {
	const { createMessage, readPrivateKey, sign } = await import('openpgp');
	const statement = {
		type: 'faral-rewrap',
		v: 1,
		owner: opts.owner.trim().toLowerCase(),
		kind: opts.kind,
		ref: opts.ref,
		sha256: await sha256Hex(opts.blob)
	};
	const message = await createMessage({ text: JSON.stringify(statement) });
	return (await sign({
		message,
		signingKeys: await readPrivateKey({ armoredKey: opts.contentPrivateKeyArmor }),
		format: 'binary'
	})) as Uint8Array;
}

// --- Mail keys: both subkeys ---
//
// A Mail key is published to the outside. Senders whose software does not know ML-KEM need
// its classical subkey, and mail stored before is encrypted to it. So a Mail key gets the
// ML-KEM subkey added and KEEPS the classical one, in the private key and in the published
// public key. Faral's own apps and Faral's mail server use the ML-KEM subkey
// (`postQuantumEncryptionKeyID`); everyone else uses what they understand.

/** The public key of a Mail key as it is published: every subkey it has. */
export async function mailPublicKey(privateKeyArmor: string): Promise<string> {
	const { readPrivateKey } = await import('openpgp');
	return (await readPrivateKey({ armoredKey: privateKeyArmor })).toPublic().armor();
}

/**
 * Add an ML-KEM subkey to a Mail key. Returns the private key and the public key to publish,
 * both with the classical and the ML-KEM subkey. A key that already has one is returned as
 * it is.
 */
export async function addPostQuantumSubkeyToMailKey(
	privateKeyArmor: string
): Promise<{ privateKeyArmor: string; publicKeyArmor: string; added: boolean }> {
	if (await hasPostQuantumSubkey(privateKeyArmor)) {
		return { privateKeyArmor, publicKeyArmor: await mailPublicKey(privateKeyArmor), added: false };
	}
	const openpgp = await import('openpgp');
	const key = await openpgp.readPrivateKey({ armoredKey: privateKeyArmor });
	const upgraded = await key.addSubkey({ type: 'pqc' });
	const armor = upgraded.armor();
	return { privateKeyArmor: armor, publicKeyArmor: await mailPublicKey(armor), added: true };
}

/** A new Mail key: Ed25519 primary, a classical X25519 subkey and an ML-KEM subkey. */
export async function generateMailKeyPair(
	name: string,
	email: string
): Promise<PostQuantumKeypair> {
	const openpgp = await import('openpgp');
	const classical = await openpgp.generateKey({
		type: 'ecc',
		curve: 'curve25519Legacy',
		userIDs: [{ name, email }],
		format: 'armored'
	});
	const both = await addPostQuantumSubkeyToMailKey(classical.privateKey);
	const pub = await openpgp.readKey({ armoredKey: both.publicKeyArmor });
	return {
		publicKeyArmor: both.publicKeyArmor,
		privateKeyArmor: both.privateKeyArmor,
		fingerprint: pub.getFingerprint().toUpperCase()
	};
}

/**
 * For each recipient key, the subkey a Faral app must encrypt to: the ML-KEM subkey when the
 * key has one, else `undefined` (the library's own choice, a classical subkey). Pass the
 * result as `encryptionKeyIDs` to `openpgp.encrypt`, in the order of the keys.
 *
 * The library would usually pick the ML-KEM subkey by itself, because it prefers the newest
 * subkey. This does not rely on creation times: a key whose subkeys were made at the same
 * moment, or an outside key with an older ML-KEM subkey, must still get one ML-KEM packet.
 */
export function postQuantumEncryptionKeyIDs<
	ID,
	K extends { subkeys: { keyPacket: { algorithm: unknown }; getKeyID(): ID }[] }
>(keys: K[]): ID[] {
	// The library takes `undefined` for "choose yourself", but its types list only key ids;
	// the array is typed the way `encrypt` declares it.
	return keys.map((key) => {
		const pq = [...key.subkeys]
			.reverse()
			.find(
				(s) =>
					s.keyPacket.algorithm === ML_KEM_X25519 || s.keyPacket.algorithm === 'pqc_mlkem_x25519'
			);
		return (pq ? pq.getKeyID() : undefined) as ID;
	});
}

/** Whether a parsed key has an ML-KEM subkey. For code that already holds the key object. */
export function keyHasPostQuantumSubkey(key: {
	subkeys?: { keyPacket: { algorithm: unknown } }[];
}): boolean {
	return (key.subkeys ?? []).some(
		(s) => s.keyPacket.algorithm === ML_KEM_X25519 || s.keyPacket.algorithm === 'pqc_mlkem_x25519'
	);
}

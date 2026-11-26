/**
 * Key format 2: the wrap every account uses for the keys it stores for itself.
 *
 * An account has one root secret, 32 random bytes made in the client. Each kind of key the
 * account keeps for itself is wrapped with AES-256-GCM under a key derived from the root for
 * that purpose. The root itself is wrapped twice with the same format: under the password, and
 * under the recovery phrase.
 *
 *   wrapped = [1 byte format = 2][12 byte IV][AES-256-GCM ciphertext + 16 byte tag]
 *
 *   wrap key = HKDF-SHA-256(ikm = root, salt = empty, info = "faral/v2/kek/" + purpose name)
 *
 *   AAD = "faral/wrap/v2" zero-padded to 16 bytes
 *         || purpose code (1 byte)
 *         || owner length (2 bytes, big-endian) || owner (UTF-8, the account's lower-case email)
 *         || ref length (2 bytes, big-endian)   || ref (UTF-8, what the key is for, may be empty)
 *         || key version (4 bytes, big-endian)
 *
 * Why not encrypt to the account's own public key, as format 1 did: the writer and the reader
 * are the same person, so public-key encryption only added costs. Anyone who has the public key
 * can write a blob the account will accept; the blob cannot say what it is for; and a wrap to an
 * elliptic-curve key can be opened later by a quantum computer. A wrap under a secret only the
 * account holds has none of these: nobody else can make one, it is bound to its owner, purpose,
 * subject and version by the AAD, and AES-256 is not affected by a quantum computer.
 *
 * The first byte tells the formats apart. Format 1 blobs are OpenPGP messages, which start with
 * '-' (armored) or a packet tag with the high bit set (binary); neither is 0x02.
 */

export const WRAP_FORMAT = 2;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const AAD_LABEL = 'faral/wrap/v2';
const KEK_INFO_PREFIX = 'faral/v2/kek/';
export const ROOT_SECRET_LENGTH = 32;

/** What a wrapped blob holds. The code goes into the AAD; the name into the key derivation. */
export const WRAP_PURPOSE = {
	/** The root secret, under the password-derived key. */
	rootPassword: { code: 1, name: 'root-password' },
	/** The root secret, under the recovery-phrase-derived key. */
	rootRecovery: { code: 2, name: 'root-recovery' },
	/** The Master private key (armored), under the root. */
	masterKey: { code: 3, name: 'master-key' },
	/** A Mail private key (armored), under the root. `ref` is the mail address. */
	mailKey: { code: 4, name: 'mail-key' },
	/** The Content private key (armored), under the root. */
	contentKey: { code: 5, name: 'content-key' },
	/** A 32-byte key for one item or one store. `ref` is its content reference. */
	itemKey: { code: 6, name: 'item-key' },
	/** The account's trust store: the identities it has pinned for other people. */
	trustStore: { code: 7, name: 'trust-store' },
	/**
	 * The private part of an organization's ownership key (armored), under the wrap key of the
	 * organization recovery phrase. `owner` is the sign-in address of the organization's owner
	 * and `ref` the organization id. It is never wrapped under an account root.
	 */
	ownershipKey: { code: 8, name: 'ownership-key' }
} as const;

export type WrapPurpose = (typeof WRAP_PURPOSE)[keyof typeof WRAP_PURPOSE];

/** What a wrap is bound to. A blob moved to another owner, purpose, ref or version fails to open. */
export interface WrapContext {
	purpose: WrapPurpose;
	/** The account the blob belongs to: its lower-case email. */
	owner: string;
	/** What the key is for (a mail address, a content reference). Empty when the purpose says it all. */
	ref?: string;
	/** The version of the wrapped key. Starts at 1. */
	version?: number;
}

function bytes(data: Uint8Array): Uint8Array<ArrayBuffer> {
	return new Uint8Array(data) as Uint8Array<ArrayBuffer>;
}

/** The AAD of a wrap. Exported for the test vectors that other clients are built against. */
export function wrapAAD(ctx: WrapContext): Uint8Array<ArrayBuffer> {
	const enc = new TextEncoder();
	const owner = enc.encode(ctx.owner.trim().toLowerCase());
	const ref = enc.encode(ctx.ref ?? '');
	const version = ctx.version ?? 1;
	if (owner.length === 0) throw new Error('A wrap needs an owner');
	if (owner.length > 0xffff || ref.length > 0xffff) throw new Error('Wrap context too long');
	if (!Number.isInteger(version) || version < 1 || version > 0xffffffff)
		throw new Error('Invalid key version');

	const aad = new Uint8Array(16 + 1 + 2 + owner.length + 2 + ref.length + 4);
	const view = new DataView(aad.buffer);
	aad.set(enc.encode(AAD_LABEL), 0);
	let at = 16;
	aad[at++] = ctx.purpose.code;
	view.setUint16(at, owner.length);
	at += 2;
	aad.set(owner, at);
	at += owner.length;
	view.setUint16(at, ref.length);
	at += 2;
	aad.set(ref, at);
	at += ref.length;
	view.setUint32(at, version);
	return aad;
}

/** A new account root secret. */
export function generateRootSecret(): Uint8Array {
	return crypto.getRandomValues(new Uint8Array(ROOT_SECRET_LENGTH));
}

/** True when a stored blob is in key format 2. */
export function isWrapV2(blob: Uint8Array | null | undefined): boolean {
	return !!blob && blob.length >= 1 + IV_LENGTH + TAG_LENGTH && blob[0] === WRAP_FORMAT;
}

/**
 * The wrap key for one purpose, derived from the root secret. Non-extractable: it can wrap and
 * unwrap, and cannot be read back out.
 */
export async function deriveWrapKey(root: Uint8Array, purpose: WrapPurpose): Promise<CryptoKey> {
	if (root.length !== ROOT_SECRET_LENGTH) throw new Error('A root secret is 32 bytes');
	if (
		purpose.code === WRAP_PURPOSE.rootPassword.code ||
		purpose.code === WRAP_PURPOSE.rootRecovery.code
	) {
		throw new Error('The root secret is wrapped under a password or phrase key, not under itself');
	}
	if (purpose.code === WRAP_PURPOSE.ownershipKey.code) {
		throw new Error('An ownership key is wrapped under a phrase key, not under an account root');
	}
	const ikm = await crypto.subtle.importKey('raw', bytes(root), 'HKDF', false, ['deriveKey']);
	return crypto.subtle.deriveKey(
		{
			name: 'HKDF',
			hash: 'SHA-256',
			salt: new Uint8Array(0),
			info: new TextEncoder().encode(KEK_INFO_PREFIX + purpose.name)
		},
		ikm,
		{ name: 'AES-GCM', length: 256 },
		false,
		['encrypt', 'decrypt']
	);
}

/** Wrap `plaintext` under `key`, bound to `ctx`. */
export async function wrap(
	key: CryptoKey,
	plaintext: Uint8Array,
	ctx: WrapContext
): Promise<Uint8Array> {
	const iv = crypto.getRandomValues(new Uint8Array(IV_LENGTH));
	const ct = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv, additionalData: wrapAAD(ctx) },
			key,
			bytes(plaintext)
		)
	);
	const out = new Uint8Array(1 + IV_LENGTH + ct.length);
	out[0] = WRAP_FORMAT;
	out.set(iv, 1);
	out.set(ct, 1 + IV_LENGTH);
	// Proof before commit: the blob is opened again, with the same key and context, before
	// anybody can store it. A wrap that does not give back what went in is never returned.
	await proveWrap(key, out, ctx, plaintext);
	return out;
}

/** Throws when `blob` does not open under `key` and `ctx` to exactly `plaintext`. */
async function proveWrap(
	key: CryptoKey,
	blob: Uint8Array,
	ctx: WrapContext,
	plaintext: Uint8Array
): Promise<void> {
	let again: Uint8Array | null = null;
	try {
		again = await unwrap(key, blob, ctx);
	} catch {
		// Reported below.
	}
	let same = again !== null && again.length === plaintext.length;
	for (let i = 0; same && i < plaintext.length; i++) same = again![i] === plaintext[i];
	again?.fill(0);
	if (!same) throw new Error('A wrapped key did not open again. Nothing was changed.');
}

/**
 * Open a format 2 blob. Fails when the blob is not format 2, was made under another key, or is
 * bound to a different owner, purpose, ref or version.
 */
export async function unwrap(
	key: CryptoKey,
	blob: Uint8Array,
	ctx: WrapContext
): Promise<Uint8Array> {
	if (!isWrapV2(blob)) throw new Error('Not a format 2 wrapped key');
	try {
		return new Uint8Array(
			await crypto.subtle.decrypt(
				{
					name: 'AES-GCM',
					iv: bytes(blob.subarray(1, 1 + IV_LENGTH)),
					additionalData: wrapAAD(ctx)
				},
				key,
				bytes(blob.subarray(1 + IV_LENGTH))
			)
		);
	} catch {
		// WebCrypto gives no reason, and there is no safe one to give: a wrong key, a moved blob
		// and a damaged blob must look the same.
		throw new Error('Wrapped key could not be opened');
	}
}

/** Wrap under the key derived from the root for `ctx.purpose`. */
export async function wrapWithRoot(
	root: Uint8Array,
	plaintext: Uint8Array,
	ctx: WrapContext
): Promise<Uint8Array> {
	return wrap(await deriveWrapKey(root, ctx.purpose), plaintext, ctx);
}

/** Open a blob wrapped under the key derived from the root for `ctx.purpose`. */
export async function unwrapWithRoot(
	root: Uint8Array,
	blob: Uint8Array,
	ctx: WrapContext
): Promise<Uint8Array> {
	return unwrap(await deriveWrapKey(root, ctx.purpose), blob, ctx);
}

/**
 * Drive link crypto (docs/architecture/README.md, Drive, "External links"), shared by the owner's
 * client and the public viewer. No session behind it.
 *
 *   https://<host>/s/<link id>#<secret: 32 random bytes, base64url>
 *
 *   ikm           = secret                                     (no passphrase)
 *   ikm           = secret ‖ Argon2id(passphrase, salt, params) (with one)
 *   recipient_key = HKDF-SHA256(ikm, salt = link id, info = "faral/drive-link/v1/key")
 *   auth          = HKDF-SHA256(ikm, salt = link id, info = "faral/drive-link/v1/auth")
 *
 * The fragment never reaches the server; the server keeps SHA-256(auth) and checks the auth value
 * on every request. Each link has its own key, link_kek, which wraps the node key (the link row);
 * recipient_kek is link_kek wrapped with recipient_key; manager_kek and manager_secret are
 * link_kek and the secret wrapped with the node key, for the owner. Every wrap is the key tree's
 * 61-byte format; the three link wraps have their own AAD: a 16-byte label, the link id, and the
 * node key version (0 for recipient_kek).
 */

import { argon2Hash, normalizeLinkPassphrase, type KeyParams } from '@faral/keys';
import { uuidBytes } from './key-wrap.js';

export const LINK_SECRET_LEN = 32;

const LABELS = {
	recipient: 'faral/dlink/rkek',
	managerKek: 'faral/dlink/mkek',
	managerSecret: 'faral/dlink/msec'
} as const;

export type LinkWrap = keyof typeof LABELS;

/** The AAD of one of a link's own wraps: label (16) ‖ link id (16) ‖ node key version (4). */
export function linkAAD(kind: LinkWrap, linkId: string, version: number): Uint8Array<ArrayBuffer> {
	const aad = new Uint8Array(16 + 16 + 4);
	aad.set(new TextEncoder().encode(LABELS[kind]), 0);
	aad.set(uuidBytes(linkId), 16);
	new DataView(aad.buffer).setUint32(32, version);
	return aad;
}

export function toBase64Url(data: Uint8Array): string {
	let s = '';
	for (let i = 0; i < data.length; i++) s += String.fromCharCode(data[i]);
	return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(text: string): Uint8Array<ArrayBuffer> {
	const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
	const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

/** The fragment secret from a link's URL fragment, or null when it isn't one. */
export function secretFromFragment(fragment: string): Uint8Array | null {
	try {
		const secret = fromBase64Url(fragment.replace(/^#/, ''));
		return secret.length === LINK_SECRET_LEN ? secret : null;
	} catch {
		return null;
	}
}

/** Argon2id of a link passphrase, as it goes into the ikm. */
export function passphraseHash(
	passphrase: string,
	salt: Uint8Array,
	params: KeyParams
): Promise<Uint8Array> {
	return argon2Hash(normalizeLinkPassphrase(passphrase), salt, params);
}

/** The ikm: the secret, and the passphrase's Argon2id output when the link has one. */
export function linkIkm(
	secret: Uint8Array,
	passphrase?: Uint8Array | null
): Uint8Array<ArrayBuffer> {
	const ikm = new Uint8Array(secret.length + (passphrase?.length ?? 0));
	ikm.set(secret, 0);
	if (passphrase) ikm.set(passphrase, secret.length);
	return ikm;
}

async function hkdf(
	ikm: Uint8Array<ArrayBuffer>,
	linkId: string,
	info: string
): Promise<Uint8Array<ArrayBuffer>> {
	const base = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
	const bits = await crypto.subtle.deriveBits(
		{
			name: 'HKDF',
			hash: 'SHA-256',
			salt: uuidBytes(linkId).slice(),
			info: new TextEncoder().encode(info)
		},
		base,
		256
	);
	return new Uint8Array(bits);
}

/** recipient_key (as a CryptoKey) and the auth value, from the ikm. */
export async function deriveLinkKeys(
	linkId: string,
	ikm: Uint8Array<ArrayBuffer>
): Promise<{ recipientKey: CryptoKey; auth: Uint8Array<ArrayBuffer> }> {
	const raw = await hkdf(ikm, linkId, 'faral/drive-link/v1/key');
	try {
		const recipientKey = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, [
			'encrypt',
			'decrypt'
		]);
		return { recipientKey, auth: await hkdf(ikm, linkId, 'faral/drive-link/v1/auth') };
	} finally {
		raw.fill(0);
	}
}

export async function sha256(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
	return new Uint8Array(await crypto.subtle.digest('SHA-256', data));
}

/**
 * The key tree's wrapping primitives, with no session behind them: the wrapped-key format, its
 * AAD, and the encodings. Shared by the owner's client (drive-keys), the link crypto and the
 * public link viewer, which runs without an account.
 *
 * Wrapped key: [1 byte format = 1][12 byte IV][AES-256-GCM(32 byte key) + 16 byte tag], 61 bytes.
 */

const WRAPPED_KEY_LEN = 61;
const WRAPPED_KEY_FORMAT = 1;
const AAD_LABEL = 'faral/dkey/v1';
const HOLDER_CODES: Record<string, number> = { root: 1, parent: 2, user: 3, link: 4, successor: 5 };

// --- Encoding ---

export function uuidBytes(id: string): Uint8Array {
	const hex = id.replace(/-/g, '');
	if (!/^[0-9a-fA-F]{32}$/.test(hex)) throw new Error(`Not a UUID: ${id}`);
	const out = new Uint8Array(16);
	for (let i = 0; i < 16; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
	return out;
}

export function toBase64(data: Uint8Array): string {
	let s = '';
	for (let i = 0; i < data.length; i++) s += String.fromCharCode(data[i]);
	return btoa(s);
}

export function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
	const bin = atob(b64);
	const out = new Uint8Array(bin.length);
	for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
	return out;
}

/**
 * The AAD of a wrapped node key: label (16 bytes, zero-padded), holder type (1), node id (16),
 * node key version (4, big-endian), holder id (16), holder key version (4; 0 for user and link).
 */
export function nodeKeyAAD(
	holderType: string,
	nodeId: string,
	version: number,
	holderId: string,
	holderVersion: number
): Uint8Array<ArrayBuffer> {
	const code = HOLDER_CODES[holderType];
	if (!code) throw new Error(`Unknown holder type: ${holderType}`);
	const aad = new Uint8Array(16 + 1 + 16 + 4 + 16 + 4);
	aad.set(new TextEncoder().encode(AAD_LABEL), 0);
	aad[16] = code;
	aad.set(uuidBytes(nodeId), 17);
	const view = new DataView(aad.buffer);
	view.setUint32(33, version);
	aad.set(uuidBytes(holderId), 37);
	view.setUint32(53, holderVersion);
	return aad;
}

export async function wrapNodeKey(
	raw: Uint8Array,
	holderKey: CryptoKey,
	aad: Uint8Array<ArrayBuffer>
): Promise<Uint8Array> {
	if (raw.length !== 32) throw new Error('A node key is 32 bytes');
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ct = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv, additionalData: aad },
			holderKey,
			raw.slice()
		)
	);
	const out = new Uint8Array(1 + 12 + ct.length);
	out[0] = WRAPPED_KEY_FORMAT;
	out.set(iv, 1);
	out.set(ct, 13);
	return out;
}

export async function unwrapNodeKey(
	wrapped: Uint8Array,
	holderKey: CryptoKey,
	aad: Uint8Array<ArrayBuffer>
): Promise<Uint8Array> {
	if (wrapped.length !== WRAPPED_KEY_LEN || wrapped[0] !== WRAPPED_KEY_FORMAT) {
		throw new Error('Malformed wrapped node key');
	}
	const raw = new Uint8Array(
		await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: wrapped.slice(1, 13), additionalData: aad },
			holderKey,
			wrapped.slice(13)
		)
	);
	if (raw.length !== 32) throw new Error('Malformed node key');
	return raw;
}

export function importNodeKey(raw: Uint8Array): Promise<CryptoKey> {
	return crypto.subtle.importKey('raw', raw.slice(), { name: 'AES-GCM' }, false, [
		'encrypt',
		'decrypt'
	]);
}

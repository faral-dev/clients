export function toBase64(data: Uint8Array): string {
	let binary = '';
	for (const byte of data) binary += String.fromCharCode(byte);
	return btoa(binary);
}

export function fromBase64(s: string): Uint8Array {
	const binary = atob(s);
	const out = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
	return out;
}

/** Prepend IV bytes to ciphertext, matching the legacy recovery-blob layout. */
export function concatIVCiphertext(iv: Uint8Array, ciphertext: Uint8Array): Uint8Array {
	const out = new Uint8Array(iv.length + ciphertext.length);
	out.set(iv, 0);
	out.set(ciphertext, iv.length);
	return out;
}

/** Split a legacy (IV || ciphertext) blob back into its parts. */
export function splitIVCiphertext(
	blob: Uint8Array,
	ivLength = 12
): { iv: Uint8Array; ciphertext: Uint8Array } {
	return { iv: blob.slice(0, ivLength), ciphertext: blob.slice(ivLength) };
}

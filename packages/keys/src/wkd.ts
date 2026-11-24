const Z_BASE_32 = 'ybndrfg8ejkmcpqxot1uwisza345h769';

function zBase32Encode(data: Uint8Array): string {
	let result = '';
	let buffer = 0;
	let bitsLeft = 0;

	for (const byte of data) {
		buffer = (buffer << 8) | byte;
		bitsLeft += 8;
		while (bitsLeft >= 5) {
			bitsLeft -= 5;
			result += Z_BASE_32[(buffer >> bitsLeft) & 0x1f];
		}
	}
	if (bitsLeft > 0) {
		result += Z_BASE_32[(buffer << (5 - bitsLeft)) & 0x1f];
	}
	return result;
}

/** WKD advanced discovery hash: z-base-32 of SHA-1 of the lowercased local-part. */
export async function wkdHash(localPart: string): Promise<string> {
	const data = new TextEncoder().encode(localPart.toLowerCase());
	const hashBuf = await crypto.subtle.digest('SHA-1', data);
	return zBase32Encode(new Uint8Array(hashBuf));
}

/**
 * SRP-6a client implementation.
 *
 * Uses the RFC 5054 2048-bit group (N, g=2) and SHA-256.
 * The private exponent x is derived via Argon2id on the client side.
 * All big-integer arithmetic uses native JavaScript BigInt.
 */

// RFC 5054 2048-bit safe prime N (hex).
const N_HEX =
	'AC6BDB41324A9A9BF166DE5E1389582FAF72B6651987EE07FC3192943DB56050' +
	'A37329CBB4A099ED8193E0757767A13DD52312AB4B03310DCD7F48A9DA04FD50' +
	'E8083969EDB767B0CF6095179A163AB3661A05FBD5FAAAE82918A9962F0B93B8' +
	'55F97993EC975EEAA80D740ADBF4FF747359D041D5C33EA71D281E446B14773B' +
	'CA97B43A23FB801676BD207A436C6481F1D2B9078717461A5B9D32E688F87748' +
	'544523B524B0D57D5EA77A2775D2ECFA032CFBDBF52FB3786160279004E57AE6' +
	'AF874E7303CE53299CCC041C7BC308D82A5698F3A8D0C38271AE35F8E9DBFBB6' +
	'94B5C803D89F7AE435DE236D525F54759B65E372FCD68EF20FA7111F9E4AFF73';

const N = BigInt('0x' + N_HEX);
const g = 2n;

// Byte length of N for padding.
const N_LEN = N_HEX.length / 2; // 256 bytes

// --- Helpers ---

function bigintToBytes(n: bigint): Uint8Array {
	let hex = n.toString(16);
	if (hex.length % 2 !== 0) hex = '0' + hex;
	const bytes = new Uint8Array(hex.length / 2);
	for (let i = 0; i < bytes.length; i++) {
		bytes[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
	}
	return bytes;
}

function bytesToBigint(bytes: Uint8Array): bigint {
	if (bytes.length === 0) return 0n;
	let hex = '';
	for (const b of bytes) hex += b.toString(16).padStart(2, '0');
	return BigInt('0x' + hex);
}

/** Zero-pad to N_LEN bytes (big-endian). */
function pad(n: bigint): Uint8Array {
	const bytes = bigintToBytes(n);
	if (bytes.length >= N_LEN) return bytes;
	const out = new Uint8Array(N_LEN);
	out.set(bytes, N_LEN - bytes.length);
	return out;
}

/** Concatenate Uint8Arrays. */
function concat(...arrays: Uint8Array[]): Uint8Array {
	const total = arrays.reduce((s, a) => s + a.length, 0);
	const result = new Uint8Array(total);
	let offset = 0;
	for (const a of arrays) {
		result.set(a, offset);
		offset += a.length;
	}
	return result;
}

/** SHA-256 hash. */
async function H(...data: Uint8Array[]): Promise<Uint8Array> {
	const buf = concat(...data);
	const hash = await crypto.subtle.digest('SHA-256', buf.buffer.slice(0) as ArrayBuffer);
	return new Uint8Array(hash);
}

/** SHA-256 hash → BigInt. */
async function HInt(...data: Uint8Array[]): Promise<bigint> {
	return bytesToBigint(await H(...data));
}

/** Modular exponentiation: base^exp mod mod. */
function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
	if (mod === 1n) return 0n;
	let result = 1n;
	base = ((base % mod) + mod) % mod;
	while (exp > 0n) {
		if (exp & 1n) {
			result = (result * base) % mod;
		}
		exp >>= 1n;
		base = (base * base) % mod;
	}
	return result;
}

/** Compute k = H(pad(N), pad(g)). */
async function computeK(): Promise<bigint> {
	return HInt(pad(N), pad(g));
}

// --- Public API ---

export interface SRPClientSession {
	a: bigint; // client private ephemeral (secret)
	A: Uint8Array; // client public ephemeral (sent to server)
}

export interface SRPProof {
	M1: Uint8Array; // client proof
	K: Uint8Array; // shared session key (for M2 verification)
}

/** Generate the client's ephemeral key pair (a, A). */
export function generateEphemeral(): SRPClientSession {
	const aBytes = crypto.getRandomValues(new Uint8Array(32));
	const a = bytesToBigint(aBytes);
	const A = modPow(g, a, N);
	return { a, A: pad(A) };
}

/**
 * Compute the client proof M1 and shared key K.
 *
 * @param identity  User's email (lowercase)
 * @param x         Private exponent derived from Argon2id(password, srpSalt)
 * @param salt      SRP salt (from server)
 * @param a         Client private ephemeral
 * @param A         Client public ephemeral
 * @param B         Server public ephemeral (from server)
 */
export async function computeProof(
	identity: string,
	x: Uint8Array,
	salt: Uint8Array,
	a: bigint,
	A: Uint8Array,
	B: Uint8Array
): Promise<SRPProof> {
	const ABig = bytesToBigint(A);
	const BBig = bytesToBigint(B);
	const xBig = bytesToBigint(x);

	// RFC 5054, 2.5.3: the client must abort if B % N is zero. With such a B the shared secret
	// does not depend on the password, so a server (or anyone in its place) could make a session
	// key without knowing the verifier.
	if (BBig % N === 0n) throw new Error('SRP: server value B is zero modulo N');

	// u = H(pad(A), pad(B))
	const u = await HInt(pad(ABig), pad(BBig));
	if (u === 0n) throw new Error('SRP: computed u == 0');

	// k = H(pad(N), pad(g))
	const k = await computeK();

	// S = (B - k * g^x mod N) ^ (a + u*x) mod N
	const gx = modPow(g, xBig, N);
	const kgx = (k * gx) % N;
	const diff = (((BBig - kgx) % N) + N) % N;
	const exp = a + u * xBig;
	const S = modPow(diff, exp, N);

	// K = H(S)
	const K = await H(pad(S));

	// M1 = H(H(N) XOR H(g), H(I), salt, pad(A), pad(B), K)
	const hN = await H(pad(N));
	const hg = await H(pad(g));
	const xor = new Uint8Array(hN.length);
	for (let i = 0; i < hN.length; i++) xor[i] = hN[i] ^ hg[i];

	const hI = await H(new TextEncoder().encode(identity));
	const M1 = await H(xor, hI, salt, pad(ABig), pad(BBig), K);

	return { M1, K };
}

/**
 * Verify the server's proof M2.
 */
export async function verifyServerProof(
	A: Uint8Array,
	M1: Uint8Array,
	K: Uint8Array,
	serverM2: Uint8Array
): Promise<boolean> {
	const ABig = bytesToBigint(A);
	const expectedM2 = await H(pad(ABig), M1, K);
	if (expectedM2.length !== serverM2.length) return false;
	let v = 0;
	for (let i = 0; i < expectedM2.length; i++) v |= expectedM2[i] ^ serverM2[i];
	return v === 0;
}

/**
 * Compute the SRP verifier v = g^x mod N.
 * Used during registration.
 */
export function computeVerifier(x: Uint8Array): Uint8Array {
	const xBig = bytesToBigint(x);
	const v = modPow(g, xBig, N);
	return bigintToBytes(v);
}

// Re-export for convenience
export { bigintToBytes, bytesToBigint };

/** The group modulus (RFC 5054, 2048-bit group). */
export const SRP_N = N;

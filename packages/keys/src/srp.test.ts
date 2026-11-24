import { describe, expect, it } from 'vitest';
import {
	bigintToBytes,
	bytesToBigint,
	computeProof,
	computeVerifier,
	generateEphemeral,
	SRP_N,
	verifyServerProof
} from './srp.js';

// The browser half of SRP-6a must agree bit for bit with the KMS's Go server
// (internal/auth/srp). The vector below was produced by that server: given the same password
// exponent x, salt and client ephemeral a, it answered B, derived K, expected M1 and returned M2.
// If either side drifts — padding, hash order, the k multiplier — no one can sign in, so the
// client is checked against the server's own numbers rather than against itself.

const hex = (h: string) => new Uint8Array(h.match(/../g)!.map((b) => parseInt(b, 16)));
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

const identity = 'zq1-alba@faralmail.com';
const x = hex('0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff0');
const salt = hex('a1b2c3d4e5f60718293a4b5c6d7e8f90');
const a = BigInt('0x6b8b4567327b23c6643c98696633487374b0dc5119495cff2ae8944a625558ec');

const goServer = {
	B: hex(
		'a3a9f4cbdbc1d3fbeec7139e245e1c40d1c04cd5bb7b4dc9f7de90e5ab4f56d36ef8930f7a8d66515d9c84682f5c9baf7214b06390ae8cbc549cd8daa802a2d16be6bc40e6359a32101b65238ed840958d37dfea7902699bf1576c8ad98894e8a4097771b52a51516acc6c2759913164c918c1911877a76eed74be74ffb76588b678b3801651c3604edefb09f44fccda0e66aca6f7ad7fbcc8833b3cb66657f8b65aa55a9dd39c5e95e335bf41b8ff9545c12d60bf76639f0ac43608a84e276f8034b7aca60dea69cc5371fcf446e152aac3d98aa2be20a0fcd99ad06d56dd6a6b6dd87bf39f82eca7f2ef002425cba48ca90ce6c84988a4d771f9057fc412b8'
	),
	K: 'd2382cbcc51b61d3d5b8fbffdf485c5317ee231ddc08cd29a3f636943472ac23',
	M1: 'c709954ac865fa191978ec13bf75cc534cc296700f2dffaa74c02942bb4a7a84',
	M2: hex('d999386a4dd32be326a81ec1b12a54a67ded92bc743d90648d946c01c7891108'),
	V: '5897957ebee6b5828ae6778837141e4ac5e84f6c5d63f0adce48135c3dca9ef0a4c07b8668675a5c60b16e50718b973fb59084cf5faeb1446119f66ac974fd36e69c4e0754a3c1e2a902dab4b14236f48dd02ef9a2eb6e48224846f332a4d29505d647c681ccd83b889868f4d4fb1f65e23366b48660f6c2c22a80120f73b22d9637f8a19c065fdc4e62e86f5e189cf41dbcecd8eb70832e7e618623b98af2063e6228f95d313c39792209a0c5357da3b5614e81841371a9bb447fc5c8ece920c509aab4d7a50f68f3e18965aca48797b9a30250d055f5c29b85ae768f0cb2bbe0a3262c7207bb05416124469f0889957891978dc9c0a5a38cf95dfd3647b609'
};

// A = g^a mod N, padded to 256 bytes, as the client sends it.
async function clientA(): Promise<Uint8Array> {
	const N = BigInt(
		'0xAC6BDB41324A9A9BF166DE5E1389582FAF72B6651987EE07FC3192943DB56050A37329CBB4A099ED8193E0757767A13DD52312AB4B03310DCD7F48A9DA04FD50E8083969EDB767B0CF6095179A163AB3661A05FBD5FAAAE82918A9962F0B93B855F97993EC975EEAA80D740ADBF4FF747359D041D5C33EA71D281E446B14773BCA97B43A23FB801676BD207A436C6481F1D2B9078717461A5B9D32E688F87748544523B524B0D57D5EA77A2775D2ECFA032CFBDBF52FB3786160279004E57AE6AF874E7303CE53299CCC041C7BC308D82A5698F3A8D0C38271AE35F8E9DBFBB694B5C803D89F7AE435DE236D525F54759B65E372FCD68EF20FA7111F9E4AFF73'
	);
	let r = 1n;
	let base = 2n;
	let e = a;
	while (e > 0n) {
		if (e & 1n) r = (r * base) % N;
		base = (base * base) % N;
		e >>= 1n;
	}
	const bytes = bigintToBytes(r);
	const out = new Uint8Array(256);
	out.set(bytes, 256 - bytes.length);
	return out;
}

describe('SRP-6a client against the Go server', () => {
	it('derives the verifier the server stores', () => {
		expect(toHex(computeVerifier(x))).toBe(goServer.V);
	});

	it('produces the proof and session key the server expects', async () => {
		const { M1, K } = await computeProof(identity, x, salt, a, await clientA(), goServer.B);
		expect(toHex(M1)).toBe(goServer.M1);
		expect(toHex(K)).toBe(goServer.K);
	});

	it("accepts the server's proof", async () => {
		const A = await clientA();
		const { M1, K } = await computeProof(identity, x, salt, a, A, goServer.B);
		expect(await verifyServerProof(A, M1, K, goServer.M2)).toBe(true);
	});

	it('a wrong password yields a proof the server rejects and a key it does not share', async () => {
		const wrongX = hex('0f1e2d3c4b5a69788796a5b4c3d2e1f00112233445566778899aabbccddeeff1');
		const A = await clientA();
		const { M1, K } = await computeProof(identity, wrongX, salt, a, A, goServer.B);
		expect(toHex(M1)).not.toBe(goServer.M1);
		expect(toHex(K)).not.toBe(goServer.K);
		// And the server's proof does not verify against the wrong key.
		expect(await verifyServerProof(A, M1, K, goServer.M2)).toBe(false);
	});

	it('the identity is part of the proof', async () => {
		const { M1 } = await computeProof(
			'zq4-mox@faralmail.com',
			x,
			salt,
			a,
			await clientA(),
			goServer.B
		);
		expect(toHex(M1)).not.toBe(goServer.M1);
	});

	it('rejects a server proof of the wrong length or with a flipped bit', async () => {
		const A = await clientA();
		const { M1, K } = await computeProof(identity, x, salt, a, A, goServer.B);
		expect(await verifyServerProof(A, M1, K, goServer.M2.slice(1))).toBe(false);
		const tampered = goServer.M2.slice();
		tampered[31] ^= 1;
		expect(await verifyServerProof(A, M1, K, tampered)).toBe(false);
	});

	it('stops when the server value B is zero modulo N (RFC 5054, 2.5.4)', async () => {
		const A = await clientA();
		for (const B of [0n, SRP_N, 2n * SRP_N]) {
			await expect(computeProof(identity, x, salt, a, A, bigintToBytes(B))).rejects.toThrow(
				/zero modulo N/
			);
		}
		await expect(computeProof(identity, x, salt, a, A, new Uint8Array(256))).rejects.toThrow(
			/zero modulo N/
		);
	});
});

describe('SRP ephemerals and encoding', () => {
	it('generates a fresh, padded public ephemeral each time', () => {
		const one = generateEphemeral();
		const two = generateEphemeral();
		expect(one.A).toHaveLength(256);
		expect(one.a).not.toBe(two.a);
		expect(toHex(one.A)).not.toBe(toHex(two.A));
		expect(one.a > 0n).toBe(true);
	});

	it('round-trips big integers through bytes', () => {
		for (const n of [1n, 255n, 256n, 0xabcdef0123456789n]) {
			expect(bytesToBigint(bigintToBytes(n))).toBe(n);
		}
		expect(bytesToBigint(new Uint8Array())).toBe(0n);
		expect(bigintToBytes(0xabcn)).toEqual(new Uint8Array([0x0a, 0xbc]));
	});
});

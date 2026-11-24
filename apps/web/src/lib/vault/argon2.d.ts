declare module 'argon2-browser/dist/argon2-bundled.min.js' {
	interface Argon2HashOptions {
		pass: string | Uint8Array;
		salt: Uint8Array;
		time?: number;
		mem?: number;
		parallelism?: number;
		hashLen?: number;
		type?: number;
	}

	interface Argon2Result {
		hash: Uint8Array;
		hashHex: string;
		encoded: string;
	}

	const argon2: {
		hash(options: Argon2HashOptions): Promise<Argon2Result>;
	};

	export default argon2;
}

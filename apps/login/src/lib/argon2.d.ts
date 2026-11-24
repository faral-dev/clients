declare module 'argon2-browser/dist/argon2-bundled.min.js' {
	interface Argon2Result {
		hash: ArrayBuffer;
		hashHex: string;
		encoded: string;
	}

	interface Argon2Options {
		pass: string | Uint8Array;
		salt: string | Uint8Array;
		time?: number;
		mem?: number;
		parallelism?: number;
		hashLen?: number;
		type?: number;
	}

	const argon2: {
		hash(options: Argon2Options): Promise<Argon2Result>;
	};

	export default argon2;
}

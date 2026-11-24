import { describe, expect, it, vi } from 'vitest';

// The WebAssembly Argon2 build does not load under the test runner, and the point here is which
// parameters reach it, so the module is replaced by a recorder.
const hash = vi.hoisted(() =>
	vi.fn(async (opts: Record<string, unknown>) => ({ hash: new Uint8Array(32).fill(1), opts }))
);
vi.mock('argon2-browser/dist/argon2-bundled.min.js', () => ({ default: { hash } }));

import { defaultKeyParams, srpSecret } from './passphrase.js';

describe('srpSecret', () => {
	it('always derives x with the default Argon2id parameters', async () => {
		const salt = new Uint8Array(16).fill(7);
		const x = await srpSecret('correct horse', salt);
		expect(x).toHaveLength(32);
		expect(hash).toHaveBeenCalledTimes(1);
		expect(hash.mock.calls[0][0]).toMatchObject({
			pass: 'correct horse',
			salt,
			...defaultKeyParams(),
			hashLen: 32,
			type: 2
		});
	});

	// The client sends g^x to the server. If the server could choose the parameters, it could
	// ask for a derivation cheap enough to test password guesses against.
	it('takes no parameters from the caller', () => {
		expect(srpSecret.length).toBe(2);
	});
});

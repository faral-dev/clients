import { describe, expect, it } from 'vitest';
import { defaultKeyParams, keyParamsWithFloor } from './passphrase.js';

// The KDF parameters come from the server. A malicious server could return weak ones and so
// cheapen an offline attack on the Master-key blob; the client never derives below the defaults.
describe('keyParamsWithFloor', () => {
	it('uses the defaults when the server sends nothing', () => {
		expect(keyParamsWithFloor(undefined)).toEqual(defaultKeyParams());
		expect(keyParamsWithFloor(null)).toEqual(defaultKeyParams());
		expect(keyParamsWithFloor({})).toEqual(defaultKeyParams());
	});

	it('raises weak parameters to the defaults', () => {
		expect(keyParamsWithFloor({ time: 1, mem: 8, parallelism: 0 })).toEqual(defaultKeyParams());
	});

	it('keeps stronger parameters', () => {
		expect(keyParamsWithFloor({ time: 4, mem: 131072, parallelism: 2 })).toEqual({
			time: 4,
			mem: 131072,
			parallelism: 2
		});
	});

	it('refuses parameters large enough to hang or exhaust the browser', () => {
		for (const huge of [{ time: 1_000_000 }, { mem: 2 ** 31 }, { parallelism: 4096 }]) {
			expect(() => keyParamsWithFloor(huge), JSON.stringify(huge)).toThrow(/out of range/);
		}
		expect(keyParamsWithFloor({ time: 16, mem: 1024 * 1024, parallelism: 8 })).toEqual({
			time: 16,
			mem: 1024 * 1024,
			parallelism: 8
		});
	});

	it('treats a value that is not a whole number as absent', () => {
		expect(keyParamsWithFloor({ time: 3.5, mem: 65536.5, parallelism: 1.5 })).toEqual(
			defaultKeyParams()
		);
	});

	it('ignores values that are not finite numbers', () => {
		const junk = { time: '9', mem: Number.NaN, parallelism: Infinity } as unknown as Parameters<
			typeof keyParamsWithFloor
		>[0];
		expect(keyParamsWithFloor(junk)).toEqual(defaultKeyParams());
	});
});

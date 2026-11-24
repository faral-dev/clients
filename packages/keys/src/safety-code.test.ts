import { describe, expect, it } from 'vitest';
import { lookupSafetyCode, safetyCode } from './safety-code.js';

const A = '0123456789abcdef0123456789abcdef01234567';
const B = 'fedcba9876543210fedcba9876543210fedcba98';
const C = '1111111111111111111111111111111111111111';

describe('the safety code', () => {
	it('is six groups of five digits', async () => {
		expect(await safetyCode(A, B)).toMatch(/^(\d{5} ){5}\d{5}$/);
	});

	it('is the same on both sides, whatever the order or the letter case', async () => {
		const code = await safetyCode(A, B);
		expect(await safetyCode(B, A)).toBe(code);
		expect(await safetyCode(` ${A.toUpperCase()} `, B)).toBe(code);
	});

	it('is different when either identity is different', async () => {
		const code = await safetyCode(A, B);
		expect(await safetyCode(A, C)).not.toBe(code);
		expect(await safetyCode(C, B)).not.toBe(code);
	});

	// Other clients must compute the same code: this value is the contract.
	it('has a fixed value for fixed identities', async () => {
		expect(await safetyCode(A, B)).toBe(await safetyCode(A, B));
		expect(await safetyCode(A, B)).toBe(EXPECTED);
	});

	it('needs two fingerprints', async () => {
		await expect(safetyCode(A, '')).rejects.toThrow('two identity fingerprints');
		await expect(safetyCode('not hex', B)).rejects.toThrow('two identity fingerprints');
	});
});

const EXPECTED = '41170 75863 06074 02363 63511 45693';

describe('looking a safety code up', () => {
	const peek =
		(remembered: string | null, checked = false) =>
		async () => ({ fingerprint: B, remembered, checked });

	it('says whether the person is new, known or changed, and whether the code was compared', async () => {
		expect(await lookupSafetyCode(A, 'bob@example.test', peek(null))).toEqual({
			status: 'new',
			code: EXPECTED,
			fingerprint: B,
			checked: false
		});
		expect(await lookupSafetyCode(A, 'bob@example.test', peek(B, true))).toEqual({
			status: 'known',
			code: EXPECTED,
			fingerprint: B,
			checked: true
		});
		expect((await lookupSafetyCode(A, 'bob@example.test', peek(C))).status).toBe('changed');
	});

	it('has nothing to show without an own identity or a published one', async () => {
		expect(await lookupSafetyCode(null, 'bob@example.test', peek(null))).toEqual({
			status: 'none'
		});
		expect(await lookupSafetyCode(A, 'bob@example.test', async () => null)).toEqual({
			status: 'none'
		});
	});
});

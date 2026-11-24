import { describe, it, expect } from 'vitest';
import { wkdHash } from './wkd.js';

describe('wkdHash', () => {
	it('produces a z-base-32 encoded SHA-1 hash', async () => {
		const hash = await wkdHash('alice');
		expect(hash).toBeTruthy();
		// z-base-32 only uses these characters
		expect(hash).toMatch(/^[ybndrfg8ejkmcpqxot1uwisza345h769]+$/);
	});

	it('is case-insensitive', async () => {
		const a = await wkdHash('Alice');
		const b = await wkdHash('alice');
		expect(a).toBe(b);
	});
});

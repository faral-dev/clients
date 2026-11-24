import { describe, expect, it } from 'vitest';
import { isoDurationFromMs } from './date';

describe('isoDurationFromMs', () => {
	it('writes hours and minutes, leaving out a zero part', () => {
		expect(isoDurationFromMs(90 * 60_000)).toBe('PT1H30M');
		expect(isoDurationFromMs(2 * 3_600_000)).toBe('PT2H');
		expect(isoDurationFromMs(45 * 60_000)).toBe('PT45M');
	});

	it('writes PT0M for less than a minute, not the invalid "PT"', () => {
		expect(isoDurationFromMs(30_000)).toBe('PT0M');
		expect(isoDurationFromMs(0)).toBe('PT0M');
	});
});

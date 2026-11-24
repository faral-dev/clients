import { describe, expect, it } from 'vitest';
import { AVATAR_COLORS, avatarColor, avatarInitial } from './avatar';

describe('avatarColor', () => {
	it('is stable for the same key, so a person keeps their colour everywhere', () => {
		expect(avatarColor('alice@faral.io')).toBe(avatarColor('alice@faral.io'));
	});

	it('always picks from the palette, including for empty and long keys', () => {
		for (const key of ['', 'a', 'alice@faral.io', 'x'.repeat(10_000), '名前', '🙂']) {
			expect(AVATAR_COLORS).toContain(avatarColor(key));
		}
	});

	it('spreads different people over the palette', () => {
		const colours = new Set(Array.from({ length: 64 }, (_, i) => avatarColor(`user${i}@faral.io`)));
		expect(colours.size).toBeGreaterThan(4);
	});
});

describe('avatarInitial', () => {
	it('uses the first letter of the display name, upper-cased', () => {
		expect(avatarInitial('bob Smith', 'bob@faral.io')).toBe('B');
	});

	it('falls back to the email when there is no real name', () => {
		expect(avatarInitial('', 'carol@faral.io')).toBe('C');
		// Some senders only have their address as the "name".
		expect(avatarInitial('dave@faral.io', 'dave@faral.io')).toBe('D');
	});

	it('returns an empty string when there is nothing to show', () => {
		expect(avatarInitial('', '')).toBe('');
	});
});

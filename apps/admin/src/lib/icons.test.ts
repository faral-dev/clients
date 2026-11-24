import { expect, it } from 'vitest';
import * as icons from './icons.js';

it('every navigation icon is a non-empty SVG path', () => {
	for (const [name, value] of Object.entries(icons)) {
		expect(name).toMatch(/^ICON_/);
		expect(typeof value).toBe('string');
		expect(value.length).toBeGreaterThan(0);
	}
});

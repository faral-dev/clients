import { describe, expect, it } from 'vitest';
import { validateLink } from './link';

describe('validateLink', () => {
	it('accepts web and mail links, and empty (remove the link)', () => {
		expect(validateLink('https://faral.io/x')).toBeNull();
		expect(validateLink('http://example.test')).toBeNull();
		expect(validateLink('mailto:a@b.test')).toBeNull();
		expect(validateLink('  ')).toBeNull();
	});

	it('refuses links that run script or carry data, and bare words', () => {
		for (const bad of [
			'javascript:alert(1)',
			'data:text/html,<b>x</b>',
			'faral.io',
			'https://a b'
		]) {
			expect(validateLink(bad)).toMatch(/starts with/);
		}
	});
});

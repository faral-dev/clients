import { describe, it, expect } from 'vitest';
import { stripTrailingSignature } from './compose.svelte.js';

describe('stripTrailingSignature', () => {
	it('returns text unchanged when no separator is present', () => {
		const body = 'Hi Alice,\n\nHope you had a great weekend.';
		expect(stripTrailingSignature(body)).toBe(body);
	});

	it('strips a standard RFC 3676 signature block', () => {
		const body = 'Hi Alice,\n\nHope you had a great weekend.\n\n-- \nJW\nFaral';
		expect(stripTrailingSignature(body)).toBe('Hi Alice,\n\nHope you had a great weekend.');
	});

	it('handles a single-paragraph body with a signature', () => {
		const body = 'Quick note.\n\n-- \nJW';
		expect(stripTrailingSignature(body)).toBe('Quick note.');
	});

	it('keeps internal "-- " sequences that are not on their own line', () => {
		const body = 'See clause 2 -- it covers this.\n\nThanks';
		expect(stripTrailingSignature(body)).toBe(body);
	});

	it('splits on the LAST separator when more than one is present', () => {
		const body = 'Intro\n\n-- \nQuoted sig from forwarded mail\n\n-- \nMy sig';
		expect(stripTrailingSignature(body)).toBe('Intro\n\n-- \nQuoted sig from forwarded mail');
	});

	it('returns empty input unchanged', () => {
		expect(stripTrailingSignature('')).toBe('');
	});
});

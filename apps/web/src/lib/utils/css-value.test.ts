import { describe, expect, it } from 'vitest';
import { cssDeclaration, cssFontFamily, cssValue } from './css-value.js';

describe('a CSS value from stored content', () => {
	it.each([
		'1.5',
		'12pt',
		'#ff0000',
		'rgb(10, 20, 30)',
		'rgba(0,0,0,.5)',
		'bold',
		'calc(100% - 4px)',
		'underline line-through'
	])('keeps %s', (value) => expect(cssValue(value)).toBe(value));

	it('keeps a number', () => {
		expect(cssValue(1.15)).toBe('1.15');
		expect(cssValue(Number.NaN)).toBeNull();
	});

	// What a person with edit rights could store to reach every reader of the document.
	it.each([
		'1; position:fixed; inset:0',
		'red; background:url(https://evil.test/x)',
		'url(https://evil.test/x)',
		'image-set("https://evil.test/x" 1x)',
		'expression(alert(1))',
		'red !important',
		'red} body{display:none',
		'r\\65 d',
		'red /* x */',
		'var(--x)',
		'',
		'x'.repeat(201)
	])('refuses %s', (value) => expect(cssValue(value)).toBeNull());

	it('refuses what is not text or a number', () => {
		expect(cssValue(null)).toBeNull();
		expect(cssValue({ toString: () => 'red' })).toBeNull();
	});

	it('makes a declaration, or nothing', () => {
		expect(cssDeclaration('line-height', '1.5')).toBe('line-height:1.5');
		expect(cssDeclaration('line-height', '1; position:fixed')).toBe('');
	});

	it('keeps a font name and refuses one that leaves its quotes', () => {
		expect(cssFontFamily('Noto Sans, Arial')).toBe('Noto Sans, Arial');
		expect(cssFontFamily('Yu Gothic UI')).toBe('Yu Gothic UI');
		expect(cssFontFamily('x"; position:fixed')).toBeNull();
		expect(cssFontFamily("x', url(evil)")).toBeNull();
	});
});

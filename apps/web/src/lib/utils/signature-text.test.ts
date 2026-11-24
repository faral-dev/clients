import { describe, expect, it } from 'vitest';
import { signatureText } from './signature-text';

describe('signatureText', () => {
	it('keeps the text and drops the markup', () => {
		expect(signatureText('<p style="margin:0"><strong>Ann</strong></p><p>Engineer</p>')).toBe(
			'AnnEngineer'
		);
	});

	it('decodes the middle dot and ampersand the templates write', () => {
		expect(
			signatureText('<p>+31 20 · <a href="https://x.test">x.test</a></p>'.replace('·', '&middot;'))
		).toBe('+31 20 · x.test');
		expect(signatureText('<p>Smith &amp; Sons</p>')).toBe('Smith & Sons');
	});

	it('decodes an escaped ampersand once, so text that shows an entity keeps it', () => {
		expect(signatureText('<p>&amp;lt;b&amp;gt;</p>')).toBe('&lt;b&gt;');
	});

	it('trims surrounding whitespace and is empty for an empty signature', () => {
		expect(signatureText('  <div> Ann </div>\n')).toBe('Ann');
		expect(signatureText('')).toBe('');
	});
});

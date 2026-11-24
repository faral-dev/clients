import { describe, expect, it } from 'vitest';
import { cellStyleCss } from './sheet-presentation.js';

// A person with edit rights writes the stored sheet. No value of a cell style may add a
// declaration of its own or load an address.
describe('a cell style from a stored sheet', () => {
	it('uses no value that carries another declaration or a request', () => {
		const css = cellStyleCss({
			align: 'left; position:fixed' as never,
			fontFamily: 'x"; position:fixed; inset:0',
			fontSize: '12pt; position:fixed' as never,
			color: 'red; background:url(https://evil.test/x)',
			bgColor: 'image-set("https://evil.test/x" 1x)',
			valign: 'top; position:fixed' as never,
			borders: {
				top: { style: 'thin', color: 'red; position:fixed' },
				'left; position:fixed': { style: 'thin', color: '#000000' }
			} as never
		});
		expect(css).not.toContain('position');
		expect(css).not.toContain('evil.test');
		expect(css).not.toContain('url(');
		expect(css).toContain('text-align:left');
		expect(css).toContain('border-top:1px solid currentColor');
	});

	it('keeps the ordinary look of a cell', () => {
		const css = cellStyleCss({
			align: 'center',
			bold: true,
			fontFamily: 'Noto Sans',
			fontSize: 11,
			color: '#112233',
			bgColor: 'rgb(1, 2, 3)',
			valign: 'bottom',
			borders: { bottom: { style: 'double', color: '#445566' } }
		} as never);
		expect(css).toContain('text-align:center');
		expect(css).toContain('font-weight:700');
		expect(css).toContain('font-family:"Noto Sans",sans-serif');
		expect(css).toContain('font-size:11pt');
		expect(css).toContain('color:#112233');
		expect(css).toContain('background-color:rgb(1, 2, 3)');
		expect(css).toContain('align-items:flex-end');
		expect(css).toContain('border-bottom:2px double #445566');
	});
});

// @vitest-environment jsdom
import { it, expect } from 'vitest';
import { applyDocxPresentation } from './docx-presentation';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const source = (body: string) => `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`;
it('resolves inherited custom headings, font sizes and paragraph spacing', () => {
	const styles = `<w:styles xmlns:w="${W}"><w:style w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:sz w:val="32"/></w:rPr><w:pPr><w:spacing w:after="240" w:line="276"/></w:pPr></w:style><w:style w:styleId="Custom"><w:basedOn w:val="Heading1"/><w:rPr><w:color w:val="123456"/></w:rPr></w:style></w:styles>`;
	const html = applyDocxPresentation(
		'<p>Heading</p>',
		source('<w:p><w:pPr><w:pStyle w:val="Custom"/></w:pPr><w:r><w:t>Heading</w:t></w:r></w:p>'),
		styles
	);
	const el = new DOMParser().parseFromString(html, 'text/html').querySelector('h1')! as HTMLElement;
	expect(el.style.fontSize).toBe('16pt');
	expect(el.style.marginBottom).toBe('12pt');
	expect(el.style.lineHeight).toBe('1.15');
	expect(el.style.color).toBe('rgb(18, 52, 86)');
});
it('keeps text on both sides of an explicit page break', () => {
	const html = applyDocxPresentation(
		'<p>Before<br class="faral-page-break">After</p>',
		source(''),
		''
	);
	const doc = new DOMParser().parseFromString(html, 'text/html');
	expect(Array.from(doc.body.children).map((el) => el.textContent)).toEqual([
		'Before',
		'',
		'After'
	]);
	expect(doc.querySelector('[data-page-break]')).not.toBeNull();
});
it('preserves image geometry and alignment from drawing metadata', () => {
	const xml = source(
		'<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:drawing><extent cx="5486400" cy="2377440"/></w:drawing></w:r></w:p>'
	);
	const doc = new DOMParser().parseFromString(
		applyDocxPresentation('<p><img src="data:image/png;base64,AA"></p>', xml, ''),
		'text/html'
	);
	const img = doc.querySelector('img')!;
	expect(img.getAttribute('width')).toBe('576');
	expect(img.getAttribute('height')).toBe('249.6');
	expect(img.dataset.docxAlign).toBe('center');
});

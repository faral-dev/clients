import { describe, expect, it } from 'vitest';
import {
	buildEditorHTML,
	htmlToText,
	normalizeHTML,
	textToHTML,
	wrapHTMLDocument
} from './compose-html';

describe('textToHTML', () => {
	it('puts each line in its own block and keeps empty lines open', () => {
		expect(textToHTML('Hi Ann,\n\nThanks.')).toBe(
			'<div>Hi Ann,</div><div><br></div><div>Thanks.</div>'
		);
	});

	it('treats CRLF and CR line endings as LF', () => {
		expect(textToHTML('a\r\nb\rc')).toBe('<div>a</div><div>b</div><div>c</div>');
	});

	it('escapes markup the user typed, so it shows as text', () => {
		expect(textToHTML('<script>alert(1)</script> & <b>')).toBe(
			'<div>&lt;script&gt;alert(1)&lt;/script&gt; &amp; &lt;b&gt;</div>'
		);
	});

	it('gives one empty line for empty text', () => {
		expect(textToHTML('')).toBe('<div><br></div>');
	});
});

describe('htmlToText', () => {
	it('turns block ends and line breaks into newlines', () => {
		expect(htmlToText('<div>one</div><div>two<br>three</div><p>four</p>')).toBe(
			'one\ntwo\nthree\nfour'
		);
	});

	it('bullets list items', () => {
		expect(htmlToText('<ul><li>milk</li><li class="x">eggs</li></ul>')).toBe('- milk\n- eggs');
	});

	it('puts table rows and quotes on their own lines', () => {
		expect(htmlToText('<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>')).toBe(
			'ab\nc'
		);
		expect(htmlToText('said<blockquote>quoted</blockquote>after')).toBe('said\nquoted\nafter');
	});

	it('drops style and script blocks with their content', () => {
		expect(htmlToText('<style>p { color: red }</style><p>text</p><script>steal()</script>')).toBe(
			'text'
		);
	});

	it('decodes common entities and non-breaking spaces', () => {
		expect(htmlToText('<p>a&nbsp;b &amp; &lt;c&gt; &quot;d&quot; &#39;e&#39;</p>')).toBe(
			'a b & <c> "d" \'e\''
		);
		expect(htmlToText('<p>x\u00A0y</p>')).toBe('x y');
	});

	it('collapses runs of blank lines to one and trims the end only', () => {
		expect(htmlToText('<p>a</p><br><br><br><br><p>b</p><br><br>')).toBe('a\n\nb');
		expect(htmlToText('<br>a')).toBe('\na');
	});

	it('round-trips plain text through the editor HTML', () => {
		const text = 'Hi Ann,\n\nSee <this> & that.\nBye';
		expect(htmlToText(textToHTML(text))).toBe(text);
	});

	it('is empty for empty HTML', () => {
		expect(htmlToText('')).toBe('');
	});
});

describe('normalizeHTML', () => {
	it('keeps empty blocks open with a line break', () => {
		expect(normalizeHTML('<div></div><p></p>')).toBe('<div><br></div><p><br></p>');
	});

	it('trims outer whitespace', () => {
		expect(normalizeHTML('  \n<p>hi</p>\n ')).toBe('<p>hi</p>');
	});

	it('gives an empty paragraph for empty or blank HTML', () => {
		expect(normalizeHTML('')).toBe('<p><br></p>');
		expect(normalizeHTML('   ')).toBe('<p><br></p>');
	});
});

describe('wrapHTMLDocument', () => {
	it('wraps a fragment in a left-to-right block', () => {
		expect(wrapHTMLDocument(' <p>hi</p> ')).toBe('<div dir="ltr"><p>hi</p></div>');
	});

	it('leaves a full document as it is', () => {
		const doc = '<HTML><BODY><p>hi</p></BODY></HTML>';
		expect(wrapHTMLDocument(doc)).toBe(doc);
	});

	it('wraps a fragment that only mentions html or body', () => {
		expect(wrapHTMLDocument('<body>x</body>')).toBe('<div dir="ltr"><body>x</body></div>');
	});

	it('gives an empty block for an empty fragment', () => {
		expect(wrapHTMLDocument('  ')).toBe('<div dir="ltr"></div>');
	});
});

describe('buildEditorHTML', () => {
	it('marks the compose, signature and quoted zones in that order', () => {
		const html = buildEditorHTML('<p>body</p>', '<p>sig</p>', '<p>quote</p>');
		expect(html.indexOf('data-zone="compose"')).toBeLessThan(html.indexOf('data-zone="signature"'));
		expect(html.indexOf('data-zone="signature"')).toBeLessThan(html.indexOf('data-zone="quoted"'));
		expect(html).toContain('<div data-zone="compose"><p>body</p></div>');
		expect(html).toContain('<p>sig</p></div>');
		expect(html).toContain('<p>quote</p></div>');
	});

	it('has no quoted zone without a quote, but always a signature zone', () => {
		const html = buildEditorHTML('<p>body</p>', '', '');
		expect(html).not.toContain('data-zone="quoted"');
		expect(html).toContain('data-zone="signature"');
	});
});

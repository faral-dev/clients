// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { sanitizeHTML } from './sanitize';

describe('sanitizeHTML (DOMPurify)', () => {
	// --- XSS prevention ---

	it('strips script tags', () => {
		const result = sanitizeHTML('<p>hello</p><script>alert(1)</script>');
		expect(result).not.toContain('<script');
		expect(result).not.toContain('alert');
		expect(result).toContain('<p>hello</p>');
	});

	it('keeps <style> blocks but neutralizes dangerous CSS', () => {
		// Email style blocks are intentionally allowed (see ALLOWED_TAGS); their
		// content is sanitized rather than the tag being dropped.
		const result = sanitizeHTML('<p>hello</p><style>body{color:red}</style>');
		expect(result).toContain('<style');
		expect(result).toContain('color:red');
		expect(result).toContain('<p>hello</p>');

		const dangerous = sanitizeHTML(
			'<style>@import url(http://evil.com/x.css); body{background:url(javascript:alert(1))}</style>'
		);
		expect(dangerous).not.toContain('@import');
		expect(dangerous).not.toContain('url(');
	});

	it('strips event handlers', () => {
		const result = sanitizeHTML('<div onclick="alert(1)">text</div>');
		expect(result).not.toContain('onclick');
		expect(result).not.toContain('alert');
		expect(result).toContain('text');
	});

	it('strips onerror on img', () => {
		const result = sanitizeHTML('<img src=x onerror=alert(1)>');
		expect(result).not.toContain('onerror');
		expect(result).not.toContain('alert');
	});

	it('strips javascript: URIs in href', () => {
		const result = sanitizeHTML('<a href="javascript:alert(1)">click</a>');
		expect(result).not.toContain('javascript:');
	});

	it('strips javascript: URIs with HTML entities', () => {
		const result = sanitizeHTML('<a href="&#106;avascript:alert(1)">click</a>');
		expect(result).not.toContain('javascript');
	});

	it('strips data: URIs in href', () => {
		const result = sanitizeHTML('<a href="data:text/html,<script>alert(1)</script>">click</a>');
		expect(result).not.toContain('data:');
	});

	it('strips data: URIs in img src', () => {
		const result = sanitizeHTML('<img src="data:image/svg+xml,<svg onload=alert(1)>">');
		expect(result).not.toContain('data:');
		expect(result).not.toContain('onload');
	});

	it('strips iframe tags', () => {
		const result = sanitizeHTML('<iframe src="https://evil.com"></iframe>');
		expect(result).not.toContain('<iframe');
	});

	it('strips form tags', () => {
		const result = sanitizeHTML(
			'<form action="https://evil.com"><input type="text"><button>Submit</button></form>'
		);
		expect(result).not.toContain('<form');
		expect(result).not.toContain('<input');
		expect(result).not.toContain('<button');
	});

	it('strips svg with onload', () => {
		const result = sanitizeHTML('<svg/onload=alert(1)>');
		expect(result).not.toContain('svg');
		expect(result).not.toContain('alert');
	});

	it('strips object and embed tags', () => {
		const result = sanitizeHTML('<object data="evil.swf"></object><embed src="evil.swf">');
		expect(result).not.toContain('<object');
		expect(result).not.toContain('<embed');
	});

	// --- Link safety ---

	it('adds target="_blank" and rel="noopener noreferrer" to links', () => {
		const result = sanitizeHTML('<a href="https://example.com">click</a>');
		expect(result).toContain('target="_blank"');
		expect(result).toContain('rel="noopener noreferrer"');
	});

	it('allows mailto links', () => {
		const result = sanitizeHTML('<a href="mailto:alice@example.com">email</a>');
		expect(result).toContain('href="mailto:alice@example.com"');
	});

	it('strips non-http/mailto href schemes', () => {
		const result = sanitizeHTML('<a href="ftp://evil.com">click</a>');
		expect(result).not.toContain('ftp:');
	});

	// --- CSS sanitization ---

	it('allows safe inline styles', () => {
		const result = sanitizeHTML('<p style="color: red; font-size: 14px;">text</p>');
		expect(result).toContain('color: red');
		expect(result).toContain('font-size: 14px');
	});

	it('strips url() from CSS', () => {
		const result = sanitizeHTML(
			'<div style="background: url(https://evil.com/track.gif)">text</div>'
		);
		expect(result).not.toContain('url(');
		expect(result).not.toContain('evil.com');
	});

	// A value can load an address with no `url(` in it. The print view and the assistant
	// panel have no policy of their own that stops the request.
	it.each([
		['image-set', `background: image-set("https://evil.com/t.gif" 1x)`],
		['-webkit-image-set', `background: -webkit-image-set("https://evil.com/t.gif" 1x)`],
		[
			'cross-fade',
			`background: cross-fade("https://evil.com/t.gif", "https://evil.com/u.gif", 50%)`
		],
		['image', `background: image("https://evil.com/t.gif")`]
	])('refuses %s() in an inline style', (_name, style) => {
		const result = sanitizeHTML(`<div style='${style}'>text</div>`);
		expect(result).not.toContain('evil.com');
		expect(result).toContain('text');
	});

	it('keeps colours, lengths and gradients in an inline style', () => {
		const result = sanitizeHTML(
			'<div style="color: rgb(10, 20, 30); width: calc(100% - 8px); background: linear-gradient(red, blue)">text</div>'
		);
		expect(result).toContain('rgb(10, 20, 30)');
		expect(result).toContain('calc(100% - 8px)');
		expect(result).toContain('linear-gradient(red, blue)');
	});

	it('drops a style block that can still load an address after the cleaning', () => {
		// The block is inside the body, where the sanitizer keeps a style block.
		const unclosed = sanitizeHTML(
			'<p>text</p><style>p{background:url(https://evil.com/t.gif}</style>'
		);
		expect(unclosed).not.toContain('evil.com');
		expect(unclosed).toContain('<p>text</p>');
		const imageSet = sanitizeHTML(
			'<p>text</p><style>p{background:image-set("https://evil.com/t.gif" 1x)}</style>'
		);
		expect(imageSet).not.toContain('evil.com');
		// A style block with nothing of the kind stays.
		expect(sanitizeHTML('<p>text</p><style>p{color:red}</style>')).toContain('color:red');
	});

	it('strips expression() from CSS', () => {
		const result = sanitizeHTML('<div style="width: expression(alert(1))">text</div>');
		expect(result).not.toContain('expression');
	});

	it('strips position:fixed from CSS', () => {
		const result = sanitizeHTML('<div style="display: fixed; top: 0; left: 0;">overlay</div>');
		expect(result).not.toContain('fixed');
	});

	it('strips -moz-binding from CSS', () => {
		const result = sanitizeHTML('<div style="-moz-binding: url(evil.xml#xss)">text</div>');
		expect(result).not.toContain('-moz-binding');
	});

	it('strips disallowed CSS properties like position', () => {
		const result = sanitizeHTML('<div style="position: absolute; z-index: 9999;">text</div>');
		expect(result).not.toContain('position');
		expect(result).not.toContain('z-index');
	});

	// --- Allowed content ---

	it('preserves safe HTML structure', () => {
		const input =
			'<h1>Title</h1><p><strong>bold</strong> and <em>italic</em></p><ul><li>item</li></ul>';
		const result = sanitizeHTML(input);
		expect(result).toContain('<h1>');
		expect(result).toContain('<strong>');
		expect(result).toContain('<em>');
		expect(result).toContain('<ul>');
		expect(result).toContain('<li>');
	});

	it('preserves table structure', () => {
		const input =
			'<table><thead><tr><th>Header</th></tr></thead><tbody><tr><td>Cell</td></tr></tbody></table>';
		const result = sanitizeHTML(input);
		expect(result).toContain('<table>');
		expect(result).toContain('<th>');
		expect(result).toContain('<td>');
	});

	it('preserves blockquotes', () => {
		const input = '<blockquote><p>quoted text</p></blockquote>';
		const result = sanitizeHTML(input);
		expect(result).toContain('<blockquote>');
	});

	it('preserves img tags with https src', () => {
		const result = sanitizeHTML('<img src="https://example.com/photo.jpg" alt="A photo">');
		expect(result).toContain('<img');
		expect(result).toContain('src="https://example.com/photo.jpg"');
		expect(result).toContain('alt="A photo"');
	});

	it('preserves class attribute for quote detection', () => {
		const result = sanitizeHTML('<div class="gmail_quote"><p>quoted</p></div>');
		expect(result).toContain('class="gmail_quote"');
	});

	it('strips data-* attributes', () => {
		const result = sanitizeHTML('<p data-custom="val">text</p>');
		expect(result).not.toContain('data-custom');
	});

	it('strips id attribute', () => {
		const result = sanitizeHTML('<p id="inject">text</p>');
		expect(result).not.toContain('id=');
	});

	it('handles empty input', () => {
		expect(sanitizeHTML('')).toBe('');
	});

	// --- Edge cases ---

	it('handles nested malicious content', () => {
		const result = sanitizeHTML('<div><p>safe<script>alert(1)</script></p></div>');
		expect(result).not.toContain('script');
		expect(result).toContain('safe');
	});

	it('handles multiple dangerous attributes on one element', () => {
		const result = sanitizeHTML(
			'<img src="https://img.com/pic.jpg" onload="alert(1)" onerror="alert(2)">'
		);
		expect(result).not.toContain('onload');
		expect(result).not.toContain('onerror');
		expect(result).toContain('src="https://img.com/pic.jpg"');
	});

	it('does not stack hooks on repeated calls', () => {
		// Call multiple times — should not throw or produce different results
		const input = '<a href="https://example.com">link</a>';
		const r1 = sanitizeHTML(input);
		const r2 = sanitizeHTML(input);
		const r3 = sanitizeHTML(input);
		expect(r1).toBe(r2);
		expect(r2).toBe(r3);
	});

	// --- regressions and further vectors ---

	// Regression: `background` is force-kept for table layout, which also skipped DOMPurify's URI
	// check, so any scheme went through.
	it('holds the legacy background attribute to the image URL rule', () => {
		const bad = sanitizeHTML(
			'<table background="javascript:alert(1)" bgcolor="#fff"><tr><td background="data:image/svg+xml,x">x</td></tr></table>'
		);
		expect(bad).not.toContain('javascript:');
		expect(bad).not.toContain('svg+xml');
		expect(bad).toContain('bgcolor="#fff"');

		const ok = sanitizeHTML(
			'<table background="https://img.example/bg.png"><tr><td>x</td></tr></table>'
		);
		expect(ok).toContain('background="https://img.example/bg.png"');
	});

	// Regression: DOMPurify tests srcset as one string, so only its first candidate had to match;
	// a later candidate could be an SVG data URI.
	it('holds every srcset candidate to the image URL rule', () => {
		const bad = sanitizeHTML(
			'<img src="cid:a" srcset="https://img.example/a.png 1x, data:image/svg+xml;base64,PHN2Zz4= 2x">'
		);
		expect(bad).not.toContain('srcset');
		expect(bad).toContain('src="cid:a"');

		const ok = sanitizeHTML(
			'<img srcset="https://img.example/a.png 1x, https://img.example/b.png 2x">'
		);
		expect(ok).toContain('srcset="https://img.example/a.png 1x, https://img.example/b.png 2x"');
	});

	it('blocks SVG data URIs as image sources', () => {
		expect(sanitizeHTML('<img src="data:image/svg+xml;base64,PHN2Zz4=" alt="x">')).not.toContain(
			'src='
		);
		expect(sanitizeHTML('<img src="data:image/png;base64,iVBORw0KGgo=">')).toContain(
			'src="data:image/png'
		);
	});

	it('strips tags that change where the page points or what it loads', () => {
		const result = sanitizeHTML(
			'<base href="https://evil.example/"><meta http-equiv="refresh" content="0;url=https://evil.example">' +
				'<link rel="stylesheet" href="https://evil.example/x.css"><p>kept</p>'
		);
		expect(result).toBe('<p>kept</p>');
	});

	it('is not fooled by mutation-XSS parser tricks', () => {
		const a = sanitizeHTML(
			'<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>'
		);
		const b = sanitizeHTML('<math><mtext><table><mglyph><style><img src=x onerror=alert(1)>');
		for (const out of [a, b]) {
			expect(out).not.toContain('onerror');
			expect(out).not.toMatch(/<img/i);
		}
	});

	it('drops scheme tricks in links: case, leading space, vbscript', () => {
		const result = sanitizeHTML(
			'<a href=" JAVASCRIPT:alert(1)">a</a><a href="vbscript:msgbox">b</a><a href="https://ok.example">c</a>'
		);
		expect(result.match(/href=/g)).toHaveLength(1);
		expect(result).toContain('href="https://ok.example"');
	});

	it('keeps only allowed, well-formed declarations in a style attribute', () => {
		expect(sanitizeHTML('<p style="display: fixed; color: red; nocolon; : x; width:">t</p>')).toBe(
			'<p style="color: red">t</p>'
		);
		expect(sanitizeHTML('<p style="position: absolute; top: 0">t</p>')).toBe('<p>t</p>');
	});
});

describe('sanitizeHTML style modes', () => {
	const leading = '<style>.x{color:red}</style><p class="x">hi</p>';

	it("'fragment' drops a style block that opens the fragment", () => {
		expect(sanitizeHTML(leading)).not.toContain('<style');
	});

	it("'document' keeps it, for HTML in a frame of its own", () => {
		expect(sanitizeHTML(leading, { styles: 'document' })).toContain('.x{color:red}');
	});

	it("'none' drops every style block, for HTML in the app's own page", () => {
		const inner = '<p>a</p><style>body{display:none}</style><p>b</p>';
		expect(sanitizeHTML(inner)).toContain('<style');
		const out = sanitizeHTML(inner, { styles: 'none' });
		expect(out).not.toContain('<style');
		expect(out).not.toContain('display:none');
		expect(out).toContain('<p>a</p>');
	});
});

describe('sanitizeHTML plain-value attributes', () => {
	it('keeps data-cid, and an extra attribute the caller allows', () => {
		expect(sanitizeHTML('<img data-cid="part1@x" src="cid:part1@x">')).toContain(
			'data-cid="part1@x"'
		);
		expect(
			sanitizeHTML('<div data-zone="compose">x</div>', { extraAttrs: ['data-zone'] })
		).toContain('data-zone="compose"');
		expect(sanitizeHTML('<div data-zone="compose">x</div>')).not.toContain('data-zone');
	});
});

describe('sanitizeHTML CSS escapes', () => {
	it('refuses an escaped url() in an inline style', () => {
		// CSS reads `u\72l(` as `url(`.
		const out = sanitizeHTML(
			'<div style="color: red; background:u\\72l(https://x.example/a)">x</div>'
		);
		expect(out).not.toContain('x.example');
		expect(out).not.toContain('\\');
		expect(out).toContain('color: red');
	});

	it('refuses an escaped url() in a style block', () => {
		// The escape is removed, which leaves a function name CSS does not know: nothing is fetched.
		const out = sanitizeHTML(
			'<div><style>p { background: u\\72l(https://x.example/a) }</style><p>x</p></div>'
		);
		expect(out).not.toContain('\\');
		expect(out).not.toMatch(/url\s*\(/i);
	});
});

describe('sanitizeHTML without remote images', () => {
	const strict = (html: string) => sanitizeHTML(html, { styles: 'none', remoteImages: false });

	it('drops an image the browser would have to fetch', () => {
		for (const html of [
			'<img src="https://tracker.example/p.png">',
			'<img src="http://tracker.example/p.png">',
			'<img srcset="https://tracker.example/p.png 2x">',
			'<img src="data:image/png;base64,AAAA" srcset="data:image/png;base64,AAAA 1x, https://tracker.example/p.png 2x">',
			'<table background="https://tracker.example/p.png"><tr><td>x</td></tr></table>',
			'<div style="background:url(https://tracker.example/p.png)">x</div>',
			'<div style="background:u\\72l(https://tracker.example/p.png)">x</div>'
		]) {
			expect(strict(html), html).not.toContain('tracker.example');
		}
	});

	it('keeps an image that arrived inside the content', () => {
		expect(strict('<img src="data:image/png;base64,AAAA">')).toContain(
			'data:image/png;base64,AAAA'
		);
		expect(strict('<img src="cid:logo@x">')).toContain('cid:logo@x');
	});

	it('still keeps remote images by default, for the mail viewer to withhold and offer', () => {
		expect(sanitizeHTML('<img src="https://cdn.example/p.png">')).toContain('cdn.example');
	});
});

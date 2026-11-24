// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
	editorCSS,
	editorDocument,
	linkHTML,
	prepareQuote,
	sanitizeEditorHTML
} from './compose-editor';

// Hitting Reply must not tell the sender the message was read: the quote's remote images stay
// unloaded in the editor, and nothing active is quoted.

describe('editorDocument', () => {
	it('carries a policy that blocks remote images and every other fetch', () => {
		const doc = editorDocument('body{margin:0}');
		const csp = doc.match(/Content-Security-Policy" content="([^"]+)"/)?.[1] ?? '';
		expect(csp).toContain("default-src 'none'");
		expect(csp).toMatch(/img-src data: cid:(;|$)/);
		expect(csp).not.toContain('https:');
		expect(doc).toContain('<style>body{margin:0}</style>');
		expect(doc).toContain('<body contenteditable="true">');
	});
});

describe('prepareQuote', () => {
	it('removes active content and keeps layout and image sources', () => {
		const out = prepareQuote(
			'<style>.t{width:600px}</style><meta http-equiv="refresh" content="0;url=https://x">' +
				'<table class="t"><tr><td><img src="https://cdn.example/logo.png" onerror="alert(1)"></td></tr></table>' +
				'<form><input></form>'
		);
		expect(out).toContain('.t{width:600px}');
		expect(out).toContain('https://cdn.example/logo.png');
		expect(out).not.toContain('onerror');
		expect(out).not.toContain('<meta');
		expect(out).not.toContain('<form');
	});

	it('leaves an empty quote empty', () => {
		expect(prepareQuote('')).toBe('');
	});
});

describe('sanitizeEditorHTML', () => {
	it("keeps the editor's zones and drops active content", () => {
		const out = sanitizeEditorHTML(
			'<div data-zone="compose"><p>Hi<img src="x.png" onerror="alert(1)"></p></div>' +
				'<div data-zone="signature"><a href="javascript:alert(1)">me</a></div>'
		);
		expect(out).toContain('data-zone="compose"');
		expect(out).toContain('data-zone="signature"');
		expect(out).not.toContain('onerror');
		expect(out).not.toContain('javascript:');
	});

	it('drops style blocks from a paste, which would restyle the editor', () => {
		const out = sanitizeEditorHTML('<p>a</p><style>body{display:none}</style>', { styles: 'none' });
		expect(out).not.toContain('<style');
		expect(out).toContain('<p>a</p>');
	});
});

describe('linkHTML', () => {
	it('escapes a pasted URL so it cannot add attributes', () => {
		const out = linkHTML('https://x.example/"onmouseover="alert(1)');
		expect(out).not.toContain('"onmouseover="');
		expect(out).toContain('&quot;onmouseover=&quot;');
	});
});

describe('editorCSS', () => {
	it('writes light text for the dark theme and dark text for the light theme', () => {
		expect(editorCSS(true)).toContain('color: #e8eaf0;');
		expect(editorCSS(false)).toContain('color: #111827;');
		expect(editorCSS(true)).not.toContain('#111827');
	});

	it('styles the signature and quoted zones and the image handles in both themes', () => {
		for (const dark of [true, false]) {
			const css = editorCSS(dark);
			expect(css).toContain('[data-zone="signature"]');
			expect(css).toContain('[data-zone="quoted"]');
			expect(css).toContain('.img-handle.se');
		}
	});

	it('leaves no placeholder unfilled', () => {
		expect(editorCSS(true)).not.toMatch(/\$\{|undefined/);
		expect(editorCSS(false)).not.toMatch(/\$\{|undefined/);
	});
});

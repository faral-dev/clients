// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { inlineEmailCSS } from './email-css.js';

afterEach(() => vi.restoreAllMocks());

describe('inlineEmailCSS', () => {
	it('moves class rules onto the elements, and keeps the inline style last so it wins', () => {
		const out = inlineEmailCSS(
			'<html><head><style>.box { width: 600px; color: red }</style></head>' +
				'<body><div class="box" style="color: blue">hi</div></body></html>'
		);
		expect(out).not.toContain('<style');
		const div = new DOMParser().parseFromString(out, 'text/html').querySelector('.box')!;
		expect(div.getAttribute('style')).toBe('width: 600px; color: red;color: blue');
	});

	it("never attaches the sender's style text to the app page", () => {
		const append = vi.spyOn(document.head, 'appendChild');
		const insert = vi.spyOn(document.head, 'insertBefore');
		inlineEmailCSS(
			'<style>@import url(https://tracker.example.test/a.css); .x { background: url(https://tracker.example.test/p.png) }</style>' +
				'<p class="x">hi</p>'
		);
		expect(append).not.toHaveBeenCalled();
		expect(insert).not.toHaveBeenCalled();
		expect(document.querySelectorAll('style')).toHaveLength(0);
	});

	it('drops an @import rule instead of inlining or keeping it', () => {
		const out = inlineEmailCSS(
			'<style>@import url(https://tracker.example.test/a.css); p { margin: 0 }</style><p>hi</p>'
		);
		expect(out).not.toContain('tracker.example.test');
		expect(out).toContain('margin: 0');
	});

	it('returns the HTML unchanged when it has no style block', () => {
		expect(inlineEmailCSS('<p>hi</p>')).toBe('<p>hi</p>');
	});
});

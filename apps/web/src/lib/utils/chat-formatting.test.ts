// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatDate, formatTime, isHTML, sanitize, stripHtml } from './chat-formatting.js';

// Message bodies are written by other people and rendered as HTML, so sanitize is what stands
// between a chat message and script running in the reader's session.

describe('sanitize', () => {
	it.each([
		['<img src=x onerror="alert(1)">', 'onerror'],
		['<script>alert(1)</script>hi', '<script'],
		['<a href="javascript:alert(1)">x</a>', 'javascript:'],
		['<iframe src="https://evil.test"></iframe>', '<iframe'],
		['<div onclick="steal()">x</div>', 'onclick'],
		['<span style="background:url(x)">x</span>', 'style'],
		['<svg><use href="#x"/></svg>', '<svg'],
		['<form action="https://evil.test"><input name=p></form>', '<form']
	])('removes %s', (dirty, banned) => {
		expect(sanitize(dirty)).not.toContain(banned);
	});

	it('keeps the formatting the editor produces', () => {
		const html =
			'<p><strong>b</strong> <em>i</em> <s>s</s> <code>c</code></p><ul><li>one</li></ul>' +
			'<blockquote>q</blockquote><pre>p</pre>' +
			'<span class="mention" data-type="mention" data-id="u1">@Bob</span>' +
			'<a href="https://faral.io" target="_blank" rel="noopener noreferrer">link</a>';
		expect(sanitize(html)).toBe(html);
	});

	// The classes of the app's style sheet would put a layer over the window of every reader.
	it('keeps no class but the one of a mention', () => {
		const cover = sanitize('<div class="fixed inset-0 z-[9999] bg-white">gone</div>');
		expect(cover).toBe('<div>gone</div>');
		expect(
			sanitize('<span class="mention fixed inset-0" data-type="mention" data-id="u1">@Bob</span>')
		).toBe('<span class="mention" data-type="mention" data-id="u1">@Bob</span>');
	});

	// `target="_top"` would move the app's own tab; a link with no `rel` gets a handle on it.
	it('opens every link in a new tab with no handle on this one', () => {
		expect(sanitize('<a href="https://evil.test" target="_top">x</a>')).toBe(
			'<a href="https://evil.test" target="_blank" rel="noopener noreferrer">x</a>'
		);
		expect(sanitize('<a href="https://evil.test" rel="opener">x</a>')).toBe(
			'<a href="https://evil.test" target="_blank" rel="noopener noreferrer">x</a>'
		);
		expect(sanitize('<a href="javascript:alert(1)">x</a>')).not.toContain('javascript:');
	});
});

describe('isHTML', () => {
	it.each([
		['<p>hi</p>', true],
		['<b>x', true],
		['plain text', false],
		['a < b and c > d', false],
		['1<2', false]
	])('%s → %s', (input, want) => {
		expect(isHTML(input)).toBe(want);
	});
});

describe('stripHtml', () => {
	it('returns the text of a message for previews', () => {
		expect(stripHtml('<p>Hello <strong>Bob</strong></p><ul><li>item</li></ul>')).toBe(
			'Hello Bobitem'
		);
	});
	it('does not run or keep scripts while doing so', () => {
		expect(
			stripHtml('<img src=x onerror="window.__pwned=1">ok<script>window.__pwned=1</script>')
		).toBe('ok');
		expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
	});
});

describe('formatDate', () => {
	afterEach(() => vi.useRealTimers());

	it('names today and yesterday, and spells out older days', () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date(2026, 9, 3, 15, 0));
		expect(formatDate(new Date(2026, 9, 3, 9, 30).toISOString())).toBe('Today');
		expect(formatDate(new Date(2026, 9, 2, 23, 59).toISOString())).toBe('Yesterday');
		const older = formatDate(new Date(2026, 8, 28, 12, 0).toISOString());
		expect(older).not.toBe('Today');
		expect(older).toContain('28');
	});
});

describe('formatTime', () => {
	it('shows hours and minutes', () => {
		const out = formatTime(new Date(2026, 0, 1, 14, 5).toISOString());
		expect(out).toMatch(/05/);
		expect(out).not.toMatch(/2026/);
	});
});

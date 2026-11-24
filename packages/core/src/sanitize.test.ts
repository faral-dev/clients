import { describe, it, expect } from 'vitest';
import { plainTextToHTML, detectQuoteBoundary } from './sanitize';

describe('plainTextToHTML', () => {
	it('escapes < and >', () => {
		const result = plainTextToHTML('a < b > c');
		expect(result).toContain('&lt;');
		expect(result).toContain('&gt;');
		expect(result).toContain('<p');
	});

	it('escapes ampersands', () => {
		const result = plainTextToHTML('Tom & Jerry');
		expect(result).toBe('<p style="margin:0 0 0.25em 0">Tom &amp; Jerry</p>');
	});

	it('converts newlines to <br>', () => {
		const result = plainTextToHTML('line1\nline2\nline3');
		expect(result).toBe(
			'<p style="margin:0 0 0.25em 0">line1</p><p style="margin:0 0 0.25em 0">line2</p><p style="margin:0 0 0.25em 0">line3</p>'
		);
	});

	it('handles combined entities and newlines', () => {
		const result = plainTextToHTML('a < b\n& more');
		expect(result).toBe(
			'<p style="margin:0 0 0.25em 0">a &lt; b</p><p style="margin:0 0 0.25em 0">&amp; more</p>'
		);
	});

	it('handles empty input', () => {
		expect(plainTextToHTML('')).toBe('<br>');
	});

	it('normalizes CRLF and CR line endings', () => {
		expect(plainTextToHTML('a\r\nb\rc')).toBe(plainTextToHTML('a\nb\nc'));
	});

	// The output is written into the reading pane as HTML, so every path through it, including the
	// quoted and separator branches, must keep the sender's text as text.
	describe('never lets text become markup', () => {
		const payloads = [
			'<script>alert(1)</script>',
			'<img src=x onerror=alert(1)>',
			'<a href="javascript:alert(1)">click</a>',
			'<svg onload=alert(1)>',
			'</p><iframe src=https://evil.example>'
		];

		it.each(payloads)('in a plain line: %s', (p) => {
			const out = plainTextToHTML(`hi ${p}`);
			expect(out).not.toMatch(/<(script|img|a|svg|iframe)\b/i);
			expect(out).toContain('&lt;');
		});

		it.each(payloads)('in a quoted line: %s', (p) => {
			const out = plainTextToHTML(`reply\n> ${p}\n>> ${p}`);
			expect(out).not.toMatch(/<(script|img|a|svg|iframe)\b/i);
		});

		it.each(payloads)('after an Original Message separator: %s', (p) => {
			const out = plainTextToHTML(`reply\n-----Original Message-----\n${p}`);
			expect(out).not.toMatch(/<(script|img|a|svg|iframe)\b/i);
		});
	});

	describe('quoted text', () => {
		const BQ =
			'<blockquote style="border-left:2px solid var(--color-border-primary);margin:8px 0;padding:4px 0 4px 12px;color:var(--color-text-secondary)">';
		const P = (t: string) => `<p style="margin:0 0 0.25em 0">${t}</p>`;

		it('wraps "> " lines in a blockquote without the markers', () => {
			expect(plainTextToHTML('Thanks!\n> Can you send it?\n> Today?')).toBe(
				P('Thanks!') + BQ + P('Can you send it?') + P('Today?') + '</blockquote>'
			);
		});

		it('nests deeper quote levels', () => {
			expect(plainTextToHTML('> outer\n>> inner\n> > also inner')).toBe(
				BQ + P('outer') + BQ + P('inner') + P('also inner') + '</blockquote></blockquote>'
			);
		});

		it('keeps a blank line inside a quote when the quote continues', () => {
			expect(plainTextToHTML('> para one\n\n> para two')).toBe(
				BQ + P('para one') + '<br>' + P('para two') + '</blockquote>'
			);
		});

		it('ends the quote at a blank line followed by unquoted text', () => {
			expect(plainTextToHTML('> quoted\n\nmy answer')).toBe(
				BQ + P('quoted') + '</blockquote><br>' + P('my answer')
			);
		});

		it('ends the quote at an unquoted line', () => {
			expect(plainTextToHTML('> q\nanswer')).toBe(BQ + P('q') + '</blockquote>' + P('answer'));
		});

		it('quotes everything from an Original Message or Forwarded separator on', () => {
			expect(plainTextToHTML('See below.\n-----Original Message-----\nFrom: A\n\nHello')).toBe(
				P('See below.') +
					BQ +
					P('-----Original Message-----') +
					P('From: A') +
					'<br>' +
					P('Hello') +
					'</blockquote>'
			);
			expect(plainTextToHTML('FYI\n---------- Forwarded message ----------\nx')).toContain(
				BQ + P('---------- Forwarded message ----------')
			);
		});

		it('treats an "On … wrote:" line as the start of the quote', () => {
			const out = plainTextToHTML('Sure.\nOn Mon, 1 May 2026, Alice wrote:\nold text');
			expect(out.startsWith(P('Sure.') + BQ)).toBe(true);
			expect(out).toContain(P('old text') + '</blockquote>');
		});

		it('does not mistake a ">" inside a sentence for a quote', () => {
			expect(plainTextToHTML('3 > 2')).toBe(P('3 &gt; 2'));
		});
	});
});

describe('detectQuoteBoundary', () => {
	it('detects Gmail gmail_quote class', () => {
		const html =
			'<p>My reply</p><div class="gmail_quote"><p>On Mon wrote:</p><p>original</p></div>';
		const idx = detectQuoteBoundary(html);
		expect(idx).not.toBeNull();
		expect(html.substring(idx!)).toContain('gmail_quote');
	});

	it('detects Outlook divRplyFwdMsg class', () => {
		const html = '<p>My reply</p><div class="divRplyFwdMsg"><p>From: sender</p></div>';
		const idx = detectQuoteBoundary(html);
		expect(idx).not.toBeNull();
		expect(html.substring(idx!)).toContain('divRplyFwdMsg');
	});

	it('detects blockquote tag', () => {
		const html = '<p>My reply</p><blockquote><p>quoted text</p></blockquote>';
		const idx = detectQuoteBoundary(html);
		expect(idx).not.toBeNull();
		expect(html.substring(idx!)).toContain('<blockquote');
	});

	it('detects Outlook text separator', () => {
		const html = '<p>My reply</p><p>-----Original Message-----</p><p>From: Alice</p>';
		const idx = detectQuoteBoundary(html);
		expect(idx).not.toBeNull();
		expect(html.substring(idx!)).toContain('Original Message');
	});

	it('detects attribution line "On ... wrote:"', () => {
		const html = '<p>My reply</p><p>On Mon, Jan 15, 2025, Alice wrote:</p><p>original message</p>';
		const idx = detectQuoteBoundary(html);
		expect(idx).not.toBeNull();
		expect(html.substring(idx!)).toContain('wrote:');
	});

	it('returns null for inline reply (content after quote)', () => {
		// Substantial content after the blockquote = inline reply
		const html =
			'<p>Top reply</p><blockquote><p>quoted</p></blockquote><p>This is my inline reply which contains enough text to be considered substantial content below the quote.</p>';
		const idx = detectQuoteBoundary(html);
		expect(idx).toBeNull();
	});

	it('detects Thunderbird moz-cite-prefix class', () => {
		const html =
			'<p>My reply</p><div class="moz-cite-prefix">On 2025-01-15, Alice wrote:</div><blockquote><p>original</p></blockquote>';
		const idx = detectQuoteBoundary(html);
		expect(idx).not.toBeNull();
		expect(html.substring(idx!)).toContain('moz-cite-prefix');
	});

	it('returns null when no quotes present', () => {
		const html = '<p>Just a plain email with no quotes at all.</p>';
		const idx = detectQuoteBoundary(html);
		expect(idx).toBeNull();
	});

	it('splits at outermost blockquote for nested quotes', () => {
		const html =
			'<p>My reply</p><blockquote><p>Level 1</p><blockquote><p>Level 2</p></blockquote></blockquote>';
		const idx = detectQuoteBoundary(html);
		expect(idx).not.toBeNull();
		// Should split at the first/outermost blockquote
		expect(html.substring(0, idx!)).toBe('<p>My reply</p>');
	});

	it('detects Outlook divRplyFwdMsg by id', () => {
		const html = '<p>Reply</p><div id="divRplyFwdMsg"><p>From: Bob</p></div>';
		expect(html.substring(detectQuoteBoundary(html)!)).toMatch(/^<div id="divRplyFwdMsg"/);
	});

	it('detects a Forwarded message separator', () => {
		const html = '<p>FYI</p><br><div>---------- Forwarded message ----------</div><p>From: Bob</p>';
		expect(html.substring(0, detectQuoteBoundary(html)!)).toBe('<p>FYI</p>');
	});

	it('detects an Apple Mail style attribution', () => {
		const html =
			'<p>Sounds good</p><div>On 15 March 2025, at 10:00, Alice <a href="mailto:a@x.test">a@x.test</a>:</div><p>old</p>';
		expect(html.substring(0, detectQuoteBoundary(html)!)).toBe('<p>Sounds good</p>');
	});

	it('does not split a message that starts with the quote (nothing would be left to show)', () => {
		expect(detectQuoteBoundary('<blockquote><p>only a quote</p></blockquote>')).toBeNull();
	});

	it('keeps an inline reply below a Gmail quote unsplit', () => {
		const html =
			'<p>Top</p><div class="gmail_quote"><p>quoted</p></div><p>And my answers to your questions follow here, written inline below the quote.</p>';
		expect(detectQuoteBoundary(html)).toBeNull();
	});

	it('still splits when only a short sign-off follows the quote', () => {
		const html = '<p>Top</p><blockquote><p>quoted</p></blockquote><p>Thanks, A</p>';
		expect(html.substring(0, detectQuoteBoundary(html)!)).toBe('<p>Top</p>');
	});

	it('splits at an unclosed blockquote', () => {
		const html = '<p>Top</p><blockquote><p>quoted, never closed';
		expect(html.substring(0, detectQuoteBoundary(html)!)).toBe('<p>Top</p>');
	});
});

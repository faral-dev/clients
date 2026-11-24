import { describe, expect, it } from 'vitest';
import { printDocumentHTML, printMessageHTML, type PrintMessage } from './thread-print';

function message(overrides: Partial<PrintMessage> = {}): PrintMessage {
	return {
		from: 'Ann <ann@tenant-a.test>',
		to: 'bob@tenant-a.test',
		cc: '',
		date: 'Saturday, November 14, 2026',
		bodyHTML: '<p>Hello</p>',
		bodyTextLength: 5,
		attachments: [],
		...overrides
	};
}

describe('printed message', () => {
	it('escapes the header values, so an address in angle brackets stays visible', () => {
		const html = printMessageHTML(
			message({ from: 'Ann <ann@tenant-a.test>', to: '"Eve" <eve@tenant-b.test>' })
		);
		expect(html).toContain('<span>Ann &lt;ann@tenant-a.test&gt;</span>');
		expect(html).toContain('<span>&quot;Eve&quot; &lt;eve@tenant-b.test&gt;</span>');
		expect(html).not.toContain('<ann@');
	});

	it('includes the body HTML as given', () => {
		expect(printMessageHTML(message({ bodyHTML: '<p><b>Hi</b></p>' }))).toContain(
			'<p><b>Hi</b></p>'
		);
	});

	it('shows the Cc line only when there is a Cc', () => {
		expect(printMessageHTML(message())).not.toContain('Cc:');
		expect(printMessageHTML(message({ cc: 'carol@tenant-a.test' }))).toContain(
			'<span class="label">Cc:</span> <span>carol@tenant-a.test</span>'
		);
	});

	it('keeps a short message on one page and lets a long one break', () => {
		expect(printMessageHTML(message({ bodyTextLength: 420 }))).toContain(
			'class="message message-short"'
		);
		expect(printMessageHTML(message({ bodyTextLength: 421 }))).toContain(
			'<article class="message">'
		);
	});

	it('lists attachments with escaped names and their size when known', () => {
		const html = printMessageHTML(
			message({
				attachments: [
					{ name: '<x>.pdf', size: 2048 },
					{ name: 'empty.txt', size: 0 }
				]
			})
		);
		expect(html).toContain('<li>&lt;x&gt;.pdf (2.0 KB)</li>');
		expect(html).toContain('<li>empty.txt</li>');
	});

	it('has no attachment list without attachments', () => {
		expect(printMessageHTML(message())).not.toContain('Attachments:');
	});
});

describe('print document', () => {
	const doc = printDocumentHTML({
		subject: 'Q3 <plan> & "budget"',
		messageCount: 2,
		printedAt: '14/11/2026, 10:00',
		messagesHTML: '<article>m</article>',
		policy: "default-src 'none'; img-src data: cid:"
	});

	// The print window is not a sandboxed frame; the policy is what stops a request or a script.
	it('carries the policy before anything of a message', () => {
		const meta = doc.indexOf('<meta http-equiv="Content-Security-Policy"');
		expect(meta).toBeGreaterThan(-1);
		expect(meta).toBeLessThan(doc.indexOf('<article>m</article>'));
		// The value is escaped for the attribute and holds the whole policy.
		expect(doc).toMatch(/content="default-src (&#39;|')none(&#39;|'); img-src data: cid:"/);
	});

	it('titles the page and the heading with the escaped subject', () => {
		expect(doc).toContain('<title>Q3 &lt;plan&gt; &amp; &quot;budget&quot; - Faral Mail</title>');
		expect(doc).toContain('<h1>Q3 &lt;plan&gt; &amp; &quot;budget&quot;</h1>');
	});

	it('counts the messages', () => {
		expect(doc).toContain('<div class="sub">2 messages</div>');
		expect(
			printDocumentHTML({
				subject: 's',
				messageCount: 1,
				printedAt: '',
				messagesHTML: '',
				policy: ''
			})
		).toContain('<div class="sub">1 message</div>');
	});

	it('holds the messages and a footer with the print time', () => {
		expect(doc).toContain('<main class="messages"><article>m</article></main>');
		expect(doc).toContain('Printed from Faral Mail · 14/11/2026, 10:00');
	});

	it('is one complete HTML document with a print stylesheet', () => {
		expect(doc.startsWith('<!doctype html><html><head>')).toBe(true);
		expect(doc.endsWith('</body></html>')).toBe(true);
		expect(doc).toContain('@media print');
	});
});

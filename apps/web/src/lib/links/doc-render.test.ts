import { describe, expect, it } from 'vitest';
import { escapeHTML, imageRefs, renderDocument } from './doc-render.js';

// The read-only document rendering of the link viewer: everything escaped, only safe links, and
// only the document's own decrypted images.

const doc = (...content: unknown[]) => ({ type: 'doc', content });
const p = (...content: unknown[]) => ({ type: 'paragraph', content });
const text = (t: string, marks?: unknown[]) => ({ type: 'text', text: t, marks });

describe('renderDocument', () => {
	it('renders the usual blocks and marks', () => {
		const html = renderDocument(
			doc(
				{ type: 'heading', attrs: { level: 2, textAlign: 'center' }, content: [text('Title')] },
				p(
					text('bold', [{ type: 'bold' }]),
					text(' and '),
					text('code', [{ type: 'code' }, { type: 'italic' }])
				),
				{
					type: 'paragraph',
					attrs: { textAlign: 'right' },
					content: [text('right'), { type: 'hardBreak' }]
				},
				{ type: 'bulletList', content: [{ type: 'listItem', content: [p(text('one'))] }] },
				{
					type: 'taskList',
					content: [
						{ type: 'taskItem', attrs: { checked: true }, content: [p(text('done'))] },
						{ type: 'taskItem', content: [p(text('todo'))] }
					]
				},
				{ type: 'codeBlock', content: [text('x < y')] },
				{ type: 'horizontalRule' },
				{
					type: 'table',
					content: [
						{
							type: 'tableRow',
							content: [
								{ type: 'tableHeader', content: [p(text('h'))] },
								{ type: 'tableCell', content: [p(text('c'))] }
							]
						}
					]
				}
			)
		);
		expect(html).toContain('<h2 style="text-align: center">Title</h2>');
		expect(html).toContain('<strong>bold</strong>');
		expect(html).toContain('<em><code>code</code></em>');
		expect(html).toContain('<p style="text-align: right">right<br></p>');
		expect(html).toContain('<ul><li><p>one</p></li></ul>');
		expect(html).toContain('<input type="checkbox" disabled checked aria-label="Done">');
		expect(html).toContain('aria-label="Not done"');
		expect(html).toContain('<pre><code>x &lt; y</code></pre>');
		expect(html).toContain('<hr>');
		expect(html).toContain('<table><tr><th><p>h</p></th><td><p>c</p></td></tr></table>');
	});

	it('escapes text and keeps out what could run or load', () => {
		const html = renderDocument(
			doc(
				p(text('<script>alert(1)</script>')),
				p(text('safe', [{ type: 'link', attrs: { href: 'https://example.com/?a="b"' } }])),
				p(text('js', [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }])),
				{ type: 'heading', attrs: { level: 99, textAlign: 'x" onclick="y' }, content: [text('h')] },
				{ type: 'image', attrs: { src: 'https://tracker.example/pixel.png' } },
				{ type: 'image', attrs: { faralImage: 'd/known', alt: '"><b>' } },
				{ type: 'image', attrs: { faralImage: 'd/http' } },
				{ type: 'iframe', content: [text('kept as text')] }
			),
			new Map([
				['d/known', 'blob:https://app/1'],
				['d/http', 'https://elsewhere/x.png']
			])
		);
		expect(html).not.toContain('<script>');
		expect(html).toContain('&lt;script&gt;');
		expect(html).toContain(
			'<a href="https://example.com/?a=&quot;b&quot;" target="_blank" rel="noopener noreferrer">safe</a>'
		);
		expect(html).not.toContain('javascript:');
		expect(html).toContain('<h6>h</h6>');
		expect(html).not.toContain('onclick');
		expect(html).not.toContain('tracker.example');
		expect(html).not.toContain('elsewhere');
		expect(html).toContain('<img src="blob:https://app/1" alt="&quot;&gt;&lt;b&gt;">');
		expect(html).not.toContain('iframe');
		expect(html).toContain('kept as text');
	});

	it('renders nothing for nothing', () => {
		expect(renderDocument(null)).toBe('');
		expect(renderDocument(doc(null, 'x'))).toBe('');
		expect(escapeHTML(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;');
	});
});

describe('imageRefs', () => {
	it('lists each image once with its type, defaulting to PNG', () => {
		const refs = imageRefs(
			doc(
				{ type: 'image', attrs: { faralImage: 'd/1', faralMime: 'image/jpeg' } },
				p({ type: 'image', attrs: { faralImage: 'd/1' } }),
				{ type: 'image', attrs: { faralImage: 'd/2', faralMime: 'text/html' } },
				{ type: 'image', attrs: { src: '/x' } }
			) as never
		);
		expect([...refs]).toEqual([
			['d/1', 'image/jpeg'],
			['d/2', 'image/png']
		]);
		expect(imageRefs(null as never).size).toBe(0);
	});
});

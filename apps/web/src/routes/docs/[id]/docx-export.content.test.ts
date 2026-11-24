// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { getSchema } from '@tiptap/core';
import { Node as PMNode } from '@tiptap/pm/model';
import JSZip from 'jszip';

// The Word export of everything else a document holds, read with the editor's own schema:
// formatting, links, tables, lists, code, rules and page sections.

vi.mock('./encrypted-image.js', async () => {
	const { default: Image } = await import('@tiptap/extension-image');
	return { EncryptedImage: Image, imageForExport: async () => null };
});

import { documentExtensions } from './document-extensions.js';
import { documentToDocx } from './docx-export.js';
import { defaultSection } from '$lib/utils/docx-sections.js';

const schema = getSchema(documentExtensions());
const text = (t: string, marks: unknown[] = []) => ({ type: 'text', text: t, marks });
const para = (...content: unknown[]) => ({ type: 'paragraph', content });

async function exportXml(...content: unknown[]) {
	const { blob } = await documentToDocx(
		PMNode.fromJSON(schema, { type: 'doc', content }),
		async () => null
	);
	return (await JSZip.loadAsync(await blob.arrayBuffer()))
		.file('word/document.xml')!
		.async('string');
}

describe('documentToDocx content', () => {
	it('keeps headings, alignment and text formatting', async () => {
		const xml = await exportXml(
			{ type: 'heading', attrs: { level: 1 }, content: [text('Title')] },
			{ type: 'heading', attrs: { level: 2 }, content: [text('Part')] },
			{ type: 'heading', attrs: { level: 3 }, content: [text('Sub')] },
			{
				type: 'paragraph',
				attrs: { textAlign: 'center' },
				content: [
					text('bold', [{ type: 'bold' }]),
					text('italic', [{ type: 'italic' }]),
					text('under', [{ type: 'underline' }]),
					text('struck', [{ type: 'strike' }]),
					text('up', [{ type: 'superscript' }]),
					text('down', [{ type: 'subscript' }]),
					text('red', [{ type: 'textStyle', attrs: { color: 'rgb(255, 0, 0)' } }]),
					text('blue', [{ type: 'textStyle', attrs: { color: '#0000ff' } }]),
					text('marked', [{ type: 'highlight', attrs: { color: '#ffff00' } }])
				]
			}
		);
		for (const style of ['Heading1', 'Heading2', 'Heading3'])
			expect(xml).toContain(`w:val="${style}"`);
		expect(xml).toContain('<w:jc w:val="center"/>');
		for (const tag of ['<w:b/>', '<w:i/>', '<w:u w:val="single"/>', '<w:strike/>'])
			expect(xml).toContain(tag);
		expect(xml).toContain('w:val="superscript"');
		expect(xml).toContain('w:val="subscript"');
		expect(xml).toContain('<w:color w:val="FF0000"/>');
		expect(xml).toContain('<w:color w:val="0000FF"/>');
		expect(xml).toContain('<w:shd w:color="FFFF00" w:val="solid"/>');
	});

	it('keeps a link as a hyperlink', async () => {
		const xml = await exportXml(
			para(text('site', [{ type: 'link', attrs: { href: 'https://example.test/' } }]))
		);
		expect(xml).toContain('<w:hyperlink');
		expect(xml).toContain('site');
	});

	it('exports a table with its column widths, spans and cell colour', async () => {
		const cell = (t: string, attrs: Record<string, unknown> = {}) => ({
			type: 'tableCell',
			attrs,
			content: [para(text(t))]
		});
		const xml = await exportXml({
			type: 'table',
			content: [
				{
					type: 'tableRow',
					content: [
						cell('a', { colwidth: [100] }),
						cell('b', { colwidth: [300], backgroundColor: '#00ff00' })
					]
				},
				{ type: 'tableRow', content: [cell('wide', { colspan: 2 })] }
			]
		});
		expect(xml).toContain('<w:tbl>');
		expect(xml).toContain('<w:gridSpan w:val="2"/>');
		expect(xml).toContain('<w:shd w:color="00FF00" w:val="solid"/>');
		for (const t of ['a', 'b', 'wide']) expect(xml).toContain(`>${t}<`);
	});

	it('gives a table without widths even columns, and a two-column one a quarter and three quarters', async () => {
		const row = (n: number) => ({
			type: 'tableRow',
			content: Array.from({ length: n }, (_, i) => ({
				type: 'tableCell',
				content: [para(text(`c${i}`))]
			}))
		});
		const three = await exportXml({ type: 'table', content: [row(3)] });
		expect(three.match(/<w:gridCol w:w="3024"\/>/g)).toHaveLength(3);
		const two = await exportXml({ type: 'table', content: [row(2)] });
		expect(two).toContain('<w:gridCol w:w="2268"/>');
		expect(two).toContain('<w:gridCol w:w="6804"/>');
	});

	it('flattens lists and quotes, and keeps code, rules and plain blocks', async () => {
		const xml = await exportXml(
			{ type: 'bulletList', content: [{ type: 'listItem', content: [para(text('first'))] }] },
			{ type: 'orderedList', content: [{ type: 'listItem', content: [para(text('second'))] }] },
			{ type: 'blockquote', content: [para(text('quoted'))] },
			{ type: 'codeBlock', content: [text('let x = 1;')] },
			{ type: 'horizontalRule' },
			{
				type: 'taskList',
				content: [{ type: 'taskItem', attrs: { checked: false }, content: [para(text('todo'))] }]
			},
			{
				type: 'bulletList',
				content: [
					{
						type: 'listItem',
						content: [
							para(text('outer')),
							{
								type: 'bulletList',
								content: [{ type: 'listItem', content: [para(text('inner'))] }]
							}
						]
					}
				]
			}
		);
		// Checklists and nested lists were dropped before; their text must be in the file.
		for (const t of ['first', 'second', 'quoted', 'let x = 1;', 'todo', 'outer', 'inner'])
			expect(xml).toContain(t);
		expect(xml).toContain('Courier New');
		expect(xml).toMatch(/<w:pBdr><w:bottom /);
	});

	it('writes each page section as its own Word section', async () => {
		const landscape = {
			...defaultSection(),
			width: 15840,
			height: 12240,
			orientation: 'landscape' as const
		};
		const xml = await exportXml(para(text('before')), {
			type: 'docSection',
			attrs: { layout: landscape },
			content: [para(text('wide page'))]
		});
		expect(xml.match(/<w:sectPr/g)?.length).toBeGreaterThanOrEqual(2);
		expect(xml).toContain('w:orient="landscape"');
		expect(xml).toContain('wide page');
	});
});

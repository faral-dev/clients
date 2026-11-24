// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { Editor, type JSONContent } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TextStyle } from '@tiptap/extension-text-style';
import Color from '@tiptap/extension-color';
import TextAlign from '@tiptap/extension-text-align';

// mammoth's Node build reads `{ buffer }`; the browser build the app ships reads `{ arrayBuffer }`.
// Translate, and run the real converter.
vi.mock('mammoth', async (importOriginal) => {
	const real = ((await importOriginal()) as { default: typeof import('mammoth') }).default;
	return {
		default: {
			...real,
			convertToHtml: (input: { arrayBuffer: ArrayBuffer }, options: unknown) =>
				real.convertToHtml({ buffer: Buffer.from(input.arrayBuffer) }, options as never)
		}
	};
});

import { convertDocxToHtml } from './docx-styles.js';
import {
	splitDocxSections,
	sectionExportOptions,
	restoreSectionProperties
} from './docx-sections.js';
import { DocSection } from '$lib/components/rich-text/DocSection.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';

/** Build a minimal .docx: document body XML, plus optional styles and theme parts. */
async function docx(
	body: string,
	opts: { styles?: string; theme?: string } = {}
): Promise<ArrayBuffer> {
	const zip = new JSZip();
	zip.file(
		'[Content_Types].xml',
		`<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`
	);
	zip.file(
		'_rels/.rels',
		`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
	);
	const rels: string[] = [];
	if (opts.styles !== undefined) {
		zip.file(
			'word/styles.xml',
			`<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="${W}">${opts.styles}</w:styles>`
		);
		rels.push(
			'<Relationship Id="rS" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
		);
	}
	if (opts.theme !== undefined) {
		zip.file(
			'word/theme/theme1.xml',
			`<?xml version="1.0" encoding="UTF-8"?>
<a:theme xmlns:a="${A}" name="Office"><a:themeElements><a:clrScheme name="Office">${opts.theme}</a:clrScheme></a:themeElements></a:theme>`
		);
	}
	zip.file(
		'word/_rels/document.xml.rels',
		`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`
	);
	zip.file(
		'word/document.xml',
		`<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
	);
	return zip.generateAsync({ type: 'arraybuffer' });
}

function style(id: string, name: string, inner = ''): string {
	return `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${inner}</w:style>`;
}

function p(text: string, opts: { style?: string; jc?: string; color?: string } = {}): string {
	const pPr = [
		opts.style && `<w:pStyle w:val="${opts.style}"/>`,
		opts.jc && `<w:jc w:val="${opts.jc}"/>`
	]
		.filter(Boolean)
		.join('');
	const rPr = opts.color ? `<w:rPr><w:color w:val="${opts.color}"/></w:rPr>` : '';
	return `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

/** A paragraph made of several runs, each with its own color (null for none). */
function runs(...parts: [string, string | null][]): string {
	return `<w:p>${parts
		.map(
			([t, c]) =>
				`<w:r>${c ? `<w:rPr><w:color w:val="${c}"/></w:rPr>` : ''}<w:t xml:space="preserve">${t}</w:t></w:r>`
		)
		.join('')}</w:p>`;
}

function cell(text: string, shd = ''): string {
	return `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${shd}</w:tcPr>${p(text)}</w:tc>`;
}

/**
 * Load HTML into an editor configured like the docs editor (headings 1-3, TextAlign on headings
 * and paragraphs, TextStyle + Color) and return its blocks: what the user would see.
 */
function inEditor(html: string): JSONContent[] {
	const editor = new Editor({
		element: document.createElement('div'),
		extensions: [
			StarterKit.configure({ heading: { levels: [1, 2, 3] } }),
			TextStyle,
			Color,
			TextAlign.configure({ types: ['heading', 'paragraph'] })
		],
		content: html
	});
	const blocks = editor.getJSON().content ?? [];
	editor.destroy();
	return blocks;
}

const textOf = (b: JSONContent) => (b.content ?? []).map((n) => n.text ?? '').join('');
const colorOf = (b: JSONContent) =>
	b.content?.[0]?.marks?.find((m) => m.type === 'textStyle')?.attrs?.color ?? null;
const block = (blocks: JSONContent[], text: string) => {
	const found = blocks.find((b) => textOf(b) === text);
	if (!found) throw new Error(`no block "${text}" in ${JSON.stringify(blocks)}`);
	return found;
};

describe('headings', () => {
	// Regression: the style map lacked :fresh, so mammoth merged consecutive paragraphs of one
	// heading style ("Annual report" + "Jaarverslag" became one heading "Annual reportJaarverslag").
	it('keeps consecutive headings of the same style apart', async () => {
		const styles = style('Heading2', 'heading 2');
		const body = p('Revenue', { style: 'Heading2' }) + p('Costs', { style: 'Heading2' });
		const blocks = inEditor(await convertDocxToHtml(await docx(body, { styles })));
		expect(blocks.map((b) => [b.type, b.attrs?.level, textOf(b)])).toEqual([
			['heading', 2, 'Revenue'],
			['heading', 2, 'Costs']
		]);
	});

	it('turns English and Dutch title and heading styles into the editor headings', async () => {
		const styles = [
			style('Title', 'Title'),
			style('Titel', 'Titel'),
			style('Subtitle', 'Subtitle'),
			style('Ondertitel', 'Ondertitel'),
			style('Heading1', 'heading 1'),
			style('Heading2', 'heading 2'),
			style('Heading3', 'heading 3'),
			style('Kop1', 'Kop 1'),
			style('Kop2', 'Kop 2'),
			style('Kop3', 'Kop 3'),
			style('Heading4', 'heading 4')
		].join('');
		const body = [
			p('Annual report', { style: 'Title' }),
			p('Jaarverslag', { style: 'Titel' }),
			p('Fiscal 2026', { style: 'Subtitle' }),
			p('Boekjaar 2026', { style: 'Ondertitel' }),
			p('Summary', { style: 'Heading1' }),
			p('Revenue', { style: 'Heading2' }),
			p('Europe', { style: 'Heading3' }),
			p('Samenvatting', { style: 'Kop1' }),
			p('Omzet', { style: 'Kop2' }),
			p('Europa', { style: 'Kop3' }),
			p('Footnotes', { style: 'Heading4' }),
			p('Body text')
		].join('');

		const blocks = inEditor(await convertDocxToHtml(await docx(body, { styles })));
		const level = (t: string) => {
			const b = block(blocks, t);
			return b.type === 'heading' ? b.attrs?.level : b.type;
		};

		expect(level('Annual report')).toBe(1);
		expect(level('Jaarverslag')).toBe(1);
		expect(level('Fiscal 2026')).toBe(2);
		expect(level('Boekjaar 2026')).toBe(2);
		expect(level('Summary')).toBe(1);
		expect(level('Revenue')).toBe(2);
		expect(level('Europe')).toBe(3);
		expect(level('Samenvatting')).toBe(1);
		expect(level('Omzet')).toBe(2);
		expect(level('Europa')).toBe(3);
		// The editor has three heading levels; deeper headings read as body text.
		expect(level('Footnotes')).toBe('paragraph');
		expect(level('Body text')).toBe('paragraph');
	});
});

describe('alignment', () => {
	it('carries paragraph alignment over, with Word\'s "both" as justify', async () => {
		const body = [
			p('Centered', { jc: 'center' }),
			p('Right', { jc: 'right' }),
			p('Justified', { jc: 'both' }),
			p('Left', { jc: 'left' })
		].join('');
		const blocks = inEditor(await convertDocxToHtml(await docx(body, { styles: '' })));

		expect(block(blocks, 'Centered').attrs?.textAlign).toBe('center');
		expect(block(blocks, 'Right').attrs?.textAlign).toBe('right');
		expect(block(blocks, 'Justified').attrs?.textAlign).toBe('justify');
		// Left is the default, so it is not written out.
		expect(block(blocks, 'Left').attrs?.textAlign ?? null).toBeNull();
	});

	it('takes alignment from the paragraph style, unless the paragraph sets its own', async () => {
		const styles =
			style('Quote', 'Quote', '<w:pPr><w:jc w:val="center"/></w:pPr>') +
			style('Heading1', 'heading 1', '<w:pPr><w:jc w:val="right"/></w:pPr>');
		const body =
			p('From style', { style: 'Quote' }) +
			p('Own alignment', { style: 'Quote', jc: 'both' }) +
			p('Aligned heading', { style: 'Heading1' });
		const blocks = inEditor(await convertDocxToHtml(await docx(body, { styles })));

		expect(block(blocks, 'From style').attrs?.textAlign).toBe('center');
		expect(block(blocks, 'Own alignment').attrs?.textAlign).toBe('justify');
		const heading = block(blocks, 'Aligned heading');
		expect(heading.type).toBe('heading');
		expect(heading.attrs?.textAlign).toBe('right');
	});
});

describe('text color', () => {
	it('shows a paragraph in one color in that color', async () => {
		const blocks = inEditor(
			await convertDocxToHtml(await docx(p('Warning', { color: 'C00000' }), { styles: '' }))
		);
		expect(colorOf(block(blocks, 'Warning'))).toBe('rgb(192, 0, 0)');
	});

	it('preserves explicit black and individual run colours, leaving automatic colour unset', async () => {
		const body =
			p('Black', { color: '000000' }) +
			p('Auto', { color: 'auto' }) +
			runs(['Red ', 'FF0000'], ['blue', '0000FF']) +
			runs(['Partly ', 'FF0000'], ['plain', null]);
		const blocks = inEditor(await convertDocxToHtml(await docx(body, { styles: '' })));

		expect(colorOf(block(blocks, 'Black'))).toBe('rgb(0, 0, 0)');
		expect(colorOf(block(blocks, 'Auto'))).toBeNull();
		expect(colorOf(block(blocks, 'Red blue'))).toBe('rgb(255, 0, 0)');
		expect(
			block(blocks, 'Red blue').content?.[1]?.marks?.find((m) => m.type === 'textStyle')?.attrs
				?.color
		).toBe('rgb(0, 0, 255)');
		expect(colorOf(block(blocks, 'Partly plain'))).toBe('rgb(255, 0, 0)');
		expect(block(blocks, 'Partly plain').content?.[1]?.marks).toBeUndefined();
	});

	it('uses the color of the paragraph style, and a run color over it', async () => {
		const styles =
			style('Note', 'Note', '<w:rPr><w:color w:val="2E74B5"/></w:rPr>') +
			style('Heading2', 'heading 2', '<w:rPr><w:color w:val="00B050"/></w:rPr>');
		const body =
			p('Styled note', { style: 'Note' }) +
			p('Overridden note', { style: 'Note', color: 'FF0000' }) +
			p('Green heading', { style: 'Heading2' });
		const blocks = inEditor(await convertDocxToHtml(await docx(body, { styles })));

		expect(colorOf(block(blocks, 'Styled note'))).toBe('rgb(46, 116, 181)');
		expect(colorOf(block(blocks, 'Overridden note'))).toBe('rgb(255, 0, 0)');
		const heading = block(blocks, 'Green heading');
		expect(heading.type).toBe('heading');
		expect(colorOf(heading)).toBe('rgb(0, 176, 80)');
	});

	it('matches repeated paragraph texts to their own formatting, in order', async () => {
		const body = p('Total', { color: 'FF0000' }) + p('Total', { jc: 'center' });
		const blocks = inEditor(await convertDocxToHtml(await docx(body, { styles: '' })));
		const totals = blocks.filter((b) => textOf(b) === 'Total');
		expect(colorOf(totals[0])).toBe('rgb(255, 0, 0)');
		expect(totals[0].attrs?.textAlign ?? null).toBeNull();
		expect(colorOf(totals[1])).toBeNull();
		expect(totals[1].attrs?.textAlign).toBe('center');
	});
});

describe('table cell backgrounds', () => {
	// The docs editor's table cell reads its background from `style.backgroundColor`
	// (routes/docs/[id]/+page.svelte, TableCell backgroundColor parseHTML).
	async function cellBackgrounds(cells: string[], theme?: string): Promise<string[]> {
		const body = `<w:tbl><w:tr>${cells.join('')}</w:tr></w:tbl>`;
		const html = await convertDocxToHtml(await docx(body, { styles: '', theme }));
		const div = document.createElement('div');
		div.innerHTML = html;
		return [...div.querySelectorAll('td, th')].map(
			(td) => (td as HTMLElement).style.backgroundColor
		);
	}

	it('applies explicit fills, ignoring white, auto and unshaded cells', async () => {
		expect(
			await cellBackgrounds([
				cell('a', '<w:shd w:val="clear" w:color="auto" w:fill="D9E2F3"/>'),
				cell('b', '<w:shd w:val="clear" w:color="auto" w:fill="FFFFFF"/>'),
				cell('c', '<w:shd w:val="clear" w:color="auto" w:fill="auto"/>'),
				cell('d')
			])
		).toEqual(['rgb(217, 226, 243)', '', '', '']);
	});

	it('resolves theme fills, with tints, through the document theme', async () => {
		const theme =
			'<a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>' +
			'<a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>' +
			'<a:dk2><a:srgbClr val="44546A"/></a:dk2>' +
			'<a:accent1><a:srgbClr val="4472C4"/></a:accent1>';
		expect(
			await cellBackgrounds(
				[
					cell(
						'accent',
						'<w:shd w:val="clear" w:color="auto" w:fill="auto" w:themeFill="accent1"/>'
					),
					// Word's "Lighter 80%": tint 0x33 keeps 20% of the color, so each channel becomes
					// 255 - (255 - c) * 0.2. Word itself shows D9E2F3; this rounds instead of truncating.
					cell(
						'tinted',
						'<w:shd w:val="clear" w:color="auto" w:fill="auto" w:themeFill="accent1" w:themeFillTint="33"/>'
					),
					// Word writes text2 as dark2 in tables; the theme only defines dk2.
					cell('dark2', '<w:shd w:val="clear" w:color="auto" w:fill="auto" w:themeFill="dark2"/>'),
					cell('white', '<w:shd w:val="clear" w:color="auto" w:fill="auto" w:themeFill="light1"/>'),
					cell(
						'unknown',
						'<w:shd w:val="clear" w:color="auto" w:fill="auto" w:themeFill="accent6"/>'
					)
				],
				theme
			)
		).toEqual(['rgb(68, 114, 196)', 'rgb(218, 227, 243)', 'rgb(68, 84, 106)', '', '']);
	});

	it('works without a theme part', async () => {
		expect(
			await cellBackgrounds([
				cell('a', '<w:shd w:val="clear" w:color="auto" w:fill="auto" w:themeFill="accent1"/>'),
				cell('b', '<w:shd w:val="clear" w:color="auto" w:fill="FFC000"/>')
			])
		).toEqual(['', 'rgb(255, 192, 0)']);
	});
});

describe('documents without styling parts', () => {
	it('converts a document that has no styles part, keeping its structure', async () => {
		const html = await convertDocxToHtml(
			await docx(p('Just text') + p('More text', { jc: 'center' }))
		);
		const blocks = inEditor(html);
		expect(blocks.map(textOf)).toEqual(['Just text', 'More text']);
		// Without styles.xml the paragraph pass is skipped entirely.
		expect(blocks[1].attrs?.textAlign ?? null).toBeNull();
	});
});

const geometry = (landscape = false, count = 1) =>
	`<w:sectPr><w:pgSz w:w="${landscape ? 15840 : 12240}" w:h="${landscape ? 12240 : 15840}"${landscape ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="936" w:bottom="936" w:left="1080" w:right="1080"/><w:cols w:num="${count}" w:space="360"/></w:sectPr>`;
const endSection = (properties: string) => `<w:p><w:pPr>${properties}</w:pPr></w:p>`;
describe('section geometry', () => {
	it('keeps portrait → two columns → landscape → portrait as distinct model sections', async () => {
		const body =
			p('before') +
			endSection(geometry()) +
			p('columns') +
			endSection(geometry(false, 2)) +
			p('wide') +
			endSection(geometry(true)) +
			p('after') +
			geometry();
		const html = await convertDocxToHtml(await docx(body));
		const root = new DOMParser().parseFromString(html, 'text/html');
		const sections = [...root.querySelectorAll('section')];
		const layouts = sections.map((s) => JSON.parse(s.dataset.docSection!));
		expect(layouts.map((l) => l.columns.count)).toEqual([1, 2, 1, 1]);
		expect(layouts.map((l) => [l.width, l.height, l.orientation])).toEqual([
			[12240, 15840, 'portrait'],
			[12240, 15840, 'portrait'],
			[15840, 12240, 'landscape'],
			[12240, 15840, 'portrait']
		]);
		expect(layouts[1].columns.space).toBe(360);
		expect(layouts[1].columns.equalWidth).toBe(true);
		expect(layouts[2].margins.left).toBe(1080);
		expect(sections.map((s) => s.textContent)).toEqual(['before', 'columns', 'wide', 'after']);
		const editor = new Editor({
			element: document.createElement('div'),
			extensions: [
				StarterKit.configure({ trailingNode: { notAfter: ['docSection'] } }),
				DocSection.extend({
					addNodeView() {
						return null;
					}
				})
			],
			content: html
		});
		const json = editor.getJSON();
		expect(json.content!.map((n) => n.type)).toEqual(Array(4).fill('docSection'));
		editor.commands.setContent(JSON.parse(JSON.stringify(json)));
		expect(editor.getJSON()).toEqual(json);
		editor.destroy();
	});
	it('the paragraph carrying sectPr belongs to the section it ends, even with duplicate text', async () => {
		const html = await convertDocxToHtml(
			await docx(
				`<w:p><w:pPr>${geometry(false, 2)}</w:pPr><w:r><w:t>same</w:t></w:r></w:p>` +
					p('same') +
					geometry()
			)
		);
		const sections = [
			...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('section')
		];
		expect(sections.map((s) => s.textContent)).toEqual(['same', 'same']);
		expect(sections.map((s) => JSON.parse(s.dataset.docSection!).columns.count)).toEqual([2, 1]);
	});
	it('does not inherit columns or margins into the next section when omitted', () => {
		const sections = splitDocxSections(
			`<w:document xmlns:w="${W}"><w:body>${p('a')}${endSection(geometry(false, 2))}${p('b')}<w:sectPr/></w:body></w:document>`
		);
		expect(sections[1].layout.columns.count).toBe(1);
		expect(sections[1].layout.margins.left).toBe(1440);
	});
	it('exports distinct sections and preserves unknown section metadata', async () => {
		const { Document, Paragraph, Packer } = await import('docx');
		const { Blob: NodeBlob } = await import('node:buffer');
		const layouts = splitDocxSections(
			`<w:document xmlns:w="${W}"><w:body>${p('a')}${endSection(geometry())}${p('b')}${endSection(geometry(true).replace('</w:sectPr>', '<w:docGrid w:linePitch="360"/></w:sectPr>'))}${p('c')}${geometry(false, 2)}</w:body></w:document>`
		).map((s) => s.layout);
		const packed = await Packer.toBuffer(
			new Document({
				sections: layouts.map((l, i) => ({
					properties: sectionExportOptions(l),
					children: [new Paragraph(String(i))]
				}))
			})
		);
		const originalBlob = globalThis.Blob;
		vi.stubGlobal('Blob', NodeBlob);
		try {
			const result = await restoreSectionProperties(
				new NodeBlob([Uint8Array.from(packed).buffer]) as Blob,
				layouts
			);
			const zip = await JSZip.loadAsync(new Uint8Array(await result.arrayBuffer()));
			const exported = splitDocxSections(await zip.file('word/document.xml')!.async('string'));
			expect(exported.map((s) => s.layout.width)).toEqual([12240, 15840, 12240]);
			expect(exported.map((s) => s.layout.height)).toEqual([15840, 12240, 15840]);
			expect(exported.map((s) => s.layout.columns.count)).toEqual([1, 1, 2]);
			expect(exported[1].layout.sectPr).toContain('linePitch="360"');
		} finally {
			vi.stubGlobal('Blob', originalBlob);
		}
	});
});

describe('a Word file with a dangerous link', () => {
	const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
	/** A paragraph that holds one hyperlink to `target`, with or without section properties. */
	async function withLink(target: string, sections: boolean): Promise<ArrayBuffer> {
		const zip = await JSZip.loadAsync(await docx(''));
		zip.file(
			'word/_rels/document.xml.rels',
			`<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rL" Type="${R}/hyperlink" Target="${target}" TargetMode="External"/></Relationships>`
		);
		const sectPr = sections ? '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>' : '';
		zip.file(
			'word/document.xml',
			`<?xml version="1.0" encoding="UTF-8"?>
<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p><w:hyperlink r:id="rL"><w:r><w:t>click me</w:t></w:r></w:hyperlink></w:p>${sectPr}</w:body></w:document>`
		);
		return zip.generateAsync({ type: 'arraybuffer' });
	}

	// The file without section properties takes the path that used to skip the sanitizer.
	it.each([false, true])('drops a javascript: link (file with sections: %s)', async (sections) => {
		const html = await convertDocxToHtml(await withLink('javascript:alert(1)', sections));
		expect(html).toContain('click me');
		expect(html.toLowerCase()).not.toContain('javascript:');
	});

	it.each([false, true])('keeps an ordinary link (file with sections: %s)', async (sections) => {
		const html = await convertDocxToHtml(await withLink('https://example.test/page', sections));
		expect(html).toContain('href="https://example.test/page"');
	});
});

// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Heading from '@tiptap/extension-heading';
import Text from '@tiptap/extension-text';
import { LineHeight } from './LineHeight';
import { PageBreak } from './PageBreak';

let editor: Editor | null = null;

function makeEditor(content: string) {
	editor = new Editor({
		extensions: [Document, Paragraph, Heading, Text, LineHeight, PageBreak],
		content
	});
	return editor;
}

afterEach(() => {
	editor?.destroy();
	editor = null;
});

describe('LineHeight', () => {
	it('reads line-height from pasted or loaded HTML and writes it back', () => {
		const ed = makeEditor('<p style="line-height: 1.5;">spaced</p><h2>title</h2>');
		const [p, h] = ed.getJSON().content!;
		expect(p.attrs?.lineHeight).toBe('1.5');
		expect(h.attrs?.lineHeight).toBeNull();
		expect(ed.getHTML()).toContain('<p style="line-height: 1.5;">spaced</p>');
		expect(ed.getHTML()).toContain('<h2>title</h2>');
	});

	it('sets and clears the line height of the current paragraph', () => {
		const ed = makeEditor('<p>text</p>');
		ed.commands.setTextSelection(1);
		expect(ed.commands.setLineHeight('2')).toBe(true);
		expect(ed.getHTML()).toBe('<p style="line-height: 2;">text</p>');

		expect(ed.commands.unsetLineHeight()).toBe(true);
		expect(ed.getHTML()).toBe('<p>text</p>');
	});

	it('applies to headings too', () => {
		const ed = makeEditor('<h1>Heading</h1>');
		ed.commands.setTextSelection(1);
		ed.commands.setLineHeight('1.15');
		expect(ed.getHTML()).toBe('<h1 style="line-height: 1.15;">Heading</h1>');
		ed.commands.unsetLineHeight();
		expect(ed.getHTML()).toBe('<h1>Heading</h1>');
	});
});

describe('PageBreak', () => {
	it('parses both the editor and the legacy page-break markup', () => {
		const ed = makeEditor(
			'<p>a</p><div data-page-break="true"></div><p>b</p><hr class="page-break"><p>c</p>'
		);
		const types = ed.getJSON().content!.map((n) => n.type);
		expect(types).toEqual(['paragraph', 'pageBreak', 'paragraph', 'pageBreak', 'paragraph']);
		expect(ed.getHTML()).toContain('<div data-page-break="true" class="page-break"></div>');
	});

	it('inserts a page break at the cursor', () => {
		const ed = makeEditor('<p>before</p>');
		ed.commands.setTextSelection(7);
		expect(ed.commands.setPageBreak()).toBe(true);
		expect(ed.getJSON().content!.map((n) => n.type)).toContain('pageBreak');
	});

	it('is bound to Mod-Enter', () => {
		const ed = makeEditor('<p>x</p>');
		const shortcuts = PageBreak.config.addKeyboardShortcuts!.call({
			editor: ed
		} as never) as Record<string, () => boolean>;
		expect(Object.keys(shortcuts)).toEqual(['Mod-Enter']);
		ed.commands.setTextSelection(2);
		expect(shortcuts['Mod-Enter']()).toBe(true);
		expect(ed.getJSON().content!.some((n) => n.type === 'pageBreak')).toBe(true);
	});
});

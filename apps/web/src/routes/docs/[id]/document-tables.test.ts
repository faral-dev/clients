// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { Editor, type JSONContent } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import Paragraph from '@tiptap/extension-paragraph';
import Text from '@tiptap/extension-text';
import { PagTable, PagTableRow, TableCell, TableHeader } from './document-tables.js';

let editor: Editor | null = null;

function makeEditor(content: string): Editor {
	editor = new Editor({
		element: document.createElement('div'),
		extensions: [Document, Paragraph, Text, PagTable, PagTableRow, TableCell, TableHeader],
		content
	});
	return editor;
}

afterEach(() => {
	editor?.destroy();
	editor = null;
});

/** Collect nodes by type without depending on the table extension's nesting shape. */
function nodesOfType(root: JSONContent | undefined, type: string): JSONContent[] {
	const found: JSONContent[] = [];
	const walk = (node: JSONContent) => {
		if (node.type === type) found.push(node);
		for (const child of node.content ?? []) walk(child);
	};
	if (root) walk(root);
	return found;
}

describe('document table cells', () => {
	it('keeps header and cell background colours when parsing and rendering', () => {
		const view = makeEditor(
			'<table><tbody><tr><th style="background-color: rgb(1, 2, 3);" colspan="2">Head</th></tr>' +
				'<tr><td style="background-color: #ff0000;">A</td><td>B</td></tr></tbody></table>'
		);

		const root = view.getJSON().content?.[0];
		const header = nodesOfType(root, 'tableHeader')[0];
		const cells = nodesOfType(root, 'tableCell');
		const coloredCell = cells.find((cell) => cell.attrs?.backgroundColor);
		const plainCell = cells.find((cell) => !cell.attrs?.backgroundColor);

		expect(header?.attrs?.backgroundColor).toBe('rgb(1, 2, 3)');
		expect(header?.attrs?.colspan).toBe(2);
		expect(coloredCell?.attrs?.backgroundColor).toBe('rgb(255, 0, 0)');
		expect(plainCell).toBeDefined();

		const html = view.getHTML();
		expect(html).toContain('background-color: rgb(1, 2, 3)');
		expect(html).toContain('background-color: rgb(255, 0, 0)');
		expect(html).toContain('colspan="2"');
	});

	it('preserves row and column spans through the editor model', () => {
		const view = makeEditor(
			'<table><tbody><tr><th rowspan="2">Head</th><td>One</td></tr>' +
				'<tr><td>Two</td></tr></tbody></table>'
		);
		const header = nodesOfType(view.getJSON().content?.[0], 'tableHeader')[0];
		expect(header?.attrs?.rowspan).toBe(2);
		expect(view.getHTML()).toContain('rowspan="2"');
	});

	it('applies the background colour and border in the rendered cell node views', () => {
		const view = makeEditor(
			'<table><tbody><tr><td style="background-color: rgb(12, 34, 56);">Cell</td></tr></tbody></table>'
		);
		const cell = view.view.dom.querySelector('td') as HTMLTableCellElement | null;
		expect(cell).not.toBeNull();
		expect(cell?.style.backgroundColor).toBe('rgb(12, 34, 56)');
		expect(cell?.style.border).toContain('1px solid');
	});

	it('leaves ordinary table cells without a background style', () => {
		const view = makeEditor('<table><tbody><tr><td>Plain</td></tr></tbody></table>');
		const cell = nodesOfType(view.getJSON().content?.[0], 'tableCell')[0];
		expect(cell?.attrs?.backgroundColor ?? null).toBeNull();
		expect(view.getHTML()).not.toContain('background-color');
	});
});

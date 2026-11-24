// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Editor, type JSONContent } from '@tiptap/core';

// The image extension loads the vault; a plain image is enough here.
vi.mock('../../../routes/docs/[id]/encrypted-image.js', async () => {
	const { default: Image } = await import('@tiptap/extension-image');
	return { EncryptedImage: Image };
});

import { documentExtensions } from '../../../routes/docs/[id]/document-extensions.js';

// The colour, font, alignment and highlight of a document are attributes that a person with
// edit rights can set to any text. A value that is more than one CSS value is not rendered.

let editor: Editor | null = null;
afterEach(() => {
	editor?.destroy();
	editor = null;
});

const ATTACK = 'red; position:fixed; inset:0; background:url(https://outside.example/x)';

function html(content: JSONContent[]): string {
	editor = new Editor({
		extensions: documentExtensions(),
		content: { type: 'doc', content }
	});
	return editor.getHTML();
}
const text = (marks: JSONContent['marks']) => ({ type: 'text', text: 'word', marks });
const paragraph = (attrs: Record<string, unknown>, marks: JSONContent['marks'] = []) => ({
	type: 'paragraph',
	attrs,
	content: [text(marks)]
});

describe('the style values of the editor extensions', () => {
	it('renders plain values as before', () => {
		const out = html([
			paragraph({ textAlign: 'center' }, [
				{ type: 'textStyle', attrs: { color: '#ff0000', fontFamily: '"Times New Roman", serif' } },
				{ type: 'highlight', attrs: { color: 'rgb(255, 255, 0)' } }
			])
		]);
		expect(out).toContain('text-align: center');
		expect(out).toContain('color: rgb(255, 0, 0)');
		expect(out).toContain('Times New Roman');
		expect(out).toContain('background-color: rgb(255, 255, 0)');
	});

	it.each([
		['a colour', paragraph({}, [{ type: 'textStyle', attrs: { color: ATTACK } }])],
		['a font', paragraph({}, [{ type: 'textStyle', attrs: { fontFamily: ATTACK } }])],
		['a highlight', paragraph({}, [{ type: 'highlight', attrs: { color: ATTACK } }])],
		['an alignment', paragraph({ textAlign: ATTACK })],
		['an alignment that is no alignment', paragraph({ textAlign: 'expression(1)' })]
	])('leaves out %s that is more than one value', (_name, node) => {
		const out = html([node]);
		expect(out).toContain('word');
		expect(out).not.toContain('position');
		expect(out).not.toContain('outside.example');
		expect(out).not.toContain('expression');
	});

	it('does not render a function that loads an address', () => {
		const out = html([
			paragraph({}, [{ type: 'textStyle', attrs: { color: 'url(https://outside.example/x)' } }])
		]);
		expect(out).not.toContain('outside.example');
	});
});

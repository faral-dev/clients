/**
 * The extensions that make up a Faral document: its schema and its formatting. The editor adds
 * the ones that only change how it shows the document (placeholder, pages); a Word export from
 * Drive reads the stored content with these alone, so both see the same document.
 */

import type { AnyExtension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TextStyle } from '@tiptap/extension-text-style';
import Color from '@tiptap/extension-color';
import FontFamily from '@tiptap/extension-font-family';
import TextAlign from '@tiptap/extension-text-align';
import Highlight from '@tiptap/extension-highlight';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import Subscript from '@tiptap/extension-subscript';
import Superscript from '@tiptap/extension-superscript';
import HorizontalRule from '@tiptap/extension-horizontal-rule';
import { checkedStyles } from '$lib/components/rich-text/checked-styles.js';
import { DocxFormatting } from '$lib/components/rich-text/DocxFormatting.js';
import { LineHeight } from '$lib/components/rich-text/LineHeight.js';
import { PageBreak } from '$lib/components/rich-text/PageBreak.js';
import { DocSection } from '$lib/components/rich-text/DocSection.js';
import { EncryptedImage } from './encrypted-image.js';
import { PagTable, PagTableRow, TableCell, TableHeader } from './document-tables.js';

export function documentExtensions(): AnyExtension[] {
	return [
		StarterKit.configure({
			trailingNode: { notAfter: ['docSection'] },
			heading: { levels: [1, 2, 3] },
			horizontalRule: false,
			link: { openOnClick: false },
			underline: {}
		}),
		EncryptedImage,
		PagTable.configure({ resizable: true }),
		PagTableRow,
		TableCell,
		TableHeader,
		TextStyle,
		// These join a stored value into a style; `checkedStyles` leaves out a value that is
		// more than one plain CSS value.
		checkedStyles(Color),
		checkedStyles(FontFamily),
		checkedStyles(TextAlign).configure({ types: ['heading', 'paragraph'] }),
		checkedStyles(Highlight).configure({ multicolor: true }),
		TaskList,
		TaskItem.configure({ nested: true }),
		Subscript,
		Superscript,
		HorizontalRule,
		LineHeight,
		DocxFormatting,
		PageBreak,
		DocSection
	];
}

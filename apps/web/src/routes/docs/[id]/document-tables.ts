import { cssDeclaration } from '$lib/utils/css-value.js';
import type { Editor } from '@tiptap/core';
import { Table } from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableCellBase from '@tiptap/extension-table-cell';
import TableHeaderBase from '@tiptap/extension-table-header';
import { PaginationTable } from 'tiptap-table-plus/dist/pagination/index.js';
// Extend pagination table cells to preserve background-color
const bgAttr = {
	backgroundColor: {
		default: null,
		parseHTML: (element: HTMLElement) => element.style.backgroundColor || null,
		renderHTML: (attributes: Record<string, unknown>) => {
			// The value is stored content: checked before it becomes CSS.
			const style = cssDeclaration('background-color', attributes.backgroundColor);
			return style ? { style } : {};
		}
	}
};

function cellNodeView(typeName: string, editor: Editor) {
	return ({ node }: { node: any }) => {
		const dom = document.createElement(typeName === 'tableHeader' ? 'th' : 'td');
		const tableNode = editor?.extensionManager.extensions.find((ext: any) => ext.name === 'table');
		const borderColor = tableNode ? (tableNode as any).options.borderColor || '#d0d0d0' : '#d0d0d0';
		dom.style.border = `1px solid ${borderColor}`;

		const applyAttrs = (n: any) => {
			dom.style.gridColumn = `auto / span ${n.attrs.colspan || 1}`;
			dom.rowSpan = n.attrs.rowspan || 1;
			dom.setAttribute('colspan', `${n.attrs.colspan || 1}`);
			if (n.attrs.backgroundColor) {
				dom.style.backgroundColor = n.attrs.backgroundColor;
			} else {
				dom.style.backgroundColor = '';
			}
		};
		applyAttrs(node);

		return {
			dom,
			contentDOM: dom,
			update(updatedNode: any) {
				if (updatedNode.type.name !== typeName) return false;
				applyAttrs(updatedNode);
				return true;
			}
		};
	};
}

export const TableCell = (PaginationTable?.TableCellPlus ?? TableCellBase).extend({
	addAttributes() {
		return { ...this.parent?.(), ...bgAttr };
	},
	addNodeView() {
		return cellNodeView('tableCell', this.editor);
	}
});

export const TableHeader = (PaginationTable?.TableHeaderPlus ?? TableHeaderBase).extend({
	addAttributes() {
		return { ...this.parent?.(), ...bgAttr };
	},
	addNodeView() {
		return cellNodeView('tableHeader', this.editor);
	}
});

export const PagTableRow = PaginationTable?.TableRowPlus ?? TableRow;
export const PagTable = PaginationTable?.TablePlus ?? Table;

import { Node } from '@tiptap/core';

declare module '@tiptap/core' {
	interface Commands<ReturnType> {
		pageBreak: {
			setPageBreak: () => ReturnType;
		};
	}
}

export const PageBreak = Node.create({
	name: 'pageBreak',

	group: 'block',

	atom: true,

	parseHTML() {
		return [{ tag: 'div[data-page-break="true"]' }, { tag: 'hr.page-break' }];
	},

	renderHTML() {
		return ['div', { 'data-page-break': 'true', class: 'page-break' }];
	},

	addCommands() {
		return {
			setPageBreak:
				() =>
				({ chain }) => {
					return chain().insertContent({ type: this.name }).run();
				}
		};
	},

	addKeyboardShortcuts() {
		return {
			'Mod-Enter': () => this.editor.commands.setPageBreak()
		};
	}
});

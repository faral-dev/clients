import { cssDeclaration } from '$lib/utils/css-value.js';
import { Extension } from '@tiptap/core';

declare module '@tiptap/core' {
	interface Commands<ReturnType> {
		lineHeight: {
			setLineHeight: (height: string) => ReturnType;
			unsetLineHeight: () => ReturnType;
		};
	}
}

export const LineHeight = Extension.create({
	name: 'lineHeight',

	addGlobalAttributes() {
		return [
			{
				types: ['paragraph', 'heading'],
				attributes: {
					lineHeight: {
						default: null,
						parseHTML: (element) => element.style.lineHeight || null,
						renderHTML: (attributes) => {
							// The value is stored content: checked before it becomes CSS.
							const style = cssDeclaration('line-height', attributes.lineHeight);
							return style ? { style } : {};
						}
					}
				}
			}
		];
	},

	addCommands() {
		return {
			setLineHeight:
				(height: string) =>
				({ commands }) => {
					return (
						commands.updateAttributes('paragraph', { lineHeight: height }) ||
						commands.updateAttributes('heading', { lineHeight: height })
					);
				},
			unsetLineHeight:
				() =>
				({ commands }) => {
					return (
						commands.resetAttributes('paragraph', 'lineHeight') ||
						commands.resetAttributes('heading', 'lineHeight')
					);
				}
		};
	}
});

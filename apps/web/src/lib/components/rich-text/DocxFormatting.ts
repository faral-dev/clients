import { cssDeclaration } from '$lib/utils/css-value.js';
import { Extension } from '@tiptap/core';

// A narrow allowlist retains imported metrics without accepting arbitrary positioning CSS.
const properties = [
	'font-size',
	'font-family',
	'font-weight',
	'font-style',
	'color',
	'text-decoration',
	'margin-top',
	'margin-bottom',
	'text-indent',
	'break-before',
	'break-after',
	'break-inside'
];
export const DocxFormatting = Extension.create({
	name: 'docxFormatting',
	addGlobalAttributes() {
		return [
			{
				types: ['paragraph', 'heading'],
				attributes: {
					docxFormat: {
						default: null,
						parseHTML: (el: HTMLElement) => {
							const style: Record<string, string> = {};
							for (const key of properties) {
								const value = el.style.getPropertyValue(key);
								if (value) style[key] = value;
							}
							return Object.keys(style).length ? style : null;
						},
						renderHTML: (attrs) => {
							const style = attrs.docxFormat as Record<string, string> | null;
							if (!style) return {};
							// Each value is stored content: checked before it becomes CSS.
							const css = properties
								.map((key) => cssDeclaration(key, style[key]))
								.filter(Boolean)
								.join(';');
							return css ? { style: css } : {};
						}
					}
				}
			},
			{
				types: ['textStyle'],
				attributes: Object.fromEntries(
					['fontSize', 'fontWeight', 'fontStyle', 'backgroundColor', 'textDecoration'].map(
						(key) => [
							key,
							{
								default: null,
								parseHTML: (el: HTMLElement) => el.style[key as 'fontSize'] || null,
								renderHTML: (attrs: Record<string, string>) => {
									const style = cssDeclaration(
										key.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()),
										attrs[key]
									);
									return style ? { style } : {};
								}
							}
						]
					)
				)
			}
		];
	}
});

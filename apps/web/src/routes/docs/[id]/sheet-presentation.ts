import { cssFontFamily, cssValue } from '$lib/utils/css-value.js';
import type { CellStyle } from './sheet-types.js';

const ALIGNS = new Set(['left', 'center', 'right', 'justify']);
const SIDES = new Set(['top', 'right', 'bottom', 'left']);

/**
 * The CSS of a cell. Every value comes from the stored sheet, which a person with edit
 * rights writes: each one is checked before it becomes CSS (css-value.ts).
 */
export function cellStyleCss(s?: CellStyle, numeric = false): string {
	const align = s?.align && ALIGNS.has(s.align) ? s.align : numeric ? 'right' : 'left';
	const css = [`text-align:${align}`];
	if (!s) return css.join(';');
	css.push('padding-left:2px;padding-right:2px');
	if (s.bold) css.push('font-weight:700');
	if (s.italic) css.push('font-style:italic');
	const family = cssFontFamily(s.fontFamily);
	if (family) css.push(`font-family:${JSON.stringify(family)},sans-serif`);
	const size = Number(s.fontSize);
	if (s.fontSize && Number.isFinite(size) && size > 0 && size <= 400)
		css.push(`font-size:${size}pt`);
	const color = cssValue(s.color);
	if (color) css.push(`color:${color}`);
	const bgColor = cssValue(s.bgColor);
	if (bgColor) css.push(`background-color:${bgColor}`);
	if (s.underline || s.strike)
		css.push(
			`text-decoration:${[s.underline ? 'underline' : '', s.strike ? 'line-through' : ''].join(' ')}`
		);
	const valign = { top: 'flex-start', center: 'center', bottom: 'flex-end' }[s.valign as 'top'];
	if (valign) css.push(`align-items:${valign}`);
	for (const [side, border] of Object.entries(s.borders ?? {})) {
		if (!SIDES.has(side) || typeof border?.style !== 'string') continue;
		const width =
			border.style === 'thick'
				? 3
				: border.style.startsWith('medium') || border.style === 'double'
					? 2
					: 1;
		const line =
			border.style === 'double'
				? 'double'
				: /dash/i.test(border.style)
					? 'dashed'
					: /dot|hair/i.test(border.style)
						? 'dotted'
						: 'solid';
		css.push(`border-${side}:${width}px ${line} ${cssValue(border.color) ?? 'currentColor'}`);
	}
	return css.join(';');
}

export function cellTextCss(s?: CellStyle): string {
	const css = [
		s?.wrap ? 'white-space:pre-wrap;overflow-wrap:break-word;text-overflow:clip' : 'white-space:pre'
	];
	if (s?.rotation === 255) css.push('writing-mode:vertical-rl;text-orientation:upright');
	else if (s?.rotation)
		css.push(
			`transform:rotate(${s.rotation <= 90 ? -s.rotation : s.rotation - 90}deg);width:max-content;flex-shrink:0;text-overflow:clip`
		);
	return css.join(';');
}

/** Keyboard navigation must never leave the selection on a hidden or covered cell. */
export function nextVisibleCell(
	sheet: import('./sheet-types.js').SheetTab,
	row: number,
	col: number,
	dr: number,
	dc: number
) {
	const origin = { row, col };
	const merge = sheet.merges?.find(
		(m) => row >= m.s.r && row <= m.e.r && col >= m.s.c && col <= m.e.c
	);
	row = (merge ? (dr > 0 ? merge.e.r : merge.s.r) : row) + dr;
	col = (merge ? (dc > 0 ? merge.e.c : merge.s.c) : col) + dc;
	while (row >= 0 && row < sheet.rowCount && col >= 0 && col < sheet.colCount) {
		if (!sheet.hiddenRows?.includes(row) && !sheet.hiddenCols?.includes(col)) {
			const target = sheet.merges?.find(
				(m) => row >= m.s.r && row <= m.e.r && col >= m.s.c && col <= m.e.c
			);
			return target ? { row: target.s.r, col: target.s.c } : { row, col };
		}
		row += dr;
		col += dc;
	}
	return origin;
}

export function internalLinkTarget(target: string, sheets: import('./sheet-types.js').SheetTab[]) {
	const match = target.match(/^#(?:'((?:[^']|'')+)'|([^!]+))!\$?([A-Z]+)\$?(\d+)$/i);
	if (!match) return undefined;
	const sheet = sheets.find(
		(s) =>
			!s.hidden &&
			s.name.toLowerCase() === (match[1]?.replace(/''/g, "'") ?? match[2]).toLowerCase()
	);
	if (!sheet) return undefined;
	let col = 0;
	for (const letter of match[3].toUpperCase()) col = col * 26 + letter.charCodeAt(0) - 64;
	const row = Number(match[4]) - 1;
	col--;
	if (row < 0 || row >= sheet.rowCount || col >= sheet.colCount) return undefined;
	return { sheetId: sheet.id, row, col };
}

/** Common Excel colour directives are presentation, not changes to the stored number. */
export function numberFormatColor(value: unknown, format?: string): string | undefined {
	if (typeof value !== 'number' || !format || /\[[<>=]/.test(format)) return undefined;
	const sections = format.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/);
	const section =
		sections[value < 0 && sections.length > 1 ? 1 : value === 0 && sections.length > 2 ? 2 : 0];
	const color = section
		.match(/\[(Black|Blue|Cyan|Green|Magenta|Red|White|Yellow)\]/i)?.[1]
		.toLowerCase();
	return color
		? (
				{
					black: '#000000',
					blue: '#0000ff',
					cyan: '#00ffff',
					green: '#008000',
					magenta: '#ff00ff',
					red: '#ff0000',
					white: '#ffffff',
					yellow: '#ffff00'
				} as Record<string, string>
			)[color]
		: undefined;
}

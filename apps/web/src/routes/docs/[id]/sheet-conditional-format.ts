import { utils } from 'xlsx';
import type { CellStyle, SheetTab } from './sheet-types.js';

type Range = { s: { r: number; c: number }; e: { r: number; c: number } };
type Threshold = { type: string; value: number };
export interface ConditionalRule {
	ranges: Range[];
	type: string;
	priority: number;
	stop: boolean;
	thresholds: Threshold[];
	colors: string[];
	style: CellStyle;
	operator: string;
	operands: number[];
	showValue: boolean;
	minLength: number;
	maxLength: number;
}
const nodes = (el: Element | Document, tag: string) =>
	Array.from(el.getElementsByTagNameNS('*', tag));
const rgb = (el?: Element) => {
	const hex = el?.getAttribute('rgb')?.slice(-6);
	return hex && /^[a-f\d]{6}$/i.test(hex) ? `#${hex}` : undefined;
};

/** Read the retained XML too, so workbooks imported by the previous version improve on reopen. */
export function parseConditionalFormats(xml?: string, stylesXml?: string): ConditionalRule[] {
	if (!xml) return [];
	const parser = new DOMParser(),
		doc = parser.parseFromString(`<rules>${xml}</rules>`, 'application/xml');
	const dxfs = stylesXml ? nodes(parser.parseFromString(stylesXml, 'application/xml'), 'dxf') : [];
	const rules: ConditionalRule[] = [];
	for (const block of nodes(doc, 'conditionalFormatting')) {
		const ranges = (block.getAttribute('sqref') ?? '')
			.split(/\s+/)
			.filter((ref) => /^\$?[A-Z]+\$?\d+(?::\$?[A-Z]+\$?\d+)?$/i.test(ref))
			.map((ref) => utils.decode_range(ref.replace(/\$/g, '')));
		for (const rule of nodes(block, 'cfRule')) {
			const type = rule.getAttribute('type') ?? '';
			if (!['colorScale', 'dataBar', 'cellIs'].includes(type)) continue;
			const dxf = dxfs[Number(rule.getAttribute('dxfId') ?? -1)],
				style: CellStyle = {};
			if (dxf) {
				const fill = rgb(nodes(dxf, 'fgColor')[0]);
				if (fill) style.bgColor = fill;
				const font = nodes(dxf, 'font')[0];
				if (font) {
					const color = rgb(nodes(font, 'color')[0]);
					if (color) style.color = color;
					for (const [tag, key] of [
						['b', 'bold'],
						['i', 'italic'],
						['u', 'underline']
					] as const) {
						const attr = nodes(font, tag)[0];
						if (attr) style[key] = !['0', 'false'].includes(attr.getAttribute('val') ?? '1');
					}
				}
			}
			const bar = nodes(rule, 'dataBar')[0];
			rules.push({
				ranges,
				type,
				priority: Number(rule.getAttribute('priority') ?? 0),
				stop: ['1', 'true'].includes(rule.getAttribute('stopIfTrue') ?? ''),
				thresholds: nodes(rule, 'cfvo').map((el) => ({
					type: el.getAttribute('type') ?? '',
					value: Number(el.getAttribute('val'))
				})),
				colors: nodes(rule, 'color')
					.map(rgb)
					.filter((c): c is string => !!c),
				style,
				operator: rule.getAttribute('operator') ?? '',
				operands: nodes(rule, 'formula').map((el) =>
					/^[-+]?\d*\.?\d+(?:e[-+]?\d+)?$/i.test(el.textContent?.trim() ?? '')
						? Number(el.textContent)
						: NaN
				),
				showValue: !['0', 'false'].includes(bar?.getAttribute('showValue') ?? ''),
				minLength: Number(bar?.getAttribute('minLength') ?? 10),
				maxLength: Number(bar?.getAttribute('maxLength') ?? 90)
			});
		}
	}
	return rules.sort((a, b) => a.priority - b.priority);
}
const contains = (ranges: Range[], row: number, col: number) =>
	ranges.some((r) => row >= r.s.r && row <= r.e.r && col >= r.s.c && col <= r.e.c);
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
function threshold(t: Threshold, values: number[]): number {
	if (t.type === 'num') return t.value;
	if (!values.length) return NaN;
	const min = values[0],
		max = values[values.length - 1];
	if (t.type === 'min') return min;
	if (t.type === 'max') return max;
	if (t.type === 'percent') return min + ((max - min) * t.value) / 100;
	if (t.type === 'percentile') {
		const index = (Math.max(0, Math.min(100, t.value)) / 100) * (values.length - 1),
			lo = Math.floor(index);
		return values[lo] + (values[Math.ceil(index)] - values[lo]) * (index - lo);
	}
	return NaN; // Formula thresholds need a separate expression evaluator.
}
function blend(a: string, b: string, weight: number) {
	return (
		'#' +
		[1, 3, 5]
			.map((i) =>
				Math.round(
					parseInt(a.slice(i, i + 2), 16) * (1 - weight) + parseInt(b.slice(i, i + 2), 16) * weight
				)
					.toString(16)
					.padStart(2, '0')
			)
			.join('')
	);
}
export interface ConditionalAppearance {
	style: CellStyle;
	bar?: { left: number; width: number; color: string };
	hideValue?: boolean;
}

/** Calculate range statistics once per grid update, using current formula results, never source caches alone. */
export function conditionalFormatter(
	sheet: SheetTab,
	rules: ConditionalRule[],
	getValue: (row: number, col: number) => unknown
) {
	const prepared = rules.map((rule) => {
		const values = Object.keys(sheet.cells)
			.map((key) => utils.decode_cell(key))
			.filter(({ r, c }) => contains(rule.ranges, r, c))
			.map(({ r, c }) => getValue(r, c))
			.filter(finite)
			.sort((a, b) => a - b);
		return { rule, limits: rule.thresholds.map((t) => threshold(t, values)) };
	});
	return (row: number, col: number, value: unknown): ConditionalAppearance => {
		const result: ConditionalAppearance = { style: {} };
		if (!finite(value)) return result;
		for (const { rule, limits } of prepared) {
			if (!contains(rule.ranges, row, col)) continue;
			let style: CellStyle = {},
				matched = false;
			if (
				rule.type === 'colorScale' &&
				[2, 3].includes(limits.length) &&
				limits.length === rule.colors.length &&
				limits.every(finite)
			) {
				const i = limits.length === 3 && value > limits[1] ? 1 : 0;
				const weight =
					limits[i + 1] === limits[i]
						? 0
						: Math.max(0, Math.min(1, (value - limits[i]) / (limits[i + 1] - limits[i])));
				style.bgColor = blend(rule.colors[i], rule.colors[i + 1], weight);
				matched = true;
			} else if (rule.type === 'cellIs' && rule.operands.length && rule.operands.every(finite)) {
				const [a, b] = rule.operands;
				matched =
					(
						{
							lessThan: value < a,
							lessThanOrEqual: value <= a,
							greaterThan: value > a,
							greaterThanOrEqual: value >= a,
							equal: value === a,
							notEqual: value !== a,
							between: value >= a && value <= b,
							notBetween: value < a || value > b
						} as Record<string, boolean>
					)[rule.operator] ?? false;
				if (matched) style = rule.style;
			} else if (
				rule.type === 'dataBar' &&
				limits.length === 2 &&
				limits.every(finite) &&
				rule.colors[0] &&
				!result.bar
			) {
				const [lo, hi] = limits;
				if (lo >= 0 && value >= 0) {
					const ratio = hi === lo ? 1 : Math.max(0, Math.min(1, (value - lo) / (hi - lo)));
					result.bar = {
						left: 0,
						width: rule.minLength + (rule.maxLength - rule.minLength) * ratio,
						color: rule.colors[0]
					};
				} else {
					const min = Math.min(0, lo),
						max = Math.max(0, hi),
						span = max - min;
					const zero = span ? (-min / span) * 100 : 0,
						end = span ? ((Math.max(min, Math.min(max, value)) - min) / span) * 100 : 0;
					result.bar = {
						left: Math.min(zero, end),
						width: Math.abs(end - zero),
						color: rule.colors[0]
					};
				}
				result.hideValue = !rule.showValue;
				matched = true;
			}
			if (matched) {
				result.style = { ...style, ...result.style };
				if (rule.stop) break;
			}
		}
		return result;
	};
}

export function sheetGridlines(xml?: string): boolean {
	if (!xml) return true;
	const view = nodes(new DOMParser().parseFromString(xml, 'application/xml'), 'sheetView')[0];
	return !['0', 'false'].includes(view?.getAttribute('showGridLines') ?? '1');
}

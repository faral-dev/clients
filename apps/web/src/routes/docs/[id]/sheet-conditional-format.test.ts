// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import {
	parseConditionalFormats,
	conditionalFormatter,
	sheetGridlines
} from './sheet-conditional-format';
import { numberFormatColor } from './sheet-presentation';
import type { SheetTab } from './sheet-types';
const sheet = {
	cells: { A1: { value: 0 }, A2: { value: 50 }, A3: { value: 100 } }
} as unknown as SheetTab;
const scale =
	'<conditionalFormatting sqref="A1:A3"><cfRule type="colorScale" priority="1"><colorScale><cfvo type="min"/><cfvo type="percentile" val="50"/><cfvo type="max"/><color rgb="FFFF0000"/><color rgb="FFFFFF00"/><color rgb="FF00FF00"/></colorScale></cfRule></conditionalFormatting>';
describe('conditional presentation', () => {
	it('interpolates numeric values, clamps endpoints and ignores text', () => {
		const paint = conditionalFormatter(
			sheet,
			parseConditionalFormats(scale),
			(r) => [0, 50, 100][r]
		);
		expect(paint(0, 0, -5).style.bgColor).toBe('#ff0000');
		expect(paint(1, 0, 25).style.bgColor).toBe('#ff8000');
		expect(paint(1, 0, 50).style.bgColor).toBe('#ffff00');
		expect(paint(2, 0, 200).style.bgColor).toBe('#00ff00');
		expect(paint(0, 1, 50).style).toEqual({});
		expect(paint(0, 0, '50').style).toEqual({});
	});
	it('recalculates range thresholds after a dependency changes', () => {
		const rules = parseConditionalFormats(scale);
		expect(conditionalFormatter(sheet, rules, (r) => [0, 50, 100][r])(1, 0, 50).style.bgColor).toBe(
			'#ffff00'
		);
		expect(
			conditionalFormatter(sheet, rules, (r) => [0, 100, 200][r])(1, 0, 50).style.bgColor
		).toBe('#ff8000');
	});
	it('renders numeric cell comparisons using retained differential styles and priority', () => {
		const styles =
			'<styleSheet><dxfs><dxf><fill><patternFill><fgColor rgb="FFF4CCCC"/></patternFill></fill></dxf></dxfs></styleSheet>';
		const xml =
			'<conditionalFormatting sqref="A1:A3"><cfRule type="cellIs" priority="1" stopIfTrue="1" operator="lessThan" dxfId="0"><formula>0</formula></cfRule></conditionalFormatting>' +
			scale;
		const paint = conditionalFormatter(
			sheet,
			parseConditionalFormats(xml, styles),
			(r) => [0, 50, 100][r]
		);
		expect(paint(0, 0, -1).style.bgColor).toBe('#F4CCCC');
		expect(paint(0, 0, 50).style.bgColor).toBe('#ffff00');
	});
	it('preserves values while drawing bars and honours showValue', () => {
		const xml =
			'<conditionalFormatting sqref="A1:A3"><cfRule type="dataBar"><dataBar showValue="0"><cfvo type="min"/><cfvo type="max"/><color rgb="FF5B9BD5"/></dataBar></cfRule></conditionalFormatting>';
		const paint = conditionalFormatter(sheet, parseConditionalFormats(xml), (r) => [0, 50, 100][r]);
		expect(paint(1, 0, 50)).toEqual({
			style: {},
			bar: { left: 0, width: 50, color: '#5B9BD5' },
			hideValue: true
		});
	});
	it('honours gridline visibility without altering cell borders', () => {
		expect(sheetGridlines()).toBe(true);
		expect(sheetGridlines('<sheetViews><sheetView showGridLines="0"/></sheetViews>')).toBe(false);
	});
	it('applies explicit number-format colours to the correct sign section', () => {
		expect(numberFormatColor(-5, '$0;[Red]($0)')).toBe('#ff0000');
		expect(numberFormatColor(5, '$0;[Red]($0)')).toBeUndefined();
		expect(numberFormatColor(0, '0;[Red]-0;[Blue]0')).toBe('#0000ff');
	});
});

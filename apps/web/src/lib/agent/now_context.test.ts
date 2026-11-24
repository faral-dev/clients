import { describe, it, expect } from 'vitest';
import { buildNowContextMessage, resolveTimezone } from './now_context.js';

describe('buildNowContextMessage', () => {
	const fixedNow = new Date('2026-05-22T17:30:00Z');

	it('uses role: system', () => {
		expect(buildNowContextMessage(fixedNow, 'UTC').role).toBe('system');
	});

	it('includes the ISO timestamp verbatim', () => {
		const msg = buildNowContextMessage(fixedNow, 'UTC');
		expect(msg.content).toContain('2026-05-22T17:30:00.000Z');
	});

	it('includes the timezone string', () => {
		const msg = buildNowContextMessage(fixedNow, 'Europe/Amsterdam');
		expect(msg.content).toContain('Europe/Amsterdam');
	});

	it('renders a human-readable date with weekday', () => {
		// 2026-05-22 was a Friday.
		const msg = buildNowContextMessage(fixedNow, 'UTC');
		expect(msg.content).toMatch(/Friday/);
		expect(msg.content).toMatch(/May/);
		expect(msg.content).toMatch(/2026/);
	});

	it('renders different local times for different timezones at the same instant', () => {
		const utc = buildNowContextMessage(fixedNow, 'UTC').content;
		const ams = buildNowContextMessage(fixedNow, 'Europe/Amsterdam').content;
		const tokyo = buildNowContextMessage(fixedNow, 'Asia/Tokyo').content;
		// 17:30 UTC === 19:30 Europe/Amsterdam (DST) === 02:30 next-day Asia/Tokyo
		expect(utc).toContain('05:30 PM');
		expect(ams).toContain('07:30 PM');
		expect(tokyo).toContain('02:30 AM');
	});

	it('falls back gracefully on an invalid timezone', () => {
		const msg = buildNowContextMessage(fixedNow, 'Not/A/Zone');
		// The label still gets included; the human gloss collapses to the
		// ISO rather than throwing.
		expect(msg.content).toContain('Not/A/Zone');
		expect(msg.content).toContain('2026-05-22T17:30:00.000Z');
	});

	it('instructs the model to use ISO 8601 UTC for tool calls', () => {
		const msg = buildNowContextMessage(fixedNow, 'UTC');
		expect(msg.content).toMatch(/ISO 8601/);
		expect(msg.content).toMatch(/UTC/);
	});

	it('defaults `now` to the wall clock at call time', () => {
		const before = Date.now();
		const msg = buildNowContextMessage(undefined, 'UTC');
		const after = Date.now();
		// Extract the ISO from the content and round-trip parse it.
		const match = (msg.content ?? '').match(/(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)/);
		expect(match).not.toBeNull();
		const t = Date.parse(match![1]);
		expect(t).toBeGreaterThanOrEqual(before);
		expect(t).toBeLessThanOrEqual(after);
	});
});

describe('resolveTimezone', () => {
	it('returns a non-empty string', () => {
		const tz = resolveTimezone();
		expect(typeof tz).toBe('string');
		expect(tz.length).toBeGreaterThan(0);
	});
});

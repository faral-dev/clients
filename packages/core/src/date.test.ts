import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { formatDate, formatRelativeDate, formatFullDate } from './date';

describe('formatDate', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		// Fix "now" to 2026-02-16T12:00:00Z
		vi.setSystemTime(new Date('2026-02-16T12:00:00Z'));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('returns time string for today', () => {
		const result = formatDate('2026-02-16T09:30:00Z');
		// Should contain hours and minutes in some locale format
		expect(result).toMatch(/\d{1,2}:\d{2}/);
	});

	it('returns "Yesterday" for yesterday', () => {
		const result = formatDate('2026-02-15T09:30:00Z');
		expect(result).toBe('Yesterday');
	});

	it('returns short weekday within the last week', () => {
		// 3 days ago = Friday Feb 13
		const result = formatDate('2026-02-13T09:30:00Z');
		// Should be a short weekday like "Fri"
		expect(result).toMatch(/\w+/);
		expect(result).not.toBe('Yesterday');
	});

	it('returns "Mon DD" for same year', () => {
		const result = formatDate('2026-01-05T09:30:00Z');
		// Should contain month and day but not year
		expect(result).toMatch(/\w+\s+\d+/);
	});

	it('returns date with year for different year', () => {
		const result = formatDate('2025-06-15T09:30:00Z');
		// Should contain the year 2025
		expect(result).toContain('2025');
	});
});

describe('formatRelativeDate', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-02-16T12:00:00Z'));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('returns "just now" for seconds ago', () => {
		const result = formatRelativeDate('2026-02-16T11:59:30Z');
		expect(result).toBe('just now');
	});

	it('returns "N min ago" for minutes ago', () => {
		const result = formatRelativeDate('2026-02-16T11:45:00Z');
		expect(result).toBe('15 min ago');
	});

	it('returns "1 hour ago" for singular hour', () => {
		const result = formatRelativeDate('2026-02-16T11:00:00Z');
		expect(result).toBe('1 hour ago');
	});

	it('returns "N hours ago" for plural hours', () => {
		const result = formatRelativeDate('2026-02-16T09:00:00Z');
		expect(result).toBe('3 hours ago');
	});

	it('returns "yesterday at HH:MM" for yesterday', () => {
		// Must be 24-48 hours ago to trigger diffDays === 1
		const result = formatRelativeDate('2026-02-15T08:00:00Z');
		expect(result).toMatch(/^yesterday at \d{1,2}:\d{2}/);
	});

	it('returns weekday for within the last week', () => {
		// 3 days ago
		const result = formatRelativeDate('2026-02-13T14:30:00Z');
		expect(result).toMatch(/\w+ at \d{1,2}:\d{2}/);
	});

	it('delegates to formatFullDate for older dates', () => {
		const result = formatRelativeDate('2026-01-01T09:00:00Z');
		const expected = formatFullDate('2026-01-01T09:00:00Z');
		expect(result).toBe(expected);
	});
});

describe('formatFullDate', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-02-16T12:00:00Z'));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('returns full date string with time', () => {
		const result = formatFullDate('2026-02-16T14:30:00Z');
		// Should contain some form of date with time
		expect(result).toMatch(/\d{1,2}:\d{2}/);
		// Should contain the day number
		expect(result).toContain('16');
	});
});

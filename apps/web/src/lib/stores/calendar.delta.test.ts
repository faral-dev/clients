import { beforeEach, describe, expect, it, vi } from 'vitest';

// What the calendar store does with a realtime delta.
//
// The event list reloads on any of them, but a view holding one event open needs to know which
// event changed and how — an event deleted elsewhere leaves the list, and so does one that
// merely moved out of the visible range.

const h = vi.hoisted(() => ({
	getCalendars: vi.fn(),
	queryCalendarEvents: vi.fn(),
	createCalendarEvent: vi.fn(),
	updateCalendarEvent: vi.fn(),
	deleteCalendarEvent: vi.fn(),
	parseCalendarICS: vi.fn(),
	cancelCalendarEvent: vi.fn(),
	excludeCalendarOccurrence: vi.fn(),
	overrideCalendarOccurrence: vi.fn(),
	removeCalendarOccurrenceOverride: vi.fn(),
	listMySharedResources: vi.fn(),
	encryptEventFields: vi.fn(),
	encryptOverrideFields: vi.fn(),
	decryptEventList: vi.fn(),
	encryptSharedEventFields: vi.fn(),
	encryptSharedOverrideFields: vi.fn(),
	decryptSharedEventList: vi.fn()
}));

vi.mock('$app/env', () => ({ browser: false }));
vi.mock('$lib/api/calendar.js', () => h);
vi.mock('$lib/api/shared-resources.js', () => ({ listMySharedResources: h.listMySharedResources }));
vi.mock('$lib/vault/calendar-crypto.js', () => ({
	encryptEventFields: h.encryptEventFields,
	encryptOverrideFields: h.encryptOverrideFields,
	decryptEventList: h.decryptEventList
}));
vi.mock('$lib/vault/shared-calendar-crypto.js', () => ({
	encryptSharedEventFields: h.encryptSharedEventFields,
	encryptSharedOverrideFields: h.encryptSharedOverrideFields,
	decryptSharedEventList: h.decryptSharedEventList
}));

import { calendar } from './calendar.svelte.js';
import type { CalendarDeltaMessage } from '$lib/api/types.js';

function delta(overrides: Partial<CalendarDeltaMessage> = {}): CalendarDeltaMessage {
	return {
		type: 'calendar.delta',
		eventId: 'evt-1',
		eventType: 'calendar.updated',
		occurredAt: '2026-10-03T10:00:00Z',
		eventIdRef: 'ev-abc',
		...overrides
	};
}

describe('calendar store — realtime deltas', () => {
	beforeEach(() => {
		h.queryCalendarEvents.mockReset();
		h.queryCalendarEvents.mockResolvedValue({ events: [], total: 0, position: 0 });
		h.decryptEventList.mockImplementation(async (list: unknown) => list);
		h.getCalendars.mockResolvedValue([]);
	});

	it('records which event changed and how', () => {
		calendar.handleWsDelta(delta({ eventType: 'calendar.updated', eventIdRef: 'ev-abc' }));

		expect(calendar.lastRemoteChange).toMatchObject({
			eventType: 'calendar.updated',
			eventId: 'ev-abc'
		});
	});

	it('records a deletion, which an open editor needs to distinguish from a scroll', () => {
		calendar.handleWsDelta(delta({ eventType: 'calendar.deleted', eventIdRef: 'ev-gone' }));

		expect(calendar.lastRemoteChange).toMatchObject({
			eventType: 'calendar.deleted',
			eventId: 'ev-gone'
		});
	});

	it('keeps the previous change when a delta names no event', () => {
		calendar.handleWsDelta(delta({ eventType: 'calendar.updated', eventIdRef: 'ev-known' }));
		const before = calendar.lastRemoteChange;

		// The scheduler's events carry no event id; they still reload the list.
		calendar.handleWsDelta(delta({ eventIdRef: undefined }));
		calendar.handleWsDelta(delta({ eventIdRef: '   ' }));

		expect(calendar.lastRemoteChange).toBe(before);
	});

	it('survives a delta with no message at all', () => {
		expect(() => calendar.handleWsDelta()).not.toThrow();
	});

	it('drops a deleted event from the list without waiting for the reload', async () => {
		h.getCalendars.mockResolvedValue([{ id: 'cal-own', name: 'Personal', color: null }]);
		h.listMySharedResources.mockResolvedValue([]);
		await calendar.loadCalendars();
		h.queryCalendarEvents.mockResolvedValue({
			events: [
				{ id: 'ev-doomed', title: 'Standup', start: '2026-10-03T09:00:00' },
				{ id: 'ev-other', title: 'Lunch', start: '2026-10-03T12:00:00' }
			],
			total: 2,
			position: 0
		});
		await calendar.loadEventsInRange('2026-10-01T00:00:00', '2026-10-31T23:59:59');
		expect(calendar.events.map((e) => e.id)).toContain('ev-doomed');

		// The reload this delta triggers races the delete it is reacting to, so a read can
		// still hand the event back. The event has to leave the list on the delta itself.
		calendar.handleWsDelta(delta({ eventType: 'calendar.deleted', eventIdRef: 'ev-doomed' }));

		expect(calendar.events.map((e) => e.id)).toEqual(['ev-other']);
	});

	it('drops a cancelled event the same way', async () => {
		h.getCalendars.mockResolvedValue([{ id: 'cal-own', name: 'Personal', color: null }]);
		h.listMySharedResources.mockResolvedValue([]);
		await calendar.loadCalendars();
		h.queryCalendarEvents.mockResolvedValue({
			events: [{ id: 'ev-cancelled', title: 'Review', start: '2026-10-03T09:00:00' }],
			total: 1,
			position: 0
		});
		await calendar.loadEventsInRange('2026-10-01T00:00:00', '2026-10-31T23:59:59');

		calendar.handleWsDelta(delta({ eventType: 'calendar.cancelled', eventIdRef: 'ev-cancelled' }));

		expect(calendar.events).toHaveLength(0);
	});

	it('leaves the list alone for a change that is not a deletion', async () => {
		h.getCalendars.mockResolvedValue([{ id: 'cal-own', name: 'Personal', color: null }]);
		h.listMySharedResources.mockResolvedValue([]);
		await calendar.loadCalendars();
		h.queryCalendarEvents.mockResolvedValue({
			events: [{ id: 'ev-edited', title: 'Standup', start: '2026-10-03T09:00:00' }],
			total: 1,
			position: 0
		});
		await calendar.loadEventsInRange('2026-10-01T00:00:00', '2026-10-31T23:59:59');

		calendar.handleWsDelta(delta({ eventType: 'calendar.updated', eventIdRef: 'ev-edited' }));

		// An edit is picked up by the reload; removing it here would blank the event mid-edit.
		expect(calendar.events.map((e) => e.id)).toEqual(['ev-edited']);
	});

	it('reloads the list on every delta', async () => {
		h.getCalendars.mockResolvedValue([{ id: 'cal-own', name: 'Personal', color: null }]);
		h.listMySharedResources.mockResolvedValue([]);
		await calendar.loadCalendars();
		h.queryCalendarEvents.mockClear();

		calendar.handleWsDelta(delta());

		await vi.waitFor(() => expect(h.queryCalendarEvents).toHaveBeenCalled());
	});
});

import * as calendarApi from '$lib/api/calendar.js';
import {
	encryptEventFields,
	encryptOverrideFields,
	decryptEventList
} from '$lib/vault/calendar-crypto.js';
import {
	encryptSharedEventFields,
	encryptSharedOverrideFields,
	decryptSharedEventList
} from '$lib/vault/shared-calendar-crypto.js';
import { listMySharedResources } from '$lib/api/shared-resources.js';
import { browser } from '$app/env';
import type {
	Calendar,
	CalendarDeltaMessage,
	CalendarEvent,
	Participant,
	RecurrenceRule
} from '$lib/api/types.js';
import { RRule, Frequency as RRuleFreq } from 'rrule';

const STORAGE_KEY_DATE = 'faral:calendar:date';
const STORAGE_KEY_VIEW = 'faral:calendar:view';
const STORAGE_KEY_CALENDAR = 'faral:calendar:calendarId';

function saveToStorage(key: string, value: string | null) {
	if (!browser) return;
	try {
		if (value == null) localStorage.removeItem(key);
		else localStorage.setItem(key, value);
	} catch {
		/* quota exceeded */
	}
}

function readFromStorage(key: string): string | null {
	if (!browser) return null;
	try {
		return localStorage.getItem(key);
	} catch {
		return null;
	}
}

// Stalwart returns recurrenceRule (singular) instead of recurrenceRules (plural).
// Normalize to plural for consistent frontend handling.
function normalizeRecurrenceRules(eventList: CalendarEvent[]): CalendarEvent[] {
	for (const e of eventList) {
		if (e.recurrenceRule && !e.recurrenceRules?.length) {
			e.recurrenceRules = [e.recurrenceRule];
		}
	}
	return eventList;
}

const FREQ_MAP: Record<string, number> = {
	yearly: RRuleFreq.YEARLY,
	monthly: RRuleFreq.MONTHLY,
	weekly: RRuleFreq.WEEKLY,
	daily: RRuleFreq.DAILY,
	hourly: RRuleFreq.HOURLY,
	minutely: RRuleFreq.MINUTELY,
	secondly: RRuleFreq.SECONDLY
};

const DAY_MAP: Record<string, number> = {
	su: RRule.SU.weekday,
	mo: RRule.MO.weekday,
	tu: RRule.TU.weekday,
	we: RRule.WE.weekday,
	th: RRule.TH.weekday,
	fr: RRule.FR.weekday,
	sa: RRule.SA.weekday
};

function jsCalendarRuleToRRule(rule: RecurrenceRule, dtstart: Date): RRule | null {
	const freq = FREQ_MAP[rule.frequency?.toLowerCase()];
	if (freq === undefined) return null;

	const opts: Partial<ConstructorParameters<typeof RRule>[0]> = {
		freq,
		dtstart
	};

	if (rule.interval && rule.interval > 1) opts.interval = rule.interval;
	if (rule.count) opts.count = rule.count;
	if (rule.until) {
		const u = new Date(rule.until);
		if (!isNaN(u.getTime())) opts.until = toFloating(u);
	}
	if (rule.byDay?.length) {
		opts.byweekday = rule.byDay.map((d) => {
			const wd = DAY_MAP[d.day.toLowerCase()];
			return wd !== undefined ? wd : RRule.MO.weekday;
		});
	}

	try {
		return new RRule(opts as ConstructorParameters<typeof RRule>[0]);
	} catch {
		return null;
	}
}

// Parse a JSCalendar local datetime (e.g. "2026-03-16T09:00:00"). The event's time zone is
// ignored on purpose: recurrence is expanded in floating time (see toFloating below).
function parseEventStart(start?: string): Date {
	if (!start) return new Date();
	// JSCalendar start is local datetime — parse as-is
	const d = new Date(start);
	if (!isNaN(d.getTime())) return d;
	return new Date();
}

// rrule computes in UTC, so it is fed "floating" times: the local wall-clock time written as if
// it were UTC. A weekly 09:00 meeting then stays at 09:00 when daylight saving time starts or
// ends, and each occurrence keeps the key ("2026-04-06T09:00:00") the server stores its
// exclusions and edits under. Computing with real instants instead moves it to 10:00 after the
// change, and an exclusion stops matching.
function toFloating(d: Date): Date {
	return new Date(
		Date.UTC(
			d.getFullYear(),
			d.getMonth(),
			d.getDate(),
			d.getHours(),
			d.getMinutes(),
			d.getSeconds()
		)
	);
}

// Format a floating Date back to a JSCalendar local datetime string.
function formatFloating(d: Date): string {
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

// Expand recurring events into individual occurrences within the given date range.
// Non-recurring events pass through unchanged. Each occurrence gets the master event's
// id (for editing) but a unique start time.
function expandRecurringEvents(
	eventList: CalendarEvent[],
	rangeFrom: string,
	rangeTo: string
): CalendarEvent[] {
	const from = toFloating(new Date(rangeFrom));
	const to = toFloating(new Date(rangeTo));
	const result: CalendarEvent[] = [];

	for (const event of eventList) {
		const rule = event.recurrenceRules?.[0];
		if (!rule) {
			result.push(event);
			continue;
		}

		const dtstart = toFloating(parseEventStart(event.start));
		const rrule = jsCalendarRuleToRRule(rule, dtstart);
		if (!rrule) {
			result.push(event);
			continue;
		}

		const overrides = event.recurrenceOverrides ?? {};
		const occurrences = rrule.between(from, to, true);
		for (const occ of occurrences) {
			const occDateStr = formatFloating(occ);

			// Check if this occurrence is excluded
			const override = overrides[occDateStr];
			if (override?.excluded) continue;

			// Apply property overrides (e.g. changed title, start time)
			const occurrence: CalendarEvent = {
				...event,
				start: occDateStr,
				_masterEventId: event.id,
				_occurrenceDate: occDateStr
			};

			if (override) {
				if (typeof override.title === 'string') occurrence.title = override.title;
				if (typeof override.start === 'string') occurrence.start = override.start;
				if (typeof override.duration === 'string') occurrence.duration = override.duration;
				if (typeof override.location === 'string') occurrence.location = override.location;
				if (typeof override.description === 'string') occurrence.description = override.description;
			}

			result.push(occurrence);
		}

		// If no occurrences in range but master start is in range, show the master
		if (occurrences.length === 0 && dtstart >= from && dtstart <= to) {
			result.push({ ...event, _occurrenceDate: event.start });
		}
	}

	return result;
}

/**
 * A calendar the user can open: one of their own, or one on a shared-resource account.
 *
 * `resourceId` is what makes the difference. It routes every call for this calendar to the
 * resource's Stalwart account (`?account=`), and it selects the crypto: a shared calendar's
 * events are encrypted to the RESOURCE key, not the user's own, so they need
 * `shared-calendar-crypto` rather than `calendar-crypto`.
 */
export interface CalendarEntry extends Calendar {
	resourceId?: string;
	resourceName?: string;
	/** A `view` grant without `edit` — the calendar is readable but not writable. */
	readOnly?: boolean;
}

let calendars = $state<CalendarEntry[]>([]);
let events = $state<CalendarEvent[]>([]);
let todayEvents = $state<CalendarEvent[]>([]);
let selectedCalendarId = $state<string | null>(null);
function validDateOrToday(stored: string | null): string {
	if (!stored || !/^\d{4}-\d{2}-\d{2}$/.test(stored)) return new Date().toISOString().slice(0, 10);
	const [y, m, d] = stored.split('-').map(Number);
	const date = new Date(Date.UTC(y, m - 1, d));
	if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
		return new Date().toISOString().slice(0, 10);
	}
	return stored;
}
let selectedDate = $state<string>(validDateOrToday(readFromStorage(STORAGE_KEY_DATE)));
let loadingCalendars = $state(false);
let loadingEvents = $state(false);
let loadingTodayEvents = $state(false);
let lastRangeFrom = $state<string | null>(null);
let lastRangeTo = $state<string | null>(null);
let newEventRequested = $state(0);
/**
 * The last change someone else made, as the gateway reported it.
 *
 * The event list reloads on any delta, but a view holding one event open — the editor — needs
 * to know WHICH event changed and how: an event deleted elsewhere disappears from the list,
 * and so does one that merely moved out of the visible range.
 */
let lastRemoteChange = $state<{ eventType: string; eventId: string; at: number } | null>(null);

function parseDateParts(dateISO: string): [number, number, number] {
	const [y, m, d] = dateISO.split('-').map(Number);
	return [y, m - 1, d];
}

function startOfMonthISO(dateISO: string): string {
	const [y, m] = parseDateParts(dateISO);
	return new Date(Date.UTC(y, m, 1)).toISOString();
}

function endOfMonthISO(dateISO: string): string {
	const [y, m] = parseDateParts(dateISO);
	return new Date(Date.UTC(y, m + 1, 1)).toISOString();
}

function startOfWeekISO(dateISO: string): string {
	const [y, m, d] = parseDateParts(dateISO);
	const day = new Date(Date.UTC(y, m, d)).getUTCDay();
	return new Date(Date.UTC(y, m, d - day)).toISOString();
}

function endOfWeekISO(dateISO: string): string {
	const [y, m, d] = parseDateParts(dateISO);
	const day = new Date(Date.UTC(y, m, d)).getUTCDay();
	return new Date(Date.UTC(y, m, d - day + 7)).toISOString();
}

function startOfDayISO(dateISO: string): string {
	const [y, m, d] = parseDateParts(dateISO);
	return new Date(Date.UTC(y, m, d)).toISOString();
}

function endOfDayISO(dateISO: string): string {
	const [y, m, d] = parseDateParts(dateISO);
	return new Date(Date.UTC(y, m, d + 1)).toISOString();
}

/**
 * The shared-resource id a calendar belongs to, or undefined for the user's own.
 *
 * Every call about a calendar goes through this: it decides which Stalwart account the
 * request acts on, and which key opens the events that come back. Getting it from the
 * calendar rather than from a "current account" is what lets the user's own calendars and a
 * shared one coexist in the same list.
 */
function accountFor(calendarId: string | null): string | undefined {
	if (!calendarId) return undefined;
	return calendars.find((c) => c.id === calendarId)?.resourceId;
}

const EVENT_PAGE_SIZE = 500;
const MAX_EVENT_PAGES = 50;

/**
 * Every event in a calendar up to `to`, page by page.
 *
 * The query has no start bound, so that a series which began years ago still shows where it
 * recurs into the window, and it is sorted oldest first. A single page therefore filled up
 * with old events once a calendar held more than one page's worth, and this week's events
 * silently went missing. The server says where the next page starts and whether there is one;
 * a server that says neither is served in a single page.
 */
async function queryAllEvents(
	calendarId: string,
	from: string | undefined,
	to: string
): Promise<CalendarEvent[]> {
	const account = accountFor(calendarId);
	const all: CalendarEvent[] = [];
	let position = 0;
	for (let page = 0; page < MAX_EVENT_PAGES; page++) {
		const result = await calendarApi.queryCalendarEvents(
			calendarId,
			from,
			to,
			position,
			EVENT_PAGE_SIZE,
			account
		);
		all.push(...(result.events ?? []));
		if (result.hasMore !== true) return all;
		const next = result.nextPosition ?? position;
		if (next <= position) {
			console.warn('[calendar] event paging did not advance; stopping at', position);
			return all;
		}
		position = next;
	}
	console.warn(`[calendar] stopped after ${MAX_EVENT_PAGES} pages of events`);
	return all;
}

/** Decrypt a list with whichever scheme the calendar uses. */
async function decryptFor(
	calendarId: string | null,
	list: CalendarEvent[]
): Promise<CalendarEvent[]> {
	return accountFor(calendarId) ? decryptSharedEventList(list) : decryptEventList(list);
}

export const calendar = {
	get calendars() {
		return calendars;
	},
	get events() {
		return events;
	},
	/** The last change made elsewhere: `null` until one arrives. See lastRemoteChange. */
	get lastRemoteChange() {
		return lastRemoteChange;
	},
	get todayEvents() {
		return todayEvents;
	},
	get selectedCalendarId() {
		return selectedCalendarId;
	},
	get selectedDate() {
		return selectedDate;
	},
	get loadingCalendars() {
		return loadingCalendars;
	},
	get loadingEvents() {
		return loadingEvents;
	},
	get loadingTodayEvents() {
		return loadingTodayEvents;
	},
	get newEventRequested() {
		return newEventRequested;
	},

	requestNewEvent() {
		newEventRequested++;
	},

	saveViewMode(mode: string) {
		saveToStorage(STORAGE_KEY_VIEW, mode);
	},

	getSavedViewMode(): string | null {
		return readFromStorage(STORAGE_KEY_VIEW);
	},

	setSelectedDate(value: string) {
		selectedDate = value;
		saveToStorage(STORAGE_KEY_DATE, value);
	},

	async loadCalendars() {
		loadingCalendars = true;
		try {
			// The user's own calendars, plus every shared calendar they hold a grant on. A
			// shared one that the mail server has not finished provisioning is skipped rather
			// than listed as broken: it would answer 409 to everything.
			const own: CalendarEntry[] = await calendarApi.getCalendars();

			const shared: CalendarEntry[] = [];
			try {
				const resources = await listMySharedResources();
				for (const resource of resources) {
					if (resource.type !== 'calendar' || resource.provisioning_status !== 'ready') continue;
					try {
						const list = await calendarApi.getCalendars(resource.id);
						for (const cal of list) {
							shared.push({
								...cal,
								resourceId: resource.id,
								resourceName: resource.name,
								readOnly: !resource.permissions?.includes('edit')
							});
						}
					} catch {
						// One unreachable shared calendar must not cost the user their own.
					}
				}
			} catch {
				// Same again: a failed listing leaves the personal calendars working.
			}

			calendars = [...own, ...shared];
			if (!selectedCalendarId && calendars.length > 0) {
				const savedId = readFromStorage(STORAGE_KEY_CALENDAR);
				const saved = savedId ? calendars.find((c) => c.id === savedId) : null;
				selectedCalendarId = saved ? saved.id : calendars[0].id;
			}
			if (selectedCalendarId && !calendars.some((c) => c.id === selectedCalendarId)) {
				selectedCalendarId = calendars[0]?.id ?? null;
			}
		} finally {
			loadingCalendars = false;
		}
	},

	async selectCalendar(id: string) {
		selectedCalendarId = id;
		saveToStorage(STORAGE_KEY_CALENDAR, id);
		await this.loadEventsForMonth();
	},

	async loadEventsForMonth(dateISO?: string) {
		const targetDate = dateISO ?? selectedDate;
		const from = startOfMonthISO(targetDate);
		const to = endOfMonthISO(targetDate);
		await this.loadEventsInRange(from, to);
	},

	async loadEventsForWeek(dateISO?: string) {
		const targetDate = dateISO ?? selectedDate;
		const from = startOfWeekISO(targetDate);
		const to = endOfWeekISO(targetDate);
		await this.loadEventsInRange(from, to);
	},

	async loadEventsForDay(dateISO?: string) {
		const targetDate = dateISO ?? selectedDate;
		const from = startOfDayISO(targetDate);
		const to = endOfDayISO(targetDate);
		await this.loadEventsInRange(from, to);
	},

	async loadEventsInRange(from: string, to: string) {
		if (!selectedCalendarId) {
			events = [];
			lastRangeFrom = null;
			lastRangeTo = null;
			return;
		}
		loadingEvents = true;
		try {
			// Fetch events without a from filter so recurring events that started
			// before the range but recur into it are included. The client-side
			// expansion handles filtering to the visible range.
			const fetched = await queryAllEvents(selectedCalendarId, undefined, to);
			const normalized = normalizeRecurrenceRules(await decryptFor(selectedCalendarId, fetched));
			events = expandRecurringEvents(normalized, from, to);
			lastRangeFrom = from;
			lastRangeTo = to;
		} finally {
			loadingEvents = false;
		}
	},

	async reloadEvents() {
		if (lastRangeFrom && lastRangeTo) {
			await this.loadEventsInRange(lastRangeFrom, lastRangeTo);
			return;
		}
		await this.loadEventsForMonth();
	},

	async loadTodayEvents() {
		const calendarID = await ensureSelectedCalendar();
		loadingTodayEvents = true;
		try {
			const today = new Date().toISOString().slice(0, 10);
			const from = startOfDayISO(today);
			const to = endOfDayISO(today);
			todayEvents = await decryptFor(calendarID, await queryAllEvents(calendarID, from, to));
		} finally {
			loadingTodayEvents = false;
		}
	},

	async createEvent(input: {
		title: string;
		start: string;
		end?: string;
		duration?: string;
		timeZone?: string;
		location?: string;
		description?: string;
		recurrenceRules?: RecurrenceRule[];
		participants?: Record<string, Participant>;
		organizerCalendarAddress?: string;
	}) {
		const calendarID = await ensureSelectedCalendar();
		const account = accountFor(calendarID);
		// A shared calendar's events are encrypted to the RESOURCE key, so that everyone who
		// holds it can read them and the server cannot.
		const encrypted = account
			? await encryptSharedEventFields({ calendarId: calendarID, ...input }, account)
			: await encryptEventFields({ calendarId: calendarID, ...input });
		await calendarApi.createCalendarEvent(encrypted, account);
		await this.loadEventsForMonth();
		await this.loadTodayEvents();
	},

	async updateEvent(
		id: string,
		input: {
			title?: string;
			start?: string;
			end?: string;
			duration?: string;
			timeZone?: string;
			location?: string;
			description?: string;
			recurrenceRules?: RecurrenceRule[];
			participants?: Record<string, Participant>;
			organizerCalendarAddress?: string;
		}
	) {
		const account = accountFor(selectedCalendarId);
		const encrypted = account
			? await encryptSharedEventFields(input, account)
			: await encryptEventFields(input);
		await calendarApi.updateCalendarEvent(id, encrypted, account);
		await this.loadEventsForMonth();
		await this.loadTodayEvents();
	},

	async deleteEvent(id: string) {
		await calendarApi.deleteCalendarEvent(id, accountFor(selectedCalendarId));
		events = events.filter((e) => e.id !== id);
		await this.loadTodayEvents();
	},

	/**
	 * Answer an invitation. In the user's own calendar this goes through the respond endpoint,
	 * which also sends faral's reply to an organizer outside faral and removes a declined event.
	 * A shared calendar has no such endpoint yet: there the answer is only saved, and a decline
	 * removes the event, as before.
	 */
	async respondToInvitation(
		event: CalendarEvent,
		participantKey: string,
		status: 'accepted' | 'tentative' | 'declined'
	): Promise<{ replySent: boolean }> {
		const account = accountFor(selectedCalendarId);
		if (account) {
			const participants = { ...event.participants };
			participants[participantKey] = {
				...participants[participantKey],
				participationStatus: status
			};
			await this.updateEvent(event.id, {
				participants,
				organizerCalendarAddress: event.organizerCalendarAddress
			});
			if (status === 'declined') await this.deleteEvent(event.id);
			return { replySent: false };
		}
		const result = await calendarApi.respondToCalendarEvent(event.id, status);
		if (status === 'declined' && result.removed !== false) {
			events = events.filter((e) => e.id !== event.id);
		} else if (lastRangeFrom && lastRangeTo) {
			await this.loadEventsInRange(lastRangeFrom, lastRangeTo);
		}
		await this.loadTodayEvents();
		return { replySent: result.replySent };
	},

	async excludeOccurrence(eventId: string, occurrenceDate: string) {
		await calendarApi.excludeCalendarOccurrence(
			eventId,
			occurrenceDate,
			accountFor(selectedCalendarId)
		);
		events = events.filter((e) => !(e.id === eventId && e._occurrenceDate === occurrenceDate));
		await this.loadTodayEvents();
	},

	async overrideOccurrence(
		eventId: string,
		occurrenceDate: string,
		override: Record<string, unknown>
	) {
		// The description and the location of the change are encrypted as those of the event
		// are. Without this they went to the server as they were typed.
		const account = accountFor(selectedCalendarId);
		// The attendees come from the event. `null` says that the event is not loaded; a
		// change with text then stops, because it would be readable by the user only.
		const master = events.find((e) => e.id === eventId);
		const sealed = account
			? await encryptSharedOverrideFields(override, account)
			: await encryptOverrideFields(override, master ? master.participants : null);
		await calendarApi.overrideCalendarOccurrence(eventId, occurrenceDate, sealed, account);
		if (lastRangeFrom && lastRangeTo) {
			await this.loadEventsInRange(lastRangeFrom, lastRangeTo);
		}
	},

	async removeOccurrenceOverride(eventId: string, occurrenceDate: string) {
		await calendarApi.removeCalendarOccurrenceOverride(
			eventId,
			occurrenceDate,
			accountFor(selectedCalendarId)
		);
		if (lastRangeFrom && lastRangeTo) {
			await this.loadEventsInRange(lastRangeFrom, lastRangeTo);
		}
	},

	async cancelEvent(id: string) {
		await calendarApi.cancelCalendarEvent(id, accountFor(selectedCalendarId));
		// Give the scheduler time to process the cancellation, then delete
		await new Promise((resolve) => setTimeout(resolve, 1000));
		await calendarApi.deleteCalendarEvent(id, accountFor(selectedCalendarId)).catch(() => {});
		events = events.filter((e) => e.id !== id);
		await this.loadTodayEvents();
	},

	async importICS(file: File): Promise<number> {
		const calendarID = await ensureSelectedCalendar();
		const account = accountFor(calendarID);

		// The file is read in this browser and never uploaded: it holds descriptions, locations
		// and attendees. Each event is encrypted below before it is sent.
		const { parseCalendarFile } = await import('$lib/calendar/invite.js');
		const parsed = parseCalendarFile(await file.text());
		let created = 0;
		for (const event of parsed) {
			const input = {
				calendarId: calendarID,
				title: (event.title || file.name.replace(/\.ics$/i, '') || 'Imported event').trim(),
				start: event.start,
				duration: event.duration || defaultDuration(),
				timeZone: event.timeZone,
				location: event.location,
				description: event.description
			};
			const req = account
				? await encryptSharedEventFields(input, account)
				: await encryptEventFields(input);
			await calendarApi.createCalendarEvent(req, account);
			created += 1;
		}
		await this.loadEventsForMonth();
		await this.loadTodayEvents();
		return created;
	},

	/** Handle an incoming calendar.delta WebSocket message. Called by the shared realtime store. */
	handleWsDelta(msg?: CalendarDeltaMessage) {
		const eventId = msg?.eventIdRef?.trim();
		const eventType = msg?.eventType?.trim();
		if (eventType && eventId) {
			lastRemoteChange = { eventType, eventId, at: Date.now() };
			// Drop a deleted event from the list here rather than waiting for the reload to
			// say so. The reload races the delete it is reacting to: the delta is published
			// the moment the mail server accepts the destroy, and a read that arrives in the
			// same breath can still hand the event back — leaving it on screen until the user
			// refreshes by hand, which is exactly what a deletion must not do.
			if (eventType === 'calendar.deleted' || eventType === 'calendar.cancelled') {
				events = events.filter((e) => e.id !== eventId);
				todayEvents = todayEvents.filter((e) => e.id !== eventId);
			}
		}
		// A delta can arrive before there is a calendar to apply it to — a brand new account,
		// or a reload racing the first load. Nothing to tell the user: the next load picks the
		// change up anyway.
		void calendar.reloadEvents().catch(() => {});
		void calendar.loadTodayEvents().catch(() => {});
	}
};

function defaultDuration(): string {
	return 'PT1H';
}

async function ensureSelectedCalendar(): Promise<string> {
	if (selectedCalendarId) return selectedCalendarId;
	await calendar.loadCalendars();
	if (!selectedCalendarId) {
		throw new Error('No calendar available for this account yet');
	}
	return selectedCalendarId;
}

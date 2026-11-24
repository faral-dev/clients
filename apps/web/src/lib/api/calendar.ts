import { APIError, api } from './client.js';
import type {
	Calendar,
	CalendarEvent,
	CalendarEventListResponse,
	CreateCalendarEventRequest,
	RecurrenceRule,
	UpdateCalendarEventRequest
} from './types.js';

/**
 * Which account a calendar call acts on.
 *
 * Unlike mail, this is a per-call argument rather than a module-level "current account": a
 * calendar view shows your own calendars and every shared one side by side, so there is no
 * single account the whole screen is pointed at.
 *
 * `undefined` means the caller's own calendars and sends no parameter, so the default path is
 * exactly what it was before shared calendars existed.
 */
function withAccount(path: string, account?: string): string {
	if (!account) return path;
	return `${path}${path.includes('?') ? '&' : '?'}account=${encodeURIComponent(account)}`;
}

/** Calendars on an account — your own, or a shared calendar resource. */
export function getCalendars(account?: string): Promise<Calendar[]> {
	return api.get<Calendar[]>(withAccount('/calendars', account));
}

export function queryCalendarEvents(
	calendarId?: string,
	from?: string,
	to?: string,
	position = 0,
	limit = 500,
	account?: string
): Promise<CalendarEventListResponse> {
	const params = new URLSearchParams();
	if (calendarId) params.set('calendarId', calendarId);
	if (from) params.set('from', from);
	if (to) params.set('to', to);
	params.set('position', String(position));
	params.set('limit', String(limit));
	return api.get<CalendarEventListResponse>(withAccount(`/calendar-events?${params}`, account));
}

export function createCalendarEvent(
	req: CreateCalendarEventRequest,
	account?: string
): Promise<{ id: string }> {
	return api.post<{ id: string }>(withAccount('/calendar-events', account), req);
}

export function updateCalendarEvent(
	id: string,
	req: UpdateCalendarEventRequest,
	account?: string
): Promise<{ status: string }> {
	return api.patch<{ status: string }>(
		withAccount(`/calendar-events/${encodeURIComponent(id)}`, account),
		req
	);
}

export function deleteCalendarEvent(id: string, account?: string): Promise<{ status: string }> {
	return api.delete<{ status: string }>(
		withAccount(`/calendar-events/${encodeURIComponent(id)}`, account)
	);
}

export function excludeCalendarOccurrence(
	id: string,
	occurrenceDate: string,
	account?: string
): Promise<{ status: string }> {
	return api.post<{ status: string }>(
		withAccount(`/calendar-events/${encodeURIComponent(id)}/exclude-occurrence`, account),
		{ occurrenceDate }
	);
}

export function overrideCalendarOccurrence(
	id: string,
	occurrenceDate: string,
	override: Record<string, unknown>,
	account?: string
): Promise<{ status: string }> {
	return api.post<{ status: string }>(
		withAccount(`/calendar-events/${encodeURIComponent(id)}/override-occurrence`, account),
		{ occurrenceDate, override }
	);
}

export function removeCalendarOccurrenceOverride(
	id: string,
	occurrenceDate: string,
	account?: string
): Promise<{ status: string }> {
	return api.post<{ status: string }>(
		withAccount(`/calendar-events/${encodeURIComponent(id)}/remove-occurrence-override`, account),
		{ occurrenceDate }
	);
}

export function cancelCalendarEvent(id: string, account?: string): Promise<{ status: string }> {
	return api.post<{ status: string }>(
		withAccount(`/calendar-events/${encodeURIComponent(id)}/cancel`, account)
	);
}

/**
 * The copy of an event with this iCalendar UID in the caller's own calendar, or null. The mail
 * viewer uses it to tell whether an invitation is already in the calendar.
 */
export async function findCalendarEventByUID(uid: string): Promise<CalendarEvent | null> {
	try {
		return await api.get<CalendarEvent>(`/calendar-events/by-uid?uid=${encodeURIComponent(uid)}`);
	} catch (err) {
		if (err instanceof APIError && err.status === 404) return null;
		throw err;
	}
}

export type InvitationAnswer = 'accepted' | 'tentative' | 'declined';

/**
 * Answer an invitation in the caller's own calendar. The server saves the answer and, when the
 * organizer is outside faral, sends faral's reply mail to the organizer. A decline also removes
 * the event.
 *
 * `mailboxId` names the mailbox the invitation was sent to when that is not the caller's primary
 * one (a personal mailbox, or a shared one): the reply then comes from that
 * address, if the caller may send as it.
 */
export function respondToCalendarEvent(
	id: string,
	status: InvitationAnswer,
	mailboxId?: string | null
): Promise<{ status: InvitationAnswer; replySent: boolean; removed?: boolean }> {
	return api.post(
		`/calendar-events/${encodeURIComponent(id)}/respond`,
		mailboxId ? { status, mailboxId } : { status }
	);
}

export function checkFreeBusy(
	email: string,
	from: string,
	to: string
): Promise<{ email: string; status: 'free' | 'busy' | 'unknown' }> {
	const params = new URLSearchParams({ email, from, to });
	return api.get<{ email: string; status: 'free' | 'busy' | 'unknown' }>(
		`/calendar/freebusy?${params}`
	);
}

/** What a client read from one calendar message (iTIP) in the caller's own mailbox. */
export interface CalendarMailMessage {
	method: string;
	uid: string;
	sequence: number;
	cancelled: boolean;
	recurrenceId?: string;
	/** DTSTAMP as an ISO UTC time. */
	stamp?: string;
	attendees: { email: string; status?: string }[];
}

/** The new version a REQUEST carries, description and location encrypted to the caller's key. */
export interface CalendarMailVersion {
	title: string;
	start: string;
	duration: string;
	timeZone?: string;
	location?: string;
	description?: string;
	recurrenceRules?: RecurrenceRule[];
}

export interface CalendarMailResult {
	outcome: 'remove' | 'update' | 'guest-reply' | 'skip';
	reason?: string;
	title?: string;
	answerReset?: boolean;
	guestName?: string;
	guestEmail?: string;
	status?: string;
}

/**
 * Hand a calendar message to the server, which checks its sender (our mail server's DMARC result
 * on `emailId`), decides with the same rules for every client, writes the change only if the
 * calendar did not change meanwhile, and marks the message `$faral-itip`. Sends no mail.
 */
export function applyCalendarMail(req: {
	emailId: string;
	message: CalendarMailMessage;
	version?: CalendarMailVersion;
}): Promise<CalendarMailResult> {
	return api.post<CalendarMailResult>('/calendar-events/apply-itip', req);
}

import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	get: vi.fn().mockResolvedValue({}),
	post: vi.fn().mockResolvedValue({}),
	patch: vi.fn().mockResolvedValue({}),
	del: vi.fn().mockResolvedValue({}),
	authFetch: vi.fn()
}));

vi.mock('./client.js', async () => {
	const actual = await vi.importActual<typeof import('./client.js')>('./client.js');
	return {
		APIError: actual.APIError,
		api: { get: h.get, post: h.post, patch: h.patch, delete: h.del },
		authFetch: h.authFetch
	};
});

import * as calendarApi from './calendar.js';
import { APIError } from './client.js';

afterEach(() => {
	vi.clearAllMocks();
});

function lastPath(fn: typeof h.get): string {
	return fn.mock.calls.at(-1)![0] as string;
}

// A calendar call goes to the user's own account unless it names a shared calendar resource.
// The default path must carry no `account` parameter at all, and a named one must be escaped so
// that a resource id can never smuggle extra parameters into the query.
describe('calendar account scoping', () => {
	it('sends no account parameter for the user’s own calendars', async () => {
		await calendarApi.getCalendars();
		await calendarApi.queryCalendarEvents('cal-1');
		await calendarApi.createCalendarEvent({ calendarId: 'cal-1', title: 't', start: 's' });
		await calendarApi.updateCalendarEvent('e-1', { title: 'x' });
		await calendarApi.deleteCalendarEvent('e-1');

		const paths = [
			...h.get.mock.calls,
			...h.post.mock.calls,
			...h.patch.mock.calls,
			...h.del.mock.calls
		].map((c) => c[0] as string);
		expect(paths).toHaveLength(5);
		for (const p of paths) expect(p).not.toContain('account=');
	});

	it('lists a shared calendar’s calendars on the resource account', async () => {
		await calendarApi.getCalendars('res-1');
		expect(h.get).toHaveBeenLastCalledWith('/calendars?account=res-1');
	});

	it('escapes the account so it cannot add parameters', async () => {
		await calendarApi.getCalendars('res&calendarId=evil');
		expect(lastPath(h.get)).toBe('/calendars?account=res%26calendarId%3Devil');
	});

	it('appends the account to an existing query string with &', async () => {
		await calendarApi.queryCalendarEvents('cal-1', undefined, undefined, 0, 500, 'res-1');

		const path = lastPath(h.get);
		expect(path.match(/\?/g)).toHaveLength(1);
		expect(path.endsWith('&account=res-1')).toBe(true);
	});

	it('scopes every write to the shared calendar’s account', async () => {
		await calendarApi.createCalendarEvent({ calendarId: 'c', title: 't', start: 's' }, 'res-1');
		expect(lastPath(h.post)).toBe('/calendar-events?account=res-1');

		await calendarApi.updateCalendarEvent('e-1', { title: 'x' }, 'res-1');
		expect(lastPath(h.patch)).toBe('/calendar-events/e-1?account=res-1');

		await calendarApi.deleteCalendarEvent('e-1', 'res-1');
		expect(lastPath(h.del)).toBe('/calendar-events/e-1?account=res-1');

		await calendarApi.excludeCalendarOccurrence('e-1', '2026-03-02T09:00:00', 'res-1');
		expect(lastPath(h.post)).toBe('/calendar-events/e-1/exclude-occurrence?account=res-1');

		await calendarApi.overrideCalendarOccurrence(
			'e-1',
			'2026-03-02T09:00:00',
			{ title: 'n' },
			'res-1'
		);
		expect(lastPath(h.post)).toBe('/calendar-events/e-1/override-occurrence?account=res-1');

		await calendarApi.removeCalendarOccurrenceOverride('e-1', '2026-03-02T09:00:00', 'res-1');
		expect(lastPath(h.post)).toBe('/calendar-events/e-1/remove-occurrence-override?account=res-1');

		await calendarApi.cancelCalendarEvent('e-1', 'res-1');
		expect(lastPath(h.post)).toBe('/calendar-events/e-1/cancel?account=res-1');
	});
});

describe('calendar requests', () => {
	it('queries events with the calendar, window and page', async () => {
		await calendarApi.queryCalendarEvents(
			'cal-1',
			'2026-03-01T00:00:00.000Z',
			'2026-04-01T00:00:00.000Z',
			500,
			250
		);

		const url = new URL(lastPath(h.get), 'http://x');
		expect(url.pathname).toBe('/calendar-events');
		expect(Object.fromEntries(url.searchParams)).toEqual({
			calendarId: 'cal-1',
			from: '2026-03-01T00:00:00.000Z',
			to: '2026-04-01T00:00:00.000Z',
			position: '500',
			limit: '250'
		});
	});

	it('leaves out the filters it was not given', async () => {
		await calendarApi.queryCalendarEvents();

		const url = new URL(lastPath(h.get), 'http://x');
		expect(Object.fromEntries(url.searchParams)).toEqual({ position: '0', limit: '500' });
	});

	it('escapes event ids in the path', async () => {
		await calendarApi.deleteCalendarEvent('a/b?c');
		expect(lastPath(h.del)).toBe('/calendar-events/a%2Fb%3Fc');
	});

	it('sends the event body as given', async () => {
		const req = {
			calendarId: 'cal-1',
			title: 'Standup',
			start: '2026-03-02T09:00:00',
			duration: 'PT15M'
		};
		await calendarApi.createCalendarEvent(req);
		expect(h.post).toHaveBeenLastCalledWith('/calendar-events', req);

		await calendarApi.updateCalendarEvent('e-1', { title: 'Retro' });
		expect(h.patch).toHaveBeenLastCalledWith('/calendar-events/e-1', { title: 'Retro' });
	});

	it('names the occurrence an exclusion, override or reset applies to', async () => {
		await calendarApi.excludeCalendarOccurrence('e-1', '2026-03-02T09:00:00');
		expect(h.post).toHaveBeenLastCalledWith('/calendar-events/e-1/exclude-occurrence', {
			occurrenceDate: '2026-03-02T09:00:00'
		});

		await calendarApi.overrideCalendarOccurrence('e-1', '2026-03-02T09:00:00', { title: 'Moved' });
		expect(h.post).toHaveBeenLastCalledWith('/calendar-events/e-1/override-occurrence', {
			occurrenceDate: '2026-03-02T09:00:00',
			override: { title: 'Moved' }
		});

		await calendarApi.removeCalendarOccurrenceOverride('e-1', '2026-03-02T09:00:00');
		expect(h.post).toHaveBeenLastCalledWith('/calendar-events/e-1/remove-occurrence-override', {
			occurrenceDate: '2026-03-02T09:00:00'
		});
	});

	it('asks free/busy with escaped parameters', async () => {
		await calendarApi.checkFreeBusy(
			'bob+cal@faral.io',
			'2026-03-02T09:00:00Z',
			'2026-03-02T10:00:00Z'
		);

		const url = new URL(lastPath(h.get), 'http://x');
		expect(url.pathname).toBe('/calendar/freebusy');
		expect(url.searchParams.get('email')).toBe('bob+cal@faral.io');
		expect(url.searchParams.get('from')).toBe('2026-03-02T09:00:00Z');
		expect(url.searchParams.get('to')).toBe('2026-03-02T10:00:00Z');
	});
});

describe('invitations', () => {
	it('looks an invitation up by UID in the user’s own calendar, escaped', async () => {
		h.get.mockResolvedValueOnce({ id: 'e1' });
		await expect(calendarApi.findCalendarEventByUID('a b&account=x')).resolves.toEqual({
			id: 'e1'
		});
		expect(lastPath(h.get)).toBe('/calendar-events/by-uid?uid=a%20b%26account%3Dx');
	});

	it('treats a missing event as not in the calendar, and passes other failures on', async () => {
		h.get.mockRejectedValueOnce(new APIError(404, 'event not found'));
		await expect(calendarApi.findCalendarEventByUID('u')).resolves.toBeNull();
		h.get.mockRejectedValueOnce(new APIError(502, 'down'));
		await expect(calendarApi.findCalendarEventByUID('u')).rejects.toThrow('down');
	});

	it('answers with the status, and names the mailbox only when there is one', async () => {
		await calendarApi.respondToCalendarEvent('e/1', 'accepted');
		expect(h.post).toHaveBeenLastCalledWith('/calendar-events/e%2F1/respond', {
			status: 'accepted'
		});
		await calendarApi.respondToCalendarEvent('e1', 'declined', 'res-1');
		expect(h.post).toHaveBeenLastCalledWith('/calendar-events/e1/respond', {
			status: 'declined',
			mailboxId: 'res-1'
		});
	});

	it('hands a calendar message to the server as the client read it', async () => {
		const req = {
			emailId: 'mail-1',
			message: {
				method: 'REPLY',
				uid: 'u1',
				sequence: 0,
				cancelled: false,
				attendees: [{ email: 'guest@example.test', status: 'accepted' }]
			}
		};
		h.post.mockResolvedValueOnce({ outcome: 'guest-reply' });
		await expect(calendarApi.applyCalendarMail(req as never)).resolves.toEqual({
			outcome: 'guest-reply'
		});
		expect(h.post).toHaveBeenLastCalledWith('/calendar-events/apply-itip', req);
	});
});

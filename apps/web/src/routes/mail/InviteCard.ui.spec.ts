import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const h = vi.hoisted(() => ({
	find: vi.fn(),
	calendars: vi.fn(),
	create: vi.fn(),
	update: vi.fn(),
	del: vi.fn(),
	respond: vi.fn(),
	toast: vi.fn(),
	encrypt: vi.fn(async (req: unknown) => req)
}));

vi.mock('$lib/api/calendar.js', () => ({
	findCalendarEventByUID: h.find,
	getCalendars: h.calendars,
	createCalendarEvent: h.create,
	updateCalendarEvent: h.update,
	deleteCalendarEvent: h.del,
	respondToCalendarEvent: h.respond
}));
vi.mock('$lib/vault/calendar-crypto.js', () => ({ encryptEventFields: h.encrypt }));
vi.mock('$lib/stores/toast.svelte.js', () => ({ toast: { success: h.toast, error: vi.fn() } }));

import InviteCard from './InviteCard.svelte';
import { APIError } from '$lib/api/client.js';

const ICS = [
	'BEGIN:VCALENDAR',
	'METHOD:REQUEST',
	'BEGIN:VEVENT',
	'UID:uid-1',
	'SEQUENCE:2',
	'SUMMARY:Platform meeting',
	'DTSTART;TZID="Europe/Amsterdam":20261118T140000',
	'DTEND;TZID="Europe/Amsterdam":20261118T150000',
	'LOCATION:https://meet.example/abc',
	'ORGANIZER;CN=Tom:mailto:tom@organizer.example',
	'ATTENDEE:mailto:ana@example.org',
	'END:VEVENT',
	'END:VCALENDAR'
].join('\r\n');

const copy = (status: string, sequence = 2) => ({
	id: 'e1',
	calendarIds: { c1: true },
	sequence,
	participants: {
		organizer: { calendarAddress: 'mailto:tom@organizer.example', roles: { owner: true } },
		me: {
			calendarAddress: 'mailto:ana@example.org',
			roles: { attendee: true },
			participationStatus: status
		}
	}
});

let component: ReturnType<typeof mount> | undefined;

async function render(
	props: Partial<{ ics: string; myEmails: string[]; mailboxId: string | null }> = {}
) {
	component = mount(InviteCard, {
		target: document.body,
		props: {
			load: async () => props.ics ?? ICS,
			myEmails: props.myEmails ?? ['ana@example.org'],
			mailboxId: props.mailboxId ?? null
		}
	});
	await vi.waitFor(() => expect(h.find).toHaveBeenCalled());
	await new Promise((r) => setTimeout(r));
	flushSync();
}

function button(label: string): HTMLButtonElement {
	const found = [...document.querySelectorAll('button')].find(
		(b) => b.textContent?.trim() === label
	);
	if (!found) throw new Error(`no button ${label}`);
	return found as HTMLButtonElement;
}

beforeEach(() => {
	h.find.mockResolvedValue(null);
	h.calendars.mockResolvedValue([{ id: 'c1', name: 'Personal' }]);
	h.create.mockResolvedValue({ id: 'new-1' });
	h.respond.mockResolvedValue({ status: 'accepted', replySent: true });
});

afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.innerHTML = '';
	vi.clearAllMocks();
});

describe('InviteCard', () => {
	it('shows a new invitation with what, where and who', async () => {
		await render();
		const card = document.querySelector('section[aria-label="Invitation"]')!;
		expect(card).not.toBeNull();
		expect(card.textContent).toContain('Platform meeting');
		expect(card.textContent).toContain('Tom');
		expect(card.querySelector('a[href="https://meet.example/abc"]')).not.toBeNull();
		expect(card.textContent).toContain('Answering adds it to your calendar and tells Tom');
		expect(button('Accept').getAttribute('aria-pressed')).toBe('false');
	});

	it('adds the event with the invitation’s UID, then answers from the mailbox in view', async () => {
		await render({ mailboxId: 'res-jw' });
		button('Accept').click();
		await vi.waitFor(() => expect(h.respond).toHaveBeenCalled());
		expect(h.create).toHaveBeenCalledWith(
			expect.objectContaining({
				calendarId: 'c1',
				uid: 'uid-1',
				sequence: 2,
				title: 'Platform meeting'
			})
		);
		expect(h.respond).toHaveBeenCalledWith('new-1', 'accepted', 'res-jw');
		expect(h.encrypt).toHaveBeenCalledWith(
			expect.objectContaining({ location: 'https://meet.example/abc' }),
			{ selfOnly: true }
		);
		await vi.waitFor(() =>
			expect(h.toast).toHaveBeenCalledWith('You accepted. Tom has been told.')
		);
	});

	it('does not add an event that is already in the calendar, and shows the answer', async () => {
		h.find.mockResolvedValue(copy('tentative'));
		await render();
		expect(document.body.textContent).toContain('In your calendar');
		expect(button('Maybe').getAttribute('aria-pressed')).toBe('true');
		button('Accept').click();
		await vi.waitFor(() => expect(h.respond).toHaveBeenCalledWith('e1', 'accepted', null));
		expect(h.create).not.toHaveBeenCalled();
		expect(h.update).not.toHaveBeenCalled();
	});

	it('applies a newer version of the event before answering', async () => {
		h.find.mockResolvedValue(copy('accepted', 1));
		await render();
		expect(document.body.textContent).toContain('Updated invitation');
		button('Accept').click();
		await vi.waitFor(() => expect(h.respond).toHaveBeenCalled());
		expect(h.update).toHaveBeenCalledWith(
			'e1',
			expect.objectContaining({ sequence: 2, title: 'Platform meeting' })
		);
	});

	it('says an update was applied already, and asks again when the time moved', async () => {
		// The background processor applied version 2 and reset the answer: the time changed.
		h.find.mockResolvedValue(copy('needs-action', 2));
		await render();
		expect(document.body.textContent).toContain('In your calendar');
		expect(document.body.textContent).toContain('Updated');
		expect(document.body.textContent).not.toContain('Updated invitation');
		expect(document.body.textContent).toContain('Not answered yet');
		for (const label of ['Accept', 'Maybe', 'Decline'])
			expect(button(label).getAttribute('aria-pressed')).toBe('false');
	});

	it('shows no Updated label on the first version', async () => {
		h.find.mockResolvedValue(copy('accepted', 0));
		await render({ ics: ICS.replace('SEQUENCE:2', 'SEQUENCE:0') });
		expect(document.body.textContent).toContain('In your calendar');
		expect(document.body.textContent).not.toContain('Updated');
	});

	it('resets the answer when an update it applies moves the time', async () => {
		const moved = copy('accepted', 1);
		h.find.mockResolvedValue({
			...moved,
			start: '2026-11-18T09:00:00',
			duration: 'PT1H',
			timeZone: 'Europe/Amsterdam'
		});
		await render();
		button('Maybe').click();
		await vi.waitFor(() => expect(h.respond).toHaveBeenCalledWith('e1', 'tentative', null));
		const request = h.update.mock.calls[0][1];
		expect(request.participants.me.participationStatus).toBe('needs-action');
	});

	it('answers on the copy that appeared meanwhile instead of adding a second one', async () => {
		h.create.mockRejectedValue(new APIError(409, 'event already exists'));
		await render();
		h.find.mockResolvedValue(copy('needs-action'));
		button('Decline').click();
		await vi.waitFor(() => expect(h.respond).toHaveBeenCalledWith('e1', 'declined', null));
	});

	it('shows a failed reply and keeps the buttons usable', async () => {
		h.respond.mockRejectedValue(
			new Error('your answer is saved, but the reply to the organizer could not be sent')
		);
		await render();
		button('Accept').click();
		await vi.waitFor(() =>
			expect(document.querySelector('[role="alert"]')?.textContent).toContain('could not be sent')
		);
		expect(button('Accept').disabled).toBe(false);
	});

	it('offers to remove a cancelled event that is in the calendar', async () => {
		h.find.mockResolvedValue(copy('accepted'));
		await render({ ics: ICS.replace('METHOD:REQUEST', 'METHOD:CANCEL') });
		expect(document.body.textContent).toContain('Cancelled');
		button('Remove from calendar').click();
		await vi.waitFor(() => expect(h.del).toHaveBeenCalledWith('e1'));
	});

	it('shows nothing when the user is not invited or the part is not an invitation', async () => {
		component = mount(InviteCard, {
			target: document.body,
			props: { load: async () => ICS, myEmails: ['someone@else.example'] }
		});
		await new Promise((r) => setTimeout(r));
		flushSync();
		expect(document.querySelector('section')).toBeNull();
		expect(h.find).not.toHaveBeenCalled();
		await unmount(component);
		component = mount(InviteCard, {
			target: document.body,
			props: { load: async () => 'not a calendar', myEmails: ['ana@example.org'] }
		});
		await new Promise((r) => setTimeout(r));
		flushSync();
		expect(document.querySelector('section')).toBeNull();
		expect(h.find).not.toHaveBeenCalled();
	});
});

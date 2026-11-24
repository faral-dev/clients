import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '$lib/api/types.js';

const h = vi.hoisted(() => ({
	applyCalendarMail: vi.fn(),
	getEmailInAccount: vi.fn(),
	getIdentities: vi.fn(),
	queryAllEmailsForIndex: vi.fn(),
	authFetch: vi.fn(),
	decryptPGPMIME: vi.fn(),
	parseMIMEBody: vi.fn(),
	encrypt: vi.fn(),
	toastInfo: vi.fn()
}));

vi.mock('$lib/api/calendar.js', () => ({ applyCalendarMail: h.applyCalendarMail }));
vi.mock('$lib/api/mail.js', () => ({
	attachmentDownloadPath: (_account: string | null, blobId: string, name: string) =>
		`/dl/${blobId}/${name}`,
	getEmailInAccount: h.getEmailInAccount,
	getIdentities: h.getIdentities,
	queryAllEmailsForIndex: h.queryAllEmailsForIndex
}));
vi.mock('$lib/api/client.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/api/client.js')>()),
	authFetch: h.authFetch
}));
vi.mock('$lib/search/extract.js', () => ({
	decryptPGPMIME: h.decryptPGPMIME,
	OWN_MAILBOX: { account: null }
}));
vi.mock('$lib/vault/openpgp.js', () => ({ parseMIMEBody: h.parseMIMEBody }));
vi.mock('$lib/vault/calendar-crypto.js', () => ({ encryptEventFields: h.encrypt }));
vi.mock('$lib/stores/toast.svelte.js', () => ({ toast: { info: h.toastInfo } }));

import { APIError } from '$lib/api/client.js';
import {
	CATCH_UP_DAYS,
	ITIP_DONE_KEYWORD,
	calendarPartText,
	catchUpCalendarMail,
	inviteVersion,
	myAddresses,
	processDeliveredEmail,
	processEmail
} from './itip-inbox.js';
import { parseInvite } from './invite.js';

const ME = 'me@faral.io';
const HOST = 'host@organizer.example';
const GUEST = 'guest@guest.example';

const ics = (lines: string[]) => ['BEGIN:VCALENDAR', ...lines, 'END:VCALENDAR'].join('\r\n');
const event = (lines: string[]) => [
	'BEGIN:VEVENT',
	'UID:u1',
	'DTSTART:20261118T130000Z',
	'SUMMARY:Planning',
	...lines,
	'END:VEVENT'
];

const CANCEL = ics([
	'METHOD:CANCEL',
	...event(['SEQUENCE:1', `ORGANIZER:mailto:${HOST}`, `ATTENDEE:mailto:${ME}`])
]);
const UPDATE = ics([
	'METHOD:REQUEST',
	...event([
		'SEQUENCE:2',
		'DURATION:PT1H',
		'LOCATION:Room 2',
		'RRULE:FREQ=WEEKLY',
		`ORGANIZER:mailto:${HOST}`,
		`ATTENDEE:mailto:${ME}`
	])
]);
const REPLY = ics([
	'METHOD:REPLY',
	...event([
		'DTSTAMP:20261120T080000Z',
		`ORGANIZER:mailto:${ME}`,
		`ATTENDEE;PARTSTAT=ACCEPTED;CN=Guest:mailto:${GUEST}`
	])
]);
const PUBLISH = ics(['METHOD:PUBLISH', ...event([])]);

function mail(over: Partial<Email> = {}): Email {
	return {
		id: 'e1',
		threadId: 't1',
		mailboxIds: { inbox: true },
		keywords: {},
		from: [{ name: 'Host', email: HOST }],
		to: [{ name: '', email: ME }],
		subject: 'Invitation',
		receivedAt: '2026-11-16T10:00:00Z',
		preview: '',
		hasAttachment: true,
		size: 100,
		attachments: [
			{ partId: '2', blobId: 'enc', type: 'application/octet-stream', name: 'encrypted.asc' }
		],
		...over
	} as Email;
}

/** The decrypted message holds this calendar text. */
function decryptsTo(text: string | null) {
	h.decryptPGPMIME.mockResolvedValue(text === null ? 'plain mime' : 'mime with invite');
	h.parseMIMEBody.mockReturnValue({
		text: '',
		html: '',
		attachments:
			text === null
				? []
				: [
						{
							name: 'invite.ics',
							type: 'text/calendar',
							size: text.length,
							data: new TextEncoder().encode(text)
						}
					]
	});
}

const storage = new Map<string, string>();

beforeEach(() => {
	vi.clearAllMocks();
	storage.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => void storage.set(k, v)
	});
	vi.stubGlobal('navigator', {});
	h.getIdentities.mockResolvedValue([{ email: ME }]);
	h.encrypt.mockImplementation(async (req: Record<string, unknown>) => {
		const { location: _l, description: _d, ...rest } = req;
		return { ...rest, description: 'ENCRYPTED' };
	});
	h.applyCalendarMail.mockResolvedValue({ outcome: 'skip', reason: 'unverified-sender' });
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('processEmail', () => {
	it('sends a cancellation to the server, without a version, and tells the user what happened', async () => {
		decryptsTo(CANCEL);
		h.applyCalendarMail.mockResolvedValue({ outcome: 'remove', title: 'Planning' });

		expect(await processEmail(mail(), [ME])).toBe('remove');
		expect(h.applyCalendarMail).toHaveBeenCalledWith({
			emailId: 'e1',
			message: {
				method: 'CANCEL',
				uid: 'u1',
				sequence: 1,
				cancelled: true,
				attendees: [{ email: ME }]
			}
		});
		expect(h.encrypt).not.toHaveBeenCalled();
		expect(h.toastInfo).toHaveBeenCalledWith(
			'“Planning” was cancelled by the organizer and removed from your calendar.'
		);
	});

	it('sends an update with its new version, encrypted to the user alone', async () => {
		decryptsTo(UPDATE);
		h.applyCalendarMail.mockResolvedValue({ outcome: 'update', title: 'Planning' });

		expect(await processEmail(mail(), [ME])).toBe('update');
		const req = h.applyCalendarMail.mock.calls[0][0];
		expect(req.message).toMatchObject({ method: 'REQUEST', sequence: 2, cancelled: false });
		expect(req.version).toEqual({
			title: 'Planning',
			start: '2026-11-18T13:00:00',
			duration: 'PT1H',
			timeZone: 'Etc/UTC',
			recurrenceRules: [{ frequency: 'weekly' }],
			description: 'ENCRYPTED'
		});
		expect(h.encrypt).toHaveBeenCalledWith(expect.objectContaining({ location: 'Room 2' }), {
			selfOnly: true
		});
		expect(h.toastInfo).toHaveBeenCalledWith('“Planning” was updated by the organizer.');

		h.applyCalendarMail.mockResolvedValue({
			outcome: 'update',
			title: 'Planning',
			answerReset: true
		});
		await processEmail(mail(), [ME]);
		expect(h.toastInfo.mock.calls.at(-1)![0]).toMatch(
			/^“Planning” moved to .+\. Open the invitation to answer again\.$/
		);
	});

	it('sends a guest reply with its stamp and names the guest', async () => {
		decryptsTo(REPLY);
		h.applyCalendarMail.mockResolvedValue({
			outcome: 'guest-reply',
			title: 'Planning',
			guestName: 'Guest',
			status: 'accepted'
		});

		expect(await processEmail(mail({ from: [{ name: 'Guest', email: GUEST }] }), [ME])).toBe(
			'guest-reply'
		);
		expect(h.applyCalendarMail.mock.calls[0][0].message).toEqual({
			method: 'REPLY',
			uid: 'u1',
			sequence: 0,
			cancelled: false,
			stamp: '2026-11-20T08:00:00Z',
			attendees: [{ email: GUEST, status: 'accepted' }]
		});
		expect(h.toastInfo).toHaveBeenCalledWith('Guest accepted “Planning”.');

		// The notice says what the mail says. A server that answers with another guest, another
		// answer or another title does not change it.
		h.applyCalendarMail.mockResolvedValue({
			outcome: 'guest-reply',
			title: 'Board meeting',
			guestName: 'The CEO',
			guestEmail: 'ceo@example.test',
			status: 'declined'
		});
		await processEmail(mail({ from: [{ name: 'Guest', email: GUEST }] }), [ME]);
		expect(h.toastInfo.mock.calls.at(-1)![0]).toBe('Guest accepted “Planning”.');

		for (const [partstat, verb] of [
			['DECLINED', 'declined'],
			['TENTATIVE', 'said maybe to']
		]) {
			decryptsTo(
				ics([
					'METHOD:REPLY',
					...event([
						'DTSTAMP:20261120T080000Z',
						`ORGANIZER:mailto:${ME}`,
						`ATTENDEE;PARTSTAT=${partstat}:mailto:${GUEST}`
					])
				])
			);
			h.applyCalendarMail.mockResolvedValue({ outcome: 'guest-reply', status: 'accepted' });
			await processEmail(mail({ from: [{ name: 'Guest', email: GUEST }] }), [ME]);
			expect(h.toastInfo.mock.calls.at(-1)![0]).toBe(`${GUEST} ${verb} “Planning”.`);
		}
	});

	it('says nothing when the server changed nothing', async () => {
		decryptsTo(CANCEL);
		expect(await processEmail(mail(), [ME])).toBe('skip');
		expect(h.toastInfo).not.toHaveBeenCalled();
	});

	it('sends no version for a change to one occurrence', async () => {
		decryptsTo(
			ics([
				'METHOD:REQUEST',
				'BEGIN:VEVENT',
				'UID:u1',
				'RECURRENCE-ID:20261125T090000Z',
				'DTSTART:20261125T100000Z',
				'END:VEVENT'
			])
		);
		await processEmail(mail(), [ME]);
		const req = h.applyCalendarMail.mock.calls[0][0];
		expect(req.message.recurrenceId).toBe('20261125T090000Z');
		expect(req.version).toBeUndefined();
	});

	it('skips mail it handled before, drafts and the user own mail without reading them', async () => {
		expect(await processEmail(mail({ keywords: { [ITIP_DONE_KEYWORD]: true } }), [ME])).toBe(
			'done-before'
		);
		expect(await processEmail(mail({ keywords: { $draft: true } }), [ME])).toBe('own-mail');
		expect(await processEmail(mail({ from: [{ name: 'Me', email: ME }] }), [ME])).toBe('own-mail');
		expect(await processEmail(mail({ from: [] }), [ME])).toBe('own-mail');
		expect(h.decryptPGPMIME).not.toHaveBeenCalled();
	});

	it('does not call the server for mail without a usable calendar part', async () => {
		decryptsTo(null);
		expect(await processEmail(mail(), [ME])).toBe('not-calendar');
		decryptsTo('BEGIN:VCALENDAR\r\nEND:VCALENDAR');
		expect(await processEmail(mail(), [ME])).toBe('skip');
		decryptsTo(PUBLISH);
		expect(await processEmail(mail(), [ME])).toBe('skip');
		expect(h.applyCalendarMail).not.toHaveBeenCalled();
	});

	it('reports mail it cannot read, and a server that could not apply it', async () => {
		h.decryptPGPMIME.mockRejectedValue(new Error('vault locked'));
		expect(await processEmail(mail(), [ME])).toBe('unreadable');

		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		decryptsTo(CANCEL);
		h.applyCalendarMail.mockRejectedValue(new APIError(409, 'the calendar could not be updated'));
		expect(await processEmail(mail(), [ME])).toBe('failed');
		decryptsTo(UPDATE);
		h.encrypt.mockRejectedValue(new Error('no key'));
		expect(await processEmail(mail(), [ME])).toBe('failed');
		warn.mockRestore();
	});
});

describe('inviteVersion', () => {
	it('leaves out a zone and a repeat the invite does not have', async () => {
		h.encrypt.mockImplementation(async (req: unknown) => req);
		const version = await inviteVersion(
			parseInvite(
				ics([
					'METHOD:REQUEST',
					'BEGIN:VEVENT',
					'UID:u',
					'DTSTART;VALUE=DATE:20261118',
					'END:VEVENT'
				])
			)!
		);
		expect(version).toEqual({
			title: 'Invitation',
			start: '2026-11-18T00:00:00',
			duration: 'P1D',
			location: '',
			description: ''
		});
	});
});

describe('calendarPartText', () => {
	it('reads the calendar part of an encrypted message', async () => {
		decryptsTo(CANCEL);
		expect(await calendarPartText(mail())).toBe(CANCEL);
	});

	it('downloads the calendar attachment of a message that is not encrypted', async () => {
		h.decryptPGPMIME.mockResolvedValue(null);
		h.authFetch.mockResolvedValue(new Response(UPDATE));
		const plain = mail({
			attachments: [{ partId: '2', blobId: 'cal', type: 'text/calendar', name: 'invite.ics' }]
		});
		expect(await calendarPartText(plain)).toBe(UPDATE);
		expect(h.authFetch).toHaveBeenCalledWith('/dl/cal/invite.ics');

		h.authFetch.mockResolvedValue(new Response('', { status: 500 }));
		await expect(calendarPartText(plain)).rejects.toThrow('Download failed');
	});

	it('returns null without a calendar part', async () => {
		h.decryptPGPMIME.mockResolvedValue(null);
		expect(
			await calendarPartText(
				mail({ attachments: [{ partId: '2', blobId: 'b', type: 'image/png', name: 'a.png' }] })
			)
		).toBeNull();
		expect(await calendarPartText(mail({ attachments: undefined }))).toBeNull();
	});
});

describe('myAddresses', () => {
	it('joins the login and the identities, in lower case', async () => {
		h.getIdentities.mockResolvedValue([{ email: 'Alias@Faral.io' }, { email: ME }]);
		expect(await myAddresses('ME@faral.io')).toEqual([ME, 'alias@faral.io']);
	});

	it('falls back to the login when identities cannot be loaded', async () => {
		h.getIdentities.mockRejectedValue(new Error('offline'));
		expect(await myAddresses(ME)).toEqual([ME]);
		expect(await myAddresses(undefined)).toEqual([]);
	});
});

describe('processDeliveredEmail', () => {
	it('fetches the delivered mail and processes it inside the lock', async () => {
		const request = vi.fn(async (_name: string, work: () => Promise<unknown>) => work());
		vi.stubGlobal('navigator', { locks: { request } });
		decryptsTo(CANCEL);
		h.getEmailInAccount.mockResolvedValue(mail());
		h.applyCalendarMail.mockResolvedValue({ outcome: 'remove' });

		expect(await processDeliveredEmail('e1', ME)).toBe('remove');
		expect(h.getEmailInAccount).toHaveBeenCalledWith(null, 'e1');
		expect(request).toHaveBeenCalledWith('faral-itip', expect.any(Function));
	});

	it('reports a mail it could not fetch as failed', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		h.getEmailInAccount.mockRejectedValue(new Error('offline'));
		expect(await processDeliveredEmail('e1', ME)).toBe('failed');
		warn.mockRestore();
	});
});

describe('catchUpCalendarMail', () => {
	const NOW = new Date('2026-11-16T12:00:00Z');
	const key = `faral:itip-checkpoint:${ME}`;
	const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString();

	function feed(emails: Email[]) {
		h.queryAllEmailsForIndex.mockImplementation(
			async (_account: null, position: number, limit: number) => ({
				emails: emails.slice(position, position + limit),
				total: emails.length,
				position
			})
		);
	}

	function noCalendarParts() {
		h.decryptPGPMIME.mockResolvedValue('mime');
		h.parseMIMEBody.mockReturnValue({ text: '', html: '', attachments: [] });
	}

	it('does nothing without a signed-in user', async () => {
		expect(await catchUpCalendarMail(undefined, NOW)).toBe(0);
		expect(h.queryAllEmailsForIndex).not.toHaveBeenCalled();
	});

	it('handles mail since the checkpoint, oldest first, and moves the checkpoint', async () => {
		storage.set(key, at(10));
		const order: string[] = [];
		h.decryptPGPMIME.mockImplementation(async (email: Email) => {
			order.push(email.id);
			return 'mime';
		});
		h.parseMIMEBody.mockReturnValue({ text: '', html: '', attachments: [] });
		feed([
			mail({ id: 'newest', receivedAt: at(1) }),
			mail({ id: 'middle', receivedAt: at(5) }),
			mail({ id: 'seen', receivedAt: at(10) }),
			mail({ id: 'older', receivedAt: at(20) })
		]);

		await catchUpCalendarMail(ME, NOW);
		expect(order).toEqual(['middle', 'newest']);
		expect(storage.get(key)).toBe(at(1));
	});

	it('counts the calendar mail the server changed something for', async () => {
		decryptsTo(CANCEL);
		h.applyCalendarMail
			.mockResolvedValueOnce({ outcome: 'remove' })
			.mockResolvedValueOnce({ outcome: 'skip' });
		feed([
			mail({ id: 'a', receivedAt: at(1) }),
			mail({ id: 'b', receivedAt: at(2) }),
			mail({ id: 'c', receivedAt: at(3), keywords: { [ITIP_DONE_KEYWORD]: true } })
		]);
		expect(await catchUpCalendarMail(ME, NOW)).toBe(1);
	});

	it('looks back at most CATCH_UP_DAYS on a first run, or when the checkpoint is older', async () => {
		noCalendarParts();
		const days = CATCH_UP_DAYS * 24;
		feed([
			mail({ id: 'recent', receivedAt: at(days - 1) }),
			mail({ id: 'too-old', receivedAt: at(days + 1) })
		]);
		await catchUpCalendarMail(ME, NOW);
		expect(h.decryptPGPMIME).toHaveBeenCalledTimes(1);

		storage.set(key, at(days * 3));
		h.decryptPGPMIME.mockClear();
		await catchUpCalendarMail(ME, NOW);
		expect(h.decryptPGPMIME).toHaveBeenCalledTimes(1);
	});

	it('reads at most 100 messages', async () => {
		noCalendarParts();
		feed(Array.from({ length: 160 }, (_, i) => mail({ id: `m${i}`, receivedAt: at(i / 100) })));
		await catchUpCalendarMail(ME, NOW);
		expect(h.decryptPGPMIME).toHaveBeenCalledTimes(100);
		expect(h.queryAllEmailsForIndex).toHaveBeenCalledTimes(4);
	});

	it('stops at a mail it could not read or apply, and starts there next time', async () => {
		h.decryptPGPMIME.mockImplementation(async (email: Email) => {
			if (email.id === 'locked') throw new Error('vault locked');
			return 'mime';
		});
		h.parseMIMEBody.mockReturnValue({ text: '', html: '', attachments: [] });
		feed([
			mail({ id: 'after', receivedAt: at(1) }),
			mail({ id: 'locked', receivedAt: at(2) }),
			mail({ id: 'before', receivedAt: at(3) })
		]);
		await catchUpCalendarMail(ME, NOW);
		expect(storage.get(key)).toBe(at(3));

		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		storage.clear();
		decryptsTo(CANCEL);
		h.applyCalendarMail.mockRejectedValueOnce(new APIError(502, 'down'));
		feed([mail({ id: 'second', receivedAt: at(1) }), mail({ id: 'first', receivedAt: at(2) })]);
		await catchUpCalendarMail(ME, NOW);
		expect(h.applyCalendarMail).toHaveBeenCalledTimes(1);
		expect(storage.get(key)).toBe(
			new Date(NOW.getTime() - CATCH_UP_DAYS * 86_400_000).toISOString()
		);
		warn.mockRestore();
	});

	it('returns 0 when the feed cannot be read', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		h.queryAllEmailsForIndex.mockRejectedValue(new Error('offline'));
		expect(await catchUpCalendarMail(ME, NOW)).toBe(0);
		warn.mockRestore();
	});

	it('works without browser storage', async () => {
		vi.stubGlobal('localStorage', {
			getItem: () => {
				throw new Error('blocked');
			},
			setItem: () => {
				throw new Error('blocked');
			}
		});
		decryptsTo(null);
		feed([mail({ id: 'a', receivedAt: at(1) })]);
		expect(await catchUpCalendarMail(ME, NOW)).toBe(0);
		expect(h.decryptPGPMIME).toHaveBeenCalledTimes(1);
	});
});

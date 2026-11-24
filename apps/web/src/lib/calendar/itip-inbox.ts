/**
 * Applies calendar mail in the background: cancellations, updates, and guests' replies to events
 * the user organizes. Mail is end-to-end encrypted, so only a client can read it: this module
 * finds a message's calendar part, decrypts and parses it, and hands what it found to
 * `POST /api/calendar-events/apply-itip`. The server checks the sender (our mail server's DMARC
 * result), decides with the rules every client shares (`internal/scheduling/itip_apply.go`),
 * writes only if the calendar did not change meanwhile, and marks the message `$faral-itip`.
 *
 * Runs for each newly delivered mail (`processDeliveredEmail`, from the realtime dispatcher) and
 * once per mail-app load for what arrived while no client was open (`catchUpCalendarMail`).
 * Inside one browser a Web Lock lets one tab work at a time; across devices (and the mobile apps)
 * the server's conditional write and the keyword keep clients from overwriting each other.
 * Nothing here sends mail.
 */

import {
	applyCalendarMail,
	type CalendarMailResult,
	type CalendarMailVersion
} from '$lib/api/calendar.js';
import { authFetch } from '$lib/api/client.js';
import {
	attachmentDownloadPath,
	getEmailInAccount,
	getIdentities,
	queryAllEmailsForIndex
} from '$lib/api/mail.js';
import type { Email } from '$lib/api/types.js';
import { decryptPGPMIME, OWN_MAILBOX } from '$lib/search/extract.js';
import { encryptEventFields } from '$lib/vault/calendar-crypto.js';
import { parseMIMEBody } from '$lib/vault/openpgp.js';
import { toast } from '$lib/stores/toast.svelte.js';
import {
	isInvitePart,
	parseInvite,
	rruleToRecurrence,
	zonedTimeToDate,
	type ParsedInvite
} from './invite.js';

/** Marks a calendar mail the server has handled, on any device. */
export const ITIP_DONE_KEYWORD = '$faral-itip';

/** How far back the first catch-up on a device looks, and how much it reads at most. */
export const CATCH_UP_DAYS = 14;
export const CATCH_UP_MAX = 100;
const CATCH_UP_PAGE = 25;
const LOCK_NAME = 'faral-itip';

export type ProcessOutcome =
	| 'done-before'
	| 'own-mail'
	| 'not-calendar'
	| 'unreadable'
	| 'failed'
	| CalendarMailResult['outcome'];

/** The addresses the user receives mail as: the login and every sending identity. */
export async function myAddresses(userEmail: string | undefined): Promise<string[]> {
	const addresses = new Set<string>();
	if (userEmail) addresses.add(userEmail.toLowerCase());
	try {
		for (const identity of await getIdentities()) addresses.add(identity.email.toLowerCase());
	} catch {
		// The login address alone still covers the usual case.
	}
	return [...addresses];
}

/** The text of an email's calendar part, decrypted if needed; null when it has none. */
export async function calendarPartText(email: Email): Promise<string | null> {
	const decrypted = await decryptPGPMIME(email, OWN_MAILBOX);
	if (decrypted !== null) {
		const part = parseMIMEBody(decrypted).attachments.find(isInvitePart);
		return part ? new TextDecoder().decode(part.data) : null;
	}
	const part = email.attachments?.find((a) => a.blobId && isInvitePart(a));
	if (!part?.blobId) return null;
	const res = await authFetch(attachmentDownloadPath(null, part.blobId, part.name || 'invite.ics'));
	if (!res.ok) throw new Error('Download failed');
	return res.text();
}

async function withLock<T>(work: () => Promise<T>): Promise<T> {
	const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
	if (!locks) return work();
	return locks.request(LOCK_NAME, work) as Promise<T>;
}

/**
 * The new version a REQUEST carries, with notes and location encrypted to the user alone, as
 * the invite card writes them. The server applies it only when it is newer than the copy.
 */
export async function inviteVersion(invite: ParsedInvite): Promise<CalendarMailVersion> {
	const rule = rruleToRecurrence(invite.rrule);
	const encrypted = await encryptEventFields(
		{
			title: invite.title || 'Invitation',
			start: invite.start,
			duration: invite.duration,
			...(invite.timeZone ? { timeZone: invite.timeZone } : {}),
			location: invite.location ?? '',
			description: invite.description ?? '',
			...(rule ? { recurrenceRules: [rule] } : {})
		},
		{ selfOnly: true }
	);
	return encrypted as CalendarMailVersion;
}

function when(invite: ParsedInvite): string {
	const start = zonedTimeToDate(invite.start, invite.timeZone);
	return invite.allDay
		? start.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
		: start.toLocaleString(undefined, {
				weekday: 'short',
				day: 'numeric',
				month: 'short',
				hour: '2-digit',
				minute: '2-digit'
			});
}

function tell(result: CalendarMailResult, invite: ParsedInvite) {
	// What the mail itself says comes first. The server's answer names the outcome; its text is
	// used only where the mail has none, so the server cannot put words in a guest's mouth.
	const title = invite.title || result.title || 'An event';
	switch (result.outcome) {
		case 'remove':
			toast.info(`“${title}” was cancelled by the organizer and removed from your calendar.`);
			return;
		case 'update':
			toast.info(
				result.answerReset
					? `“${title}” moved to ${when(invite)}. Open the invitation to answer again.`
					: `“${title}” was updated by the organizer.`
			);
			return;
		case 'guest-reply': {
			// A reply names one attendee: the guest who answered.
			const guest = invite.attendees.length === 1 ? invite.attendees[0] : undefined;
			const who = guest?.name || guest?.email || result.guestName || result.guestEmail || 'A guest';
			const status = guest?.status || result.status;
			const verb =
				status === 'accepted' ? 'accepted' : status === 'declined' ? 'declined' : 'said maybe to';
			toast.info(`${who} ${verb} “${title}”.`);
			return;
		}
	}
}

/**
 * Handle one email that is already fetched. Reads it only when it can matter: not handled yet,
 * not a draft, not from the user.
 */
export async function processEmail(email: Email, myEmails: string[]): Promise<ProcessOutcome> {
	if (email.keywords?.[ITIP_DONE_KEYWORD]) return 'done-before';
	if (email.keywords?.$draft) return 'own-mail';
	const sender = email.from?.[0]?.email?.toLowerCase() ?? '';
	// The user's own mail, such as faral's replies in Sent, never changes their calendar.
	if (!sender || myEmails.includes(sender)) return 'own-mail';

	let invite: ParsedInvite | null;
	try {
		const text = await calendarPartText(email);
		if (text === null) return 'not-calendar';
		invite = parseInvite(text);
	} catch {
		return 'unreadable';
	}
	// Nothing the server could apply: no event, or a method it never acts on.
	if (!invite || !['REQUEST', 'CANCEL', 'REPLY'].includes(invite.method)) return 'skip';

	try {
		const needsVersion = invite.method === 'REQUEST' && !invite.cancelled && !invite.recurrenceId;
		const result = await applyCalendarMail({
			emailId: email.id,
			message: {
				method: invite.method,
				uid: invite.uid,
				sequence: invite.sequence,
				cancelled: invite.cancelled,
				...(invite.recurrenceId ? { recurrenceId: invite.recurrenceId } : {}),
				...(invite.stamp ? { stamp: invite.stamp } : {}),
				attendees: invite.attendees.map((a) => ({
					email: a.email,
					...(a.status ? { status: a.status } : {})
				}))
			},
			...(needsVersion ? { version: await inviteVersion(invite) } : {})
		});
		tell(result, invite);
		return result.outcome;
	} catch (err) {
		// Left unmarked on the server: the next run tries again.
		console.warn('[calendar] Could not apply a calendar mail:', err);
		return 'failed';
	}
}

/** Handle a mail the server just delivered to the user's own mailbox. */
export async function processDeliveredEmail(
	emailId: string,
	userEmail: string | undefined
): Promise<ProcessOutcome> {
	return withLock(async () => {
		const email = await getEmailInAccount(null, emailId);
		return processEmail(email, await myAddresses(userEmail));
	}).catch((err) => {
		console.warn('[calendar] Could not read a delivered mail:', err);
		return 'failed' as const;
	});
}

function checkpointKey(userEmail: string): string {
	return `faral:itip-checkpoint:${userEmail.toLowerCase()}`;
}

function readCheckpoint(userEmail: string): string | null {
	try {
		return localStorage.getItem(checkpointKey(userEmail));
	} catch {
		return null;
	}
}

function writeCheckpoint(userEmail: string, receivedAt: string) {
	try {
		localStorage.setItem(checkpointKey(userEmail), receivedAt);
	} catch {
		// Without storage the next catch-up reads the last CATCH_UP_DAYS again; the keyword and
		// the server's rules keep that harmless.
	}
}

/**
 * Handle calendar mail that arrived since this device last looked (at most CATCH_UP_DAYS back and
 * CATCH_UP_MAX messages), oldest first so a later message wins.
 */
export async function catchUpCalendarMail(
	userEmail: string | undefined,
	now = new Date()
): Promise<number> {
	if (!userEmail) return 0;
	return withLock(async () => {
		const floor = new Date(now.getTime() - CATCH_UP_DAYS * 86_400_000).toISOString();
		const checkpoint = readCheckpoint(userEmail);
		const since = checkpoint && checkpoint > floor ? checkpoint : floor;

		const pending: Email[] = [];
		let reachedOld = false;
		for (let position = 0; position < CATCH_UP_MAX && !reachedOld; position += CATCH_UP_PAGE) {
			const page = await queryAllEmailsForIndex(null, position, CATCH_UP_PAGE);
			for (const email of page.emails) {
				if (email.receivedAt <= since) {
					reachedOld = true;
					break;
				}
				pending.push(email);
			}
			if (page.emails.length < CATCH_UP_PAGE) break;
		}
		if (pending.length === 0) return 0;

		const myEmails = await myAddresses(userEmail);
		let handled = 0;
		let newest = since;
		for (const email of pending.reverse()) {
			const outcome = await processEmail(email, myEmails);
			// Stop before a mail that could not be read or applied (the keys not ready, the server
			// down), so the next catch-up starts there again.
			if (outcome === 'failed' || outcome === 'unreadable') break;
			if (outcome === 'remove' || outcome === 'update' || outcome === 'guest-reply') handled++;
			if (email.receivedAt > newest) newest = email.receivedAt;
		}
		writeCheckpoint(userEmail, newest);
		return handled;
	}).catch((err) => {
		console.warn('[calendar] Could not catch up on calendar mail:', err);
		return 0;
	});
}

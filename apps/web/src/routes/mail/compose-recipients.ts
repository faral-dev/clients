/**
 * Recipients in the compose panel. The To, Cc and Bcc fields hold a comma-separated string
 * ("Ann <ann@example.com>, bob@example.com"); the recipient chips hold Participant objects.
 * These convert between the two.
 */
import type { Participant } from '$lib/api/types.js';
import type { Address } from './mail-format.js';

/**
 * The addresses in a recipient field, in order. "Name <email>" gives a name; a bare entry is
 * an address without one. Blank entries are dropped. Addresses are not validated.
 */
export function parseAddresses(raw: string): Address[] {
	if (!raw.trim()) return [];
	return raw
		.split(',')
		.map((s) => {
			const match = s.trim().match(/^(.+?)\s*<(.+?)>$/);
			if (match) return { name: match[1].trim(), email: match[2].trim() };
			return { name: '', email: s.trim() };
		})
		.filter((a) => a.email);
}

/** A recipient's address: its iMIP address without "mailto:", else its email. */
export function participantEmail(p: Participant): string {
	return p.sendTo?.imip?.replace(/^mailto:/i, '') || p.email || '';
}

export function participantFromAddress(address: Address): Participant {
	const email = address.email.trim();
	return {
		'@type': 'Participant',
		name: address.name.trim(),
		email,
		sendTo: { imip: `mailto:${email}` },
		roles: { attendee: true },
		participationStatus: 'needs-action'
	};
}

/** The recipients in a field, without repeats: an address listed twice (in any case) counts once. */
export function parseRecipients(raw: string): Participant[] {
	const next: Participant[] = [];
	const seen = new Set<string>();
	for (const addr of parseAddresses(raw)) {
		const email = addr.email.trim();
		if (!email) continue;
		const key = email.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		next.push(participantFromAddress({ name: addr.name, email }));
	}
	return next;
}

/** Recipients as a field value: "Name <email>" or the bare address, comma-separated. */
export function formatRecipients(participants: Participant[]): string {
	return participants
		.map((p) => {
			const email = participantEmail(p).trim();
			if (!email) return '';
			const name = (p.name || '').trim();
			return name ? `${name} <${email}>` : email;
		})
		.filter(Boolean)
		.join(', ');
}

/** Whether two recipient lists name the same people in the same order; address case does not count. */
export function recipientsEqual(a: Participant[], b: Participant[]): boolean {
	if (a.length !== b.length) return false;
	for (let i = 0; i < a.length; i += 1) {
		const aEmail = participantEmail(a[i]).toLowerCase();
		const bEmail = participantEmail(b[i]).toLowerCase();
		if (aEmail !== bEmail) return false;
		if ((a[i].name || '').trim() !== (b[i].name || '').trim()) return false;
	}
	return true;
}

/** Why a send needs the user's confirmation before part of it leaves unencrypted. */
export interface PlaintextSendWarning {
	/** The recipients who have no key and would get the message in the clear. */
	plaintext: string[];
	/** 'mixed': other recipients get it encrypted. 'quoted': it quotes a message that was encrypted. */
	reason: 'mixed' | 'quoted';
}

/**
 * Decide whether sending needs a confirmation because some of the message would go out
 * unencrypted when the user has reason to expect otherwise.
 *
 * Ordinary mail to someone without a key is not a surprise and is not asked about. Two cases
 * are: other recipients of the same message get it encrypted, so the lock in the window says
 * "encrypted" about a message that is partly not; and the message quotes mail that arrived
 * encrypted, whose text would now pass through the server in the clear. With the lock on,
 * keyless recipients get the portal and nothing is unencrypted.
 *
 * `statuses` maps each recipient to their key status: 'portal' is "has no key", 'verified' and
 * 'warning' are "has a usable key".
 */
export function plaintextSendWarning(input: {
	statuses: Record<string, string>;
	portalForced: boolean;
	quotesEncrypted: boolean;
}): PlaintextSendWarning | null {
	if (input.portalForced) return null;
	const plaintext = Object.entries(input.statuses)
		.filter(([, status]) => status === 'portal')
		.map(([email]) => email)
		.sort();
	if (plaintext.length === 0) return null;
	const hasEncrypted = Object.values(input.statuses).some(
		(s) => s === 'verified' || s === 'warning'
	);
	if (hasEncrypted) return { plaintext, reason: 'mixed' };
	if (input.quotesEncrypted) return { plaintext, reason: 'quoted' };
	return null;
}

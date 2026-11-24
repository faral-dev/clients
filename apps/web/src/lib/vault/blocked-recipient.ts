/**
 * What to tell the sender about a recipient that blocks the send.
 *
 * The compose form marks such a recipient in red. That alone says nothing about why, or what
 * the sender can do. Each case here is one sentence in plain language, with the way forward.
 */

import type { KeyTrustError } from '@faral/keys/trust';
import type { RecipientKeyInfo } from './keys.js';

export interface BlockedRecipient {
	email: string;
	/** One sentence: what happened and what the sender can do. */
	text: string;
	/** Set when Faral could not confirm who the recipient is: the longer explanation is on offer. */
	trustError?: KeyTrustError;
}

export function blockedRecipient(info: RecipientKeyInfo): BlockedRecipient {
	const email = info.email;
	if (info.trustError) return { email, text: info.trustError.message, trustError: info.trustError };
	if (info.isRevoked) {
		return {
			email,
			text: `${email} withdrew their encryption key. Ask them for a new one, or remove them to send.`
		};
	}
	if (info.isExpired) {
		return {
			email,
			text: `The encryption key of ${email} has expired. Ask them to renew it, or remove them to send.`
		};
	}
	return {
		email,
		text: `The encryption key of ${email} can't be used. Ask them to check it, or remove them to send.`
	};
}

/** The blocked recipients among the looked-up ones, in the order they were looked up. */
export function blockedRecipients(infos: Iterable<RecipientKeyInfo>): BlockedRecipient[] {
	return [...infos].filter((info) => info.status === 'blocked').map(blockedRecipient);
}

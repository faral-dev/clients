import { translate as faralTranslate } from '@faral/i18n';
/**
 * Which shield an opened message gets (EncryptionMark), and what it says on hover.
 *
 * A received message is end-to-end encrypted when the sender signed it inside the
 * encryption; without a signature it arrived unencrypted and Faral encrypted it for storage.
 * A sent copy is encrypted to the sender alone, so it cannot tell how the recipients got the
 * message: the server marks the copy when every recipient got it encrypted (`$faral_e2e`),
 * and when every recipient got it post-quantum (`$faral_pq`).
 */

import type { EncryptionLevel } from '$lib/components/EncryptionMark.svelte';

export interface MailEncryptionFacts {
	/** The copy is in the Sent mailbox. */
	inSent: boolean;
	/** Sent copy: every recipient got the message encrypted. */
	sentEncrypted: boolean;
	/** Sent copy: every recipient got it post-quantum encrypted. */
	sentPostQuantum: boolean;
	/** Received: the sender's signature held (true), failed (false), or there was none (null/undefined). */
	signatureValid: boolean | null | undefined;
	/** Every recipient packet of this copy is ML-KEM. */
	postQuantum: boolean;
}

export function mailEncryptionMark(f: MailEncryptionFacts): {
	level: EncryptionLevel;
	hint?: string;
} {
	if (f.inSent) {
		if (!f.sentEncrypted) {
			return { level: 'stored', hint: faralTranslate('helper.7a5f5f153119ced7') };
		}
		// The sent copy is encrypted to the sender alone, so this app cannot see how the
		// recipients got the message. The colour repeats what the server recorded when it was
		// sent, and the text says so.
		return {
			level: f.sentPostQuantum ? 'post-quantum' : 'pgp',
			hint: f.sentPostQuantum
				? faralTranslate('helper.d70413d1dcebe6e7')
				: faralTranslate('helper.712912eef66548c5')
		};
	}
	if (f.signatureValid == null) {
		return {
			level: 'stored',
			hint: f.postQuantum
				? faralTranslate('helper.044d64fd396751cc')
				: faralTranslate('helper.1818820609b5e201')
		};
	}
	if (f.signatureValid === false) return { level: 'unverified' };
	return { level: f.postQuantum ? 'post-quantum' : 'pgp' };
}

/**
 * What the composer says when not every recipient gets the message encrypted. One short
 * line: most mail goes to people without a key, so this is read on almost every message. The
 * mark on each recipient says who it is. `secure` is the composer's Secure switch, which sends
 * those recipients a protected link instead of the message.
 */
export function unencryptedNotice(emails: string[], secure: boolean): string {
	if (emails.length === 0) return '';
	const one = emails.length === 1;
	const who = one ? '1 recipient' : `${emails.length} recipients`;
	return secure
		? `${who} ${one ? 'gets' : 'get'} a protected link instead of the message.`
		: `${who} ${one ? 'receives' : 'receive'} this message unencrypted.`;
}

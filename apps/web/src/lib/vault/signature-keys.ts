/**
 * Which keys a message's signature is checked against.
 *
 * A person can replace their Mail key (docs/designs/mail-key-rollover.md). Mail they signed
 * before that carries a signature of the key they had then, so the current key alone would
 * call a true signature unverified. The current key is tried first; when it does not confirm
 * the signature, the keys the address had before are added, each one vouched for by the
 * person's identity. Those keys are for checking only: nothing is ever encrypted to them.
 */

import type { Key } from 'openpgp';
import { previousSenderKeys } from '$lib/kms/key-trust.js';
import { lookupRecipientKey } from './keys.js';
import { vault } from './vault.svelte.js';

export interface SignatureCheck {
	signatureValid: boolean | null;
	signerFingerprint?: string;
}

/**
 * Check a signed message. `verify` runs the check against the given keys (it decrypts the
 * message again with them as verification keys) and may return null when it cannot run.
 * `own` is true for mail this account sent: it is checked against every Mail key the account
 * holds, the replaced ones included.
 *
 * `mailboxKeys` are the keys of the mailbox that is open, when it is a mailbox of its own (a
 * shared one, or an extra personal one). Mail sent as that mailbox is signed with its key,
 * and a member holds every version of it, so its own mail is checked against those keys as
 * well. Mail in it from before that rule carries the signature of the member who wrote it,
 * which only that member can confirm, with their own keys.
 */
export async function verifySignedMail<T extends SignatureCheck>(
	senderEmail: string,
	own: boolean,
	verify: (keys: Key[]) => Promise<T | null>,
	mailboxKeys: Key[] = []
): Promise<T | null> {
	if (own) {
		return verify([...mailboxKeys, ...vault.mailPrivateKeys.map((k) => k.toPublic())]);
	}
	const current = (await lookupRecipientKey(senderEmail)).publicKey ?? null;
	const first = current ? await verify([current]) : null;
	if (first?.signatureValid === true) return first;

	let previous: Key[] = [];
	try {
		previous = await previousSenderKeys(senderEmail);
	} catch {
		// The earlier keys could not be read: the result with the current key stands.
	}
	if (previous.length === 0) return first;
	return (await verify([...(current ? [current] : []), ...previous])) ?? first;
}

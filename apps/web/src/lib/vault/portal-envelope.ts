/**
 * What is inside a secure-message portal blob, and which key a reply is encrypted to.
 *
 * A portal message is encrypted with a key made from the passphrase. The server never has the
 * passphrase, so it cannot make a blob or change one. A reply from the portal page is
 * encrypted to the sender's public key, and the server stores that key. A server that served
 * another key could read every reply.
 *
 * The sender therefore puts the reply key inside the blob:
 *
 *   {"type":"faral-portal-message","v":1,"body":"<html or text>","replyKey":"<armored public key>"}
 *
 * The page encrypts a reply only to a key that came out of a blob the passphrase opened. The
 * key the server names is not used.
 */

const TYPE = 'faral-portal-message';

export interface OpenedPortalBody {
	/** The message as the sender wrote it: HTML or text. */
	body: string;
	/** The armored public key a reply is encrypted to, when the sender's app put one in. */
	replyKey?: string;
}

/** The plaintext of a portal blob that carries the sender's reply key. */
export function sealPortalBody(body: string, replyKeyArmor: string): string {
	return JSON.stringify({ type: TYPE, v: 1, body, replyKey: replyKeyArmor });
}

/**
 * Read the plaintext of a portal blob. Anything that is not the envelope above is returned as
 * it is, with no reply key: a blob written before the envelope existed, and the copy of a
 * reply that the portal page itself stores.
 */
export function openPortalBody(plaintext: string): OpenedPortalBody {
	if (!plaintext.trimStart().startsWith('{')) return { body: plaintext };
	try {
		const parsed = JSON.parse(plaintext);
		if (parsed && parsed.type === TYPE && typeof parsed.body === 'string') {
			const replyKey =
				typeof parsed.replyKey === 'string' && parsed.replyKey.trim() ? parsed.replyKey : undefined;
			return replyKey ? { body: parsed.body, replyKey } : { body: parsed.body };
		}
	} catch {
		// Not JSON: text that starts with a brace.
	}
	return { body: plaintext };
}

/**
 * The key a reply goes to: the reply key of the newest message that carries one. `messages`
 * are in the order the portal shows them, oldest first. Null when no message carries one;
 * the page then sends no reply.
 */
export function replyKeyOf(messages: { replyKey?: string }[]): string | null {
	for (let i = messages.length - 1; i >= 0; i--) {
		const key = messages[i].replyKey;
		if (key) return key;
	}
	return null;
}

/** What the page says when it has no key that the passphrase vouches for. */
export const NO_REPLY_KEY =
	'You cannot reply here yet. Ask the sender to send you a new secure message; you can reply to that one.';

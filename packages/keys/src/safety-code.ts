/**
 * A safety code: a short number two people can compare outside Faral to be sure they are
 * really connected to each other, and not to someone in between.
 *
 * Remembering a person's identity protects from the second contact on. The first contact is
 * taken on trust from the server. Comparing this code is how two people check it for
 * themselves: it is computed from both identities, so it is the same on both sides exactly
 * when each side holds the other's real identity.
 *
 * 30 digits in six groups of five, the length Signal uses per person pair. A shorter code
 * could be matched by an attacker who keeps generating identities until one fits.
 */

const DOMAIN = 'faral/safety-code/v1';

/** The safety code for two identity fingerprints (hex, any case). The order does not matter. */
export async function safetyCode(fingerprintA: string, fingerprintB: string): Promise<string> {
	const [first, second] = [fingerprintA, fingerprintB].map((f) => f.trim().toLowerCase()).sort();
	if (!/^[0-9a-f]{40,64}$/.test(first) || !/^[0-9a-f]{40,64}$/.test(second)) {
		throw new Error('A safety code needs two identity fingerprints');
	}
	const digest = new Uint8Array(
		await crypto.subtle.digest(
			'SHA-512',
			new TextEncoder().encode(`${DOMAIN}\n${first}\n${second}`)
		)
	);
	// Six groups of five digits, each from 5 bytes of the digest (40 bits, reduced to 0..99999).
	const groups: string[] = [];
	for (let g = 0; g < 6; g++) {
		let value = 0n;
		for (let i = 0; i < 5; i++) value = (value << 8n) | BigInt(digest[g * 5 + i]);
		groups.push((value % 100000n).toString().padStart(5, '0'));
	}
	return groups.join(' ');
}

/** What a safety code screen shows for an address. */
export type SafetyCodeResult =
	/** Nothing to compare: not a Faral account, or one that has published no identity yet. */
	| { status: 'none' }
	| {
			/** `known`: this app already remembers the person. `changed`: it remembers a different identity. */
			status: 'known' | 'new' | 'changed';
			code: string;
			/** The identity the code was made from; what a comparison vouches for. */
			fingerprint: string;
			/** The user compared this very code with the person before. */
			checked: boolean;
	  };

/**
 * The safety code between an account and another person, with what the app remembers about
 * them. Looking does not change what is trusted. `peek` is `peekIdentity` of the app's trust
 * rules (trust.ts).
 */
export async function lookupSafetyCode(
	ownFingerprint: string | null,
	email: string,
	peek: (
		email: string
	) => Promise<{ fingerprint: string; remembered: string | null; checked: boolean } | null>
): Promise<SafetyCodeResult> {
	if (!ownFingerprint) return { status: 'none' };
	const identity = await peek(email);
	if (!identity) return { status: 'none' };
	const code = await safetyCode(ownFingerprint, identity.fingerprint);
	const status = !identity.remembered
		? 'new'
		: identity.remembered === identity.fingerprint
			? 'known'
			: 'changed';
	return { status, code, fingerprint: identity.fingerprint, checked: identity.checked };
}

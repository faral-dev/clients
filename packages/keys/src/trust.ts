import { translate as faralTranslate } from '@faral/i18n';
/**
 * Checking another person's key before encrypting to it.
 *
 * The server hands out public keys. Without a check, a server (or anyone who can write the
 * key database) can hand out a key of its own and read what is encrypted to it. An account
 * therefore publishes its Master public key and, for each of its other keys, a statement
 * signed with the Master key (certify.ts). The code here pins a person's Master key the first
 * time it is seen and from then on refuses any key of theirs that the pinned Master key does
 * not vouch for, including the case where the server stops serving the statements.
 *
 * A person who has published nothing is refused: every account publishes its identity when
 * it is made.
 *
 * Each app supplies how it reads the published statements and where it keeps the pins.
 */

import type * as openpgp from 'openpgp';
import {
	CERT_PURPOSE,
	CertificationError,
	verifyCertification,
	type CertPurpose
} from './certify.js';
import { isFaralOnlyKey } from './post-quantum.js';

export const PIN_PREFIX = 'faral:key-pin:';
/**
 * Marks a person whose safety code the user compared with them. The value is the identity
 * that was compared; the mark counts only while that is still the person's identity.
 */
export const CHECKED_PREFIX = 'faral:key-checked:';
/**
 * Marks an address whose Mail key (a person's, or a mailbox's) was seen with an ML-KEM
 * subkey. A Mail key keeps its classical subkey for outside senders, so the rule is "has the
 * subkey": a key for that address without it is refused from then on.
 */
export const MAIL_POST_QUANTUM_PREFIX = 'faral:mail-key-pq:';
/**
 * Remembers, for an address, the key that was last accepted and when its statement was made
 * (`{fingerprint, created}`). A Mail key or a mailbox key can be replaced by a new one; the
 * statement for the old key was true once, so a server could serve the old key again with it.
 * A different key whose statement is older than the remembered one is refused.
 */
export const NEWEST_KEY_PREFIX = 'faral:key-newest:';
/**
 * How much older a statement may be before the key counts as an older one. The time in a
 * statement comes from the clock of the browser that signed it; two administrators' clocks
 * can differ by a little.
 */
export const NEWEST_KEY_TOLERANCE_SECONDS = 5 * 60;
/** Marks an organization whose key was seen certified, so that a later uncertified key is refused. */
export const ORG_CERTIFIED_PREFIX = 'faral:org-key-certified:';

/** One administrator's certification of an organization key, as the server hands it out. */
export interface OrgKeyCertification {
	/** The administrator's account. */
	certified_by: string;
	/** That administrator's Master public key. */
	master_public_key: string;
	certification: string; // base64
}

/**
 * Who vouches for a shared or personal mailbox's key, as the key lookup hands it out: the
 * organization's statement about the key, the organization key that signed it, and the
 * administrators' statements about that organization key. Without a statement only `org_id`
 * is set.
 */
export interface MailboxKeyStatement {
	org_id: string;
	certification?: string | null; // base64
	org_public_key?: string;
	org_key_certifications?: OrgKeyCertification[];
	/**
	 * Set when the mailbox's owner replaced its key. The organization's statement is then
	 * about the first key here; each key signed a statement (base64) for the key after it,
	 * and the last one for the key that is served.
	 */
	chain?: { public_key: string; certification: string }[];
}

/**
 * The keys a mailbox had before its current one, as the server gives them: each with the
 * organization's statement about it (and, when the owner replaced the key, the statements
 * that lead to it), and the organization key with the administrators' statements about it.
 */
export interface MailboxKeyHistory {
	org_id: string;
	org_public_key?: string;
	org_key_certifications?: OrgKeyCertification[];
	previous_keys?: {
		public_key: string;
		certification?: string | null; // base64
		chain?: { public_key: string; certification: string }[];
	}[];
}

/**
 * Which shared resource a key belongs to. A mailbox is named by its address, which is what
 * its statement is about. A calendar has no address and is named by its resource id.
 */
export type ResourceKeyRef =
	{ kind: 'mailbox'; address: string } | { kind: 'calendar'; resourceId: string };

/** How many replacements of a mailbox key a client follows back to the organization's statement. */
export const MAX_MAILBOX_KEY_CHAIN = 64;

/** Marks a mailbox address whose key was seen vouched for, with the organization that did. */
export const MAILBOX_CERTIFIED_PREFIX = 'faral:mailbox-key-certified:';

/**
 * Where the owner of an organization is remembered: `{ address, fingerprint, since }`, the
 * owner's sign-in address and the fingerprint of the owner's Master key. It is written the
 * first time an ownership statement of that organization verifies.
 */
export const ORG_OWNER_PREFIX = 'faral:org-owner:';

/** The owner of an organization as a browser remembers it, or as a server shows it. */
export interface OrgOwnerIdentity {
	address: string;
	/** Fingerprint of the owner's Master key, lower-case hex. */
	fingerprint: string;
}

/** The ownership key of an organization, as a server shows it. Every value is public. */
export interface ServedOwnershipKey {
	/** The ownership public key, armored. */
	public_key: string;
	/** The owner's statement about that key, base64. */
	statement: string;
	/** The address of the owner who made the key and signed the statement. */
	created_by: string;
	/** The version of the ownership key: 1, and one more for each renewal. */
	version: number;
}

/**
 * A signed statement that the ownership of an organization moved. No client makes or reads
 * one yet; the type marks where a chain of them enters `ownerChangeAccepted`.
 */
export type OwnerTransferStatement = never;

/**
 * The ownership key of an organization was refused. Nothing was encrypted to it, and the
 * caller changes nothing. `message` is for the person at the screen, in their language;
 * `detail` says what failed.
 */
export class OwnershipKeyError extends Error {
	constructor(public detail: string) {
		super(faralTranslate('admin.orgPhrase.ownershipRefused'));
		this.name = 'OwnershipKeyError';
	}
}

/**
 * Whether a browser accepts another owner than the one it remembers.
 *
 * The rule: only with the transfer statements that lead from the remembered owner to the
 * served one. Transfer statements do not exist yet, so no chain can be given and every
 * change of owner is refused. The code that reads a chain goes here, and nowhere else.
 */
export function ownerChangeAccepted(
	_remembered: OrgOwnerIdentity,
	_served: OrgOwnerIdentity,
	transfers: OwnerTransferStatement[] = []
): boolean {
	void transfers;
	return false;
}

/** At least one administrator vouches for the organization key; `by` lists them. */
export type CertifiedOrgKey = { status: 'certified'; by: string[] };

export type OrgKeyCheck =
	| CertifiedOrgKey
	/** Nobody has certified this organization's key, now or before. It must not be encrypted to. */
	| { status: 'uncertified' };

export interface PublishedCertification {
	purpose: string;
	ref: string;
	certification: string; // base64
}

/** What an account has published for others to check its keys with. */
export interface PublishedKeys {
	user_id: string;
	master_public_key: string;
	certifications: PublishedCertification[];
	/**
	 * Mail keys the account replaced, each with the Master key's statement about it (base64).
	 * For checking a signature on mail from before the replacement; never for encrypting.
	 */
	previous_mail_keys?: { ref: string; public_key_armor: string; certification: string }[];
}

/**
 * Why a key was refused, as far as the user needs to tell the cases apart:
 *  - `identity-changed`: the person's identity is not the one remembered. The user can
 *    decide to trust the new one, after asking the person.
 *  - `unverifiable`: the person's key could not be confirmed (no statement for it, a statement
 *    that does not match, statements that went missing). Nothing the user can accept.
 *  - `org-unverifiable`: the same for an organization's key.
 */
export type KeyTrustCode = 'identity-changed' | 'unverifiable' | 'org-unverifiable';

function summaryFor(code: KeyTrustCode, who: string): string {
	if (code === 'identity-changed')
		return `Couldn't use ${who}'s account. It looks different from last time.`;
	if (code === 'org-unverifiable') return faralTranslate('helper.42eb0b8defdc099f');
	return `Couldn't confirm ${who}'s account right now, so it was not used.`;
}

/**
 * A key was refused.
 *
 * `message` is one calm sentence for the place where the user was working. `detail` says
 * precisely what failed, for logs and for someone who asks. `explainKeyTrust` gives the
 * longer explanation in plain language.
 */
export class KeyTrustError extends Error {
	constructor(
		/** The person's address, or the organization id for an organization key. */
		public email: string,
		public detail: string,
		public code: KeyTrustCode = 'unverifiable',
		/** For `identity-changed`: the fingerprint of the identity that was presented. */
		public newFingerprint?: string
	) {
		super(summaryFor(code, email));
		this.name = 'KeyTrustError';
	}
}

/** The longer explanation of a refusal, for someone who is not technical. */
export interface KeyTrustExplanation {
	title: string;
	paragraphs: string[];
	/** Set when the user may decide to trust the person again: the label of that choice. */
	trustAgainLabel?: string;
}

export function explainKeyTrust(err: KeyTrustError): KeyTrustExplanation {
	const who = err.email;
	if (err.code === 'identity-changed') {
		return {
			title: `Check with ${who} before you continue`,
			paragraphs: [
				faralTranslate('helper.bc64b6f0ebe45fe7'),
				`Something about ${who}'s account is different from last time. Most often this means the account was set up again. It can also mean that someone else is trying to read what you send.`,
				`Nothing was sent or shared. Ask ${who}, in person or by phone, whether they set up their account again. If they did, choose "They confirmed it" and try again.`
			],
			trustAgainLabel: faralTranslate('helper.1c4b467dfa296069')
		};
	}
	if (err.code === 'org-unverifiable') {
		return {
			title: faralTranslate('helper.1afdf58cf88c3039'),
			paragraphs: [
				faralTranslate('helper.87bb245355d2b8fb'),
				faralTranslate('helper.79b00b7976ce216b'),
				faralTranslate('helper.e86962f3a9d5ff7c')
			]
		};
	}
	return {
		title: `Couldn't confirm ${who}'s account`,
		paragraphs: [
			faralTranslate('helper.5d7d07cab13ca7af'),
			faralTranslate('helper.1652221375f1db9c'),
			faralTranslate('helper.77d772c643539772')
		]
	};
}

export interface KeyTrustDeps {
	/** The published set behind an address, or null when there is none. Throws on a failed read. */
	fetchPublished(email: string): Promise<PublishedKeys | null>;
	/** Where pins are kept. Called on each use; may throw or return null when storage is blocked. */
	storage(): Pick<Storage, 'getItem' | 'setItem'> | null;
}

export interface KeyTrust {
	/** The pinned Master key fingerprint for an address, or null. */
	pinnedIdentity(email: string): string | null;
	/** Whether the key of this mailbox address was seen vouched for by an organization before. */
	knownMailbox(address: string): boolean;
	/**
	 * Check a served key of another person for one purpose. Resolves when the key may be used;
	 * throws KeyTrustError when it may not. A failed read of the statements also throws: a key
	 * that cannot be checked is not used.
	 */
	checkPeerKey(
		email: string,
		purpose: CertPurpose,
		ref: string,
		publicKeyArmor: string
	): Promise<void>;
	/**
	 * Check a served key that something is wrapped to for a person, when the caller only knows
	 * it is "their key": it must be their certified Content key or their certified Mail key for
	 * this address. Both are keys only that person holds.
	 */
	checkPeerWrappingKey(email: string, publicKeyArmor: string): Promise<void>;
	/**
	 * A person's Master public key, to verify something they signed. Null when they have
	 * published none and none was ever seen. Throws KeyTrustError when the identity differs
	 * from the pinned one, or is missing although one was pinned. A new identity is pinned.
	 */
	identityOf(email: string): Promise<openpgp.Key | null>;
	/**
	 * Look at a person's published identity without remembering it: its fingerprint and the
	 * one remembered for them, if any. Null when they have published none. For showing a
	 * safety code, where looking must not change what is trusted.
	 */
	peekIdentity(
		email: string
	): Promise<{ fingerprint: string; remembered: string | null; checked: boolean } | null>;
	/**
	 * Record that the user compared the safety code with this person and it was the same.
	 * `fingerprint` is the identity the code was shown for. It is remembered as the person's
	 * identity too: a comparison is the strongest reason there is to trust it.
	 */
	markChecked(email: string, fingerprint: string): void;
	/**
	 * Trust a person again after their identity changed: remember the new identity in place
	 * of the old one. Only for a deliberate choice by the user, who has asked the person.
	 */
	acceptIdentity(email: string, fingerprint: string): void;
	/**
	 * Check a served organization key against the certifications served with it. A member's
	 * Master key is encrypted to this key, so it is the most valuable key to substitute.
	 *
	 * A certification counts when its administrator's Master key signed it for this
	 * organization and this key, and that administrator's identity is the one pinned before
	 * (or is seen for the first time, and is pinned now). Throws KeyTrustError when no
	 * certification counts, including when none is served at all: a key that nobody
	 * certified is never used.
	 */
	checkOrgKey(
		orgId: string,
		orgPublicKeyArmor: string,
		certifications: OrgKeyCertification[]
	): Promise<CertifiedOrgKey>;
	/**
	 * The Mail keys an address had before its current one, for checking a signature on older
	 * mail. Only keys that the person's identity vouches for are returned (armored public
	 * keys). Empty when there are none or when the identity cannot be confirmed; never throws.
	 * These keys must not be encrypted to.
	 */
	previousMailKeys(email: string): Promise<string[]>;
	/**
	 * Check the served key of a shared or personal mailbox before mail is encrypted to it.
	 * Nobody owns a mailbox address the way a person owns theirs, so its organization vouches
	 * for the key, and administrators vouch for the organization key.
	 *
	 * Resolves `certified` when that whole chain verifies, and `uncertified` when nobody has
	 * vouched for the key (or for the organization key) and the address was never seen
	 * vouched for. Throws KeyTrustError when a statement does not verify, when the address was
	 * vouched for before and is not now, or when another organization now claims it.
	 */
	checkMailboxKey(
		address: string,
		publicKeyArmor: string,
		statement: MailboxKeyStatement
	): Promise<'certified' | 'uncertified'>;
	/**
	 * Check the current key of a shared resource that a member holds, before anything is
	 * encrypted to it. The member received the private key from the server, and a server can
	 * wrap a key of its own to every member. So the key must be the one the organization
	 * signed for: `publicKeyArmor` is the public half of the private key the caller decrypted.
	 *
	 * Unlike `checkMailboxKey` there is no "uncertified": a key with no statement, a statement
	 * that does not verify, an organization key that no administrator certified, and a key
	 * older than the newest one seen for this resource are all refused with KeyTrustError.
	 */
	checkResourceKey(
		resource: ResourceKeyRef,
		publicKeyArmor: string,
		statement: MailboxKeyStatement
	): Promise<void>;
	/**
	 * The keys a mailbox had before its current one, of those the server gives, that its
	 * organization vouches for. For checking a signature on older mail from the mailbox, never
	 * for encrypting. A key is returned only when its statement, or the statements that lead
	 * to it, verify against an organization key that an administrator certified; any other
	 * key is left out. Empty when nothing can be confirmed, and always empty for an address
	 * that this browser knows as a person, or does not know as a mailbox of that organization
	 * (`checkMailboxKey` saw its current key vouched for).
	 */
	previousMailboxKeys(address: string, history: MailboxKeyHistory): Promise<string[]>;
	/** The owner this browser remembers for an organization, or null. */
	rememberedOrgOwner(orgId: string): OrgOwnerIdentity | null;
	/**
	 * Check the ownership key that a server shows for an organization, before an organization
	 * key is encrypted to it. A server that could name an ownership key of its own would get
	 * the next organization key.
	 *
	 * The key is accepted when it is of the accepted kind, and the Master key of the owner
	 * named with it signed a statement for it (purpose `org-ownership-key`, this
	 * organization, this key). The owner's Master key is looked up and pinned as for any
	 * other person; `self` is the account that is signed in, whose own key is in hand and is
	 * not looked up. The first check that passes remembers the owner. From then on another
	 * owner address, or another Master key for the owner, is a change of owner, and
	 * `ownerChangeAccepted` decides.
	 *
	 * Returns the fingerprint of the ownership key. Throws OwnershipKeyError for every
	 * refusal, and passes on a failed read of the owner's identity.
	 */
	checkOwnershipKey(
		orgId: string,
		served: ServedOwnershipKey,
		self?: { address: string; masterPublicKey: openpgp.Key } | null
	): Promise<{ fingerprint: string }>;
}

function normalize(email: string): string {
	return email.trim().toLowerCase();
}

function fromBase64(b64: string): Uint8Array {
	const binary = atob(b64);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

/**
 * For an app that only checks organization keys and never asks about a person's keys (the
 * join page, the system-admin console): nobody has published anything, as far as it knows.
 */
export async function nothingPublished(): Promise<PublishedKeys | null> {
	return null;
}

export function createKeyTrust(deps: KeyTrustDeps): KeyTrust {
	function knownMailbox(address: string): boolean {
		try {
			return !!deps.storage()?.getItem(MAILBOX_CERTIFIED_PREFIX + normalize(address));
		} catch {
			// No storage: nothing is remembered.
			return false;
		}
	}
	function pinnedIdentity(email: string): string | null {
		try {
			const raw = deps.storage()?.getItem(PIN_PREFIX + normalize(email));
			if (!raw) return null;
			const pin = JSON.parse(raw) as { fingerprint?: unknown };
			return typeof pin.fingerprint === 'string' && pin.fingerprint ? pin.fingerprint : null;
		} catch {
			// No storage, or a damaged entry: nothing is pinned.
			return null;
		}
	}

	function pin(email: string, fingerprint: string): void {
		try {
			deps
				.storage()
				?.setItem(
					PIN_PREFIX + normalize(email),
					JSON.stringify({ fingerprint, since: new Date().toISOString() })
				);
		} catch {
			// Without storage the check still runs for this key; it just cannot remember.
		}
	}

	async function check(
		email: string,
		purposes: { purpose: CertPurpose; ref: string }[],
		publicKeyArmor: string
	): Promise<void> {
		const peer = normalize(email);
		const pinned = pinnedIdentity(peer);
		const published = await deps.fetchPublished(peer);

		if (!published) {
			if (pinned) {
				throw new KeyTrustError(
					peer,
					`The key of ${peer} can no longer be verified: its certification is missing. It was not used.`
				);
			}
			// Every account publishes its identity when it is made. A key with no published
			// identity behind it is one that only the server vouches for.
			throw new KeyTrustError(peer, `${peer} has not certified this key. It was not used.`);
		}
		let master: openpgp.Key;
		try {
			const { readKey } = await import('openpgp');
			master = await readKey({ armoredKey: published.master_public_key });
		} catch {
			throw new KeyTrustError(
				peer,
				`The identity key of ${peer} cannot be read. Their key was not used.`
			);
		}
		const fingerprint = master.getFingerprint().toLowerCase();
		if (pinned && pinned !== fingerprint) {
			throw new KeyTrustError(
				peer,
				`The identity key of ${peer} has changed since you last used it. Their key was not used. Ask them, outside Faral, whether they replaced it.`,
				'identity-changed',
				fingerprint
			);
		}

		const account = normalize(published.user_id || peer);
		let found = false;
		let failure = '';
		for (const want of purposes) {
			// A Content key belongs to the account that was asked for. A Mail key is asked for
			// by address, which may be an alias: the account behind it is whoever the published
			// set names, and the statement must name that account and this address. The pin is
			// per address, so the account behind an address cannot change unnoticed either.
			if (want.purpose === CERT_PURPOSE.contentKey && account !== peer) {
				failure = 'the identity served belongs to another account';
				continue;
			}
			const owner = want.purpose === CERT_PURPOSE.mailKey ? account : peer;
			const ref = want.purpose === CERT_PURPOSE.mailKey ? normalize(want.ref) : '';
			const entry = published.certifications.find(
				(c) => c.purpose === want.purpose && c.ref === ref
			);
			if (!entry) continue;
			found = true;
			// A Content key is post-quantum and nothing else: a version 6 key whose only
			// encryption subkey is ML-KEM. Another kind is refused whatever statement comes
			// with it. A Mail key is the kind outside PGP software reads, so the same key may
			// still pass as the Mail key of this address.
			if (want.purpose === CERT_PURPOSE.contentKey && !(await isFaralOnlyKey(publicKeyArmor))) {
				failure = 'it is of a kind that Faral does not accept';
				continue;
			}
			let vouching: { fingerprint: string; created: number };
			try {
				vouching = await verifyCertification(fromBase64(entry.certification), master, {
					owner,
					purpose: want.purpose,
					ref,
					publicKeyArmor
				});
			} catch (err) {
				failure =
					err instanceof CertificationError
						? err.message
						: 'the certification could not be checked';
				continue;
			}
			// The statement holds. One more thing it cannot tell for a Mail key: whether this is
			// the current form of the key (keepPostQuantumSubkey throws when it is an older one).
			if (want.purpose === CERT_PURPOSE.mailKey) {
				await keepPostQuantumSubkey(peer, publicKeyArmor);
				// A Mail key can be replaced: an older key of this address is not used again.
				keepNewest(peer, vouching.fingerprint, vouching.created);
			}
			if (!pinned) pin(peer, fingerprint);
			return;
		}

		if (!found && !failure) {
			throw new KeyTrustError(peer, `${peer} has not certified this key. It was not used.`);
		}
		if (failure === 'the identity served belongs to another account' && !found) {
			throw new KeyTrustError(
				peer,
				`The identity served for ${peer} belongs to another account. Their key was not used.`
			);
		}
		throw new KeyTrustError(
			peer,
			`The key served for ${peer} is not the one they certified (${failure}). It was not used.`
		);
	}

	/**
	 * A statement vouches for a key's primary key. Its encryption subkeys are not covered, so
	 * a server could hand out an older public key of the same address, without the ML-KEM
	 * subkey. A Mail key, of a person or of a mailbox, keeps a classical subkey, so the form to
	 * keep is "has the ML-KEM subkey": without it, a Faral sender would encrypt
	 * to the classical subkey only.
	 */
	async function keepPostQuantumSubkey(address: string, publicKeyArmor: string): Promise<void> {
		const { hasPostQuantumSubkey } = await import('./post-quantum.js');
		await keepForm(
			MAIL_POST_QUANTUM_PREFIX + address,
			await hasPostQuantumSubkey(publicKeyArmor),
			address
		);
	}

	/**
	 * Remember the key that was accepted for an address and when its statement was made, and
	 * refuse a different key whose statement is older: the key the address had before.
	 */
	function keepNewest(address: string, fingerprint: string, created: number): void {
		const marker = NEWEST_KEY_PREFIX + address;
		let seen: { fingerprint: string; created: number } | null = null;
		try {
			const raw = deps.storage()?.getItem(marker);
			const parsed = raw ? JSON.parse(raw) : null;
			if (parsed && typeof parsed.fingerprint === 'string' && typeof parsed.created === 'number')
				seen = parsed;
		} catch {
			// No storage, or something unreadable in it: nothing is remembered.
		}
		if (
			seen &&
			seen.fingerprint !== fingerprint &&
			created < seen.created - NEWEST_KEY_TOLERANCE_SECONDS
		) {
			throw new KeyTrustError(
				address,
				`The key served for ${address} is an older key of theirs. It was not used.`
			);
		}
		if (seen && seen.fingerprint === fingerprint && created <= seen.created) return;
		try {
			deps
				.storage()
				?.setItem(
					marker,
					JSON.stringify({ fingerprint, created: Math.max(created, seen?.created ?? 0) })
				);
		} catch {
			// Cannot remember; this key was checked.
		}
	}

	/** Remember that a key was seen in its current form; refuse an older form afterwards. */
	async function keepForm(marker: string, current: boolean, peer: string): Promise<void> {
		let seen = false;
		try {
			seen = deps.storage()?.getItem(marker) === '1';
		} catch {
			// No storage: nothing is remembered.
		}
		if (current) {
			if (!seen) {
				try {
					deps.storage()?.setItem(marker, '1');
				} catch {
					// Cannot remember; this key was checked.
				}
			}
			return;
		}
		if (seen) {
			throw new KeyTrustError(
				peer,
				`The key served for ${peer} is an older, weaker form of their key. It was not used.`
			);
		}
	}

	/**
	 * Check an organization key before anything is encrypted to it. A key that nobody has
	 * certified is refused: the server could have made it, and what is encrypted to an
	 * organization key (a member's Master key and root secret, the key of a shared resource)
	 * is then the server's to read.
	 */
	async function checkOrgKey(
		orgId: string,
		orgPublicKeyArmor: string,
		certifications: OrgKeyCertification[]
	): Promise<CertifiedOrgKey> {
		const check = await orgKeyStatus(orgId, orgPublicKeyArmor, certifications);
		if (check.status !== 'certified') {
			throw new KeyTrustError(
				orgId.trim().toLowerCase(),
				'No administrator has certified the organization key that was served. It was not used. Ask an administrator, outside Faral, to confirm the organization key.',
				'org-unverifiable'
			);
		}
		return check;
	}

	/** What is known about an organization key. `uncertified` is for callers that then refuse or do not rely on it. */
	async function orgKeyStatus(
		orgId: string,
		orgPublicKeyArmor: string,
		certifications: OrgKeyCertification[]
	): Promise<OrgKeyCheck> {
		const org = orgId.trim().toLowerCase();
		const marker = ORG_CERTIFIED_PREFIX + org;
		let seenCertified = false;
		try {
			seenCertified = deps.storage()?.getItem(marker) === '1';
		} catch {
			// No storage: nothing is remembered.
		}

		// An organization key is post-quantum and nothing else. An older kind is refused,
		// whoever vouches for it.
		if (!(await isFaralOnlyKey(orgPublicKeyArmor))) {
			throw new KeyTrustError(
				org,
				'The organization key is of a kind that Faral does not accept. It was not used.',
				'org-unverifiable'
			);
		}

		if (certifications.length === 0) {
			if (seenCertified) {
				throw new KeyTrustError(
					org,
					'The organization key can no longer be verified: its certification is missing. It was not used.',
					'org-unverifiable'
				);
			}
			return { status: 'uncertified' };
		}

		const { readKey } = await import('openpgp');
		const valid: { email: string; fingerprint: string }[] = [];
		for (const c of certifications) {
			const admin = normalize(c.certified_by);
			try {
				const master = await readKey({ armoredKey: c.master_public_key });
				const fingerprint = master.getFingerprint().toLowerCase();
				const pinned = pinnedIdentity(admin);
				if (pinned && pinned !== fingerprint) continue; // not the administrator we know
				await verifyCertification(fromBase64(c.certification), master, {
					owner: admin,
					purpose: CERT_PURPOSE.orgKey,
					ref: org,
					publicKeyArmor: orgPublicKeyArmor
				});
				valid.push({ email: admin, fingerprint });
			} catch {
				// Unreadable, or not a statement by this administrator about this key.
			}
		}
		if (valid.length === 0) {
			throw new KeyTrustError(
				org,
				'The organization key that was served is not one an administrator you know has certified. It was not used. Ask an administrator, outside Faral, whether the key was replaced.',
				'org-unverifiable'
			);
		}
		for (const v of valid) {
			if (!pinnedIdentity(v.email)) pin(v.email, v.fingerprint);
		}
		try {
			deps.storage()?.setItem(marker, '1');
		} catch {
			// Cannot remember; the check itself still ran.
		}
		return { status: 'certified', by: valid.map((v) => v.email) };
	}

	function rememberedOrgOwner(orgId: string): OrgOwnerIdentity | null {
		try {
			const raw = deps.storage()?.getItem(ORG_OWNER_PREFIX + normalize(orgId));
			if (!raw) return null;
			const held = JSON.parse(raw) as { address?: unknown; fingerprint?: unknown };
			return typeof held.address === 'string' &&
				held.address &&
				typeof held.fingerprint === 'string' &&
				held.fingerprint
				? { address: normalize(held.address), fingerprint: held.fingerprint.toLowerCase() }
				: null;
		} catch {
			// No storage, or a damaged entry: no owner is remembered.
			return null;
		}
	}

	async function checkOwnershipKey(
		orgId: string,
		served: ServedOwnershipKey,
		self?: { address: string; masterPublicKey: openpgp.Key } | null
	): Promise<{ fingerprint: string }> {
		const org = normalize(orgId);
		const owner = normalize(served?.created_by ?? '');
		if (!org || !owner || !served.public_key || !served.statement) {
			throw new OwnershipKeyError('The ownership key was served without its owner or statement.');
		}
		if (!(await isFaralOnlyKey(served.public_key).catch(() => false))) {
			throw new OwnershipKeyError('The ownership key is of a kind that Faral does not accept.');
		}

		// The owner's Master key: the one in hand for the account that is signed in, and the
		// published one, checked against its pin, for anybody else.
		let master: openpgp.Key | null;
		if (self && normalize(self.address) === owner) {
			master = self.masterPublicKey;
		} else {
			try {
				master = await identityOf(owner);
			} catch (err) {
				if (err instanceof KeyTrustError) {
					throw new OwnershipKeyError(`The identity of the owner was refused: ${err.detail}`);
				}
				throw err;
			}
		}
		if (!master) {
			throw new OwnershipKeyError(
				`${owner} has published no identity to check the statement with.`
			);
		}
		const presented = { address: owner, fingerprint: master.getFingerprint().toLowerCase() };

		const remembered = rememberedOrgOwner(org);
		if (
			remembered &&
			(remembered.address !== presented.address ||
				remembered.fingerprint !== presented.fingerprint) &&
			!ownerChangeAccepted(remembered, presented)
		) {
			throw new OwnershipKeyError(
				`The owner of this organization was ${remembered.address}. The server now names ${presented.address} with another identity, without a statement of the transfer.`
			);
		}

		let fingerprint: string;
		try {
			const statement = await verifyCertification(fromBase64(served.statement), master, {
				owner,
				purpose: CERT_PURPOSE.orgOwnershipKey,
				ref: org,
				publicKeyArmor: served.public_key
			});
			fingerprint = statement.fingerprint;
		} catch (err) {
			throw new OwnershipKeyError(
				err instanceof CertificationError
					? `The ownership statement was refused: ${err.message}.`
					: 'The ownership statement cannot be read.'
			);
		}

		if (!remembered) {
			try {
				deps
					.storage()
					?.setItem(
						ORG_OWNER_PREFIX + org,
						JSON.stringify({ ...presented, since: new Date().toISOString() })
					);
			} catch {
				// Cannot remember the owner; the check itself still ran.
			}
		}
		return { fingerprint };
	}

	async function identityOf(email: string): Promise<openpgp.Key | null> {
		const peer = normalize(email);
		const pinned = pinnedIdentity(peer);
		const published = await deps.fetchPublished(peer);
		if (!published) {
			if (pinned) {
				throw new KeyTrustError(
					peer,
					`The identity key of ${peer} can no longer be found. Nothing they signed can be verified.`
				);
			}
			return null;
		}
		let master: openpgp.Key;
		try {
			const { readKey } = await import('openpgp');
			master = await readKey({ armoredKey: published.master_public_key });
		} catch {
			throw new KeyTrustError(peer, `The identity key of ${peer} cannot be read.`);
		}
		const fingerprint = master.getFingerprint().toLowerCase();
		if (pinned && pinned !== fingerprint) {
			throw new KeyTrustError(
				peer,
				`The identity key of ${peer} has changed since you last used it. Ask them, outside Faral, whether they replaced it.`,
				'identity-changed',
				fingerprint
			);
		}
		if (!pinned) pin(peer, fingerprint);
		return master;
	}

	/**
	 * Verify the organization's statement about a resource key, and the succession after it,
	 * for `publicKeyArmor`. Returns the statement about that key. Throws when any step fails.
	 *
	 * The organization vouches for the key itself, or, when the mailbox's owner replaced the
	 * key since, for the first key of the chain. Every key of the chain vouches for the next,
	 * in the organization's words, and the last for `publicKeyArmor`.
	 */
	async function verifyResourceStatement(
		statement: MailboxKeyStatement,
		about: {
			owner: string;
			purpose: typeof CERT_PURPOSE.resourceKey | typeof CERT_PURPOSE.calendarKey;
			ref: string;
		},
		publicKeyArmor: string
	): Promise<{ fingerprint: string; created: number }> {
		const { readKey } = await import('openpgp');
		if (!statement.certification || !statement.org_public_key)
			throw new CertificationError('there is no certification');
		const links = statement.chain ?? [];
		if (links.length > MAX_MAILBOX_KEY_CHAIN)
			throw new CertificationError('the key was replaced too many times to check');
		let vouching = await verifyCertification(
			fromBase64(statement.certification),
			await readKey({ armoredKey: statement.org_public_key }),
			{
				...about,
				publicKeyArmor: links[0]?.public_key ?? publicKeyArmor
			}
		);
		for (let i = 0; i < links.length; i++) {
			// A link is signed by the mailbox key it replaces, and a mailbox key signs with
			// Ed25519 (outside PGP software must read it). The chain starts at a statement of
			// the organization key, which is post-quantum.
			vouching = await verifyCertification(
				fromBase64(links[i].certification),
				await readKey({ armoredKey: links[i].public_key }),
				{ ...about, publicKeyArmor: links[i + 1]?.public_key ?? publicKeyArmor },
				{ mailKeySigner: true }
			);
		}
		return vouching;
	}

	async function checkResourceKey(
		resource: ResourceKeyRef,
		publicKeyArmor: string,
		statement: MailboxKeyStatement
	): Promise<void> {
		const org = normalize(statement.org_id ?? '');
		const mailbox = resource.kind === 'mailbox';
		const ref = normalize(mailbox ? resource.address : resource.resourceId);
		const name = mailbox ? `the mailbox ${ref}` : 'this shared calendar';
		// What the error is about, for the notice the user sees. Never a secret.
		const subject = mailbox ? ref : `calendar:${ref}`;
		const refuse = (detail: string) => new KeyTrustError(subject, detail, 'unverifiable');
		const fix = 'It was not used. An administrator must replace the key.';

		if (!org || !ref) throw refuse(`The key of ${name} could not be checked. ${fix}`);
		if (!statement.certification || !statement.org_public_key) {
			throw refuse(`The key of ${name} is not signed by your organization. ${fix}`);
		}
		// The organization key first: a statement signed with a key that no administrator
		// certified proves nothing, because the server could have made both.
		try {
			await checkOrgKey(org, statement.org_public_key, statement.org_key_certifications ?? []);
		} catch (err) {
			throw refuse(
				`The organization key behind ${name} could not be verified (${err instanceof KeyTrustError ? err.detail : 'check failed'}). The key was not used.`
			);
		}
		let vouching: { fingerprint: string; created: number };
		try {
			vouching = await verifyResourceStatement(
				statement,
				{ owner: org, purpose: mailbox ? CERT_PURPOSE.resourceKey : CERT_PURPOSE.calendarKey, ref },
				publicKeyArmor
			);
		} catch (err) {
			const why =
				err instanceof CertificationError ? err.message : 'the certification could not be checked';
			throw refuse(
				`The key served for ${name} is not the one your organization certified (${why}). ${fix}`
			);
		}
		// The newest key is the one content is encrypted to. A key that was replaced is not
		// taken as the current one again. A mailbox shares this memory with the check a
		// sender runs, which is about the same key.
		keepNewest(subject, vouching.fingerprint, vouching.created);
	}

	async function checkMailboxKey(
		address: string,
		publicKeyArmor: string,
		statement: MailboxKeyStatement
	): Promise<'certified' | 'uncertified'> {
		const mailbox = normalize(address);
		const org = normalize(statement.org_id ?? '');
		const marker = MAILBOX_CERTIFIED_PREFIX + mailbox;
		let seenOrg: string | null = null;
		try {
			seenOrg = deps.storage()?.getItem(marker) ?? null;
		} catch {
			// No storage: nothing is remembered.
		}
		const refuse = (detail: string) => new KeyTrustError(mailbox, detail, 'unverifiable');

		if (seenOrg && seenOrg !== org) {
			throw refuse(
				`The mailbox ${mailbox} was vouched for by another organization before. Its key was not used.`
			);
		}
		if (!statement.certification || !statement.org_public_key) {
			if (seenOrg)
				throw refuse(
					`The key of the mailbox ${mailbox} can no longer be verified: its certification is missing. It was not used.`
				);
			return 'uncertified';
		}

		// The organization key first: it is what the statement is checked with.
		let orgCheck: OrgKeyCheck;
		try {
			orgCheck = await orgKeyStatus(
				org,
				statement.org_public_key,
				statement.org_key_certifications ?? []
			);
		} catch (err) {
			throw refuse(
				`The organization key behind the mailbox ${mailbox} could not be verified (${err instanceof KeyTrustError ? err.detail : 'check failed'}). The mailbox key was not used.`
			);
		}
		let vouching: { fingerprint: string; created: number };
		try {
			vouching = await verifyResourceStatement(
				statement,
				{ owner: org, purpose: CERT_PURPOSE.resourceKey, ref: mailbox },
				publicKeyArmor
			);
		} catch (err) {
			const why =
				err instanceof CertificationError ? err.message : 'the certification could not be checked';
			throw refuse(
				`The key served for the mailbox ${mailbox} is not the one its organization certified (${why}). It was not used.`
			);
		}
		// A statement signed by an organization key that nobody vouches for proves little: the
		// server could have made both. It is accepted, but not remembered as vouched for.
		if (orgCheck.status !== 'certified') return 'uncertified';
		// The statement covers the primary key only: keep the form with the ML-KEM subkey.
		await keepPostQuantumSubkey(mailbox, publicKeyArmor);
		// A mailbox key is replaced at a member change, a rotation, or by its owner: an older
		// key of this mailbox is not used again. `vouching` is the statement about the served key.
		keepNewest(mailbox, vouching.fingerprint, vouching.created);
		try {
			deps.storage()?.setItem(marker, org);
		} catch {
			// Cannot remember; the check itself ran.
		}
		return 'certified';
	}

	async function previousMailboxKeys(
		address: string,
		history: MailboxKeyHistory
	): Promise<string[]> {
		const mailbox = normalize(address);
		const org = normalize(history.org_id ?? '');
		const previous = history.previous_keys ?? [];
		if (!org || !history.org_public_key || previous.length === 0) return [];
		// A person stays a person. The server names the organization and the administrators
		// in this answer, so for an address this browser knows as a person it could make all
		// of them, with a key of its own as "a key the mailbox had before", and a forged mail
		// from that person would show a confirmed signature.
		if (pinnedIdentity(mailbox) !== null) return [];
		// The same holds for an address this browser never saw as a mailbox. The check of a
		// current mailbox key leaves a mark with the organization that vouched for it
		// (`checkMailboxKey`); only that organization's statements count here.
		let seenOrg: string | null = null;
		try {
			seenOrg = deps.storage()?.getItem(MAILBOX_CERTIFIED_PREFIX + mailbox) ?? null;
		} catch {
			// No storage: nothing is remembered, so nothing can be confirmed.
		}
		if (seenOrg !== org) return [];
		try {
			// A statement by an organization key that nobody vouches for proves nothing: the
			// server could have made both.
			const orgCheck = await orgKeyStatus(
				org,
				history.org_public_key,
				history.org_key_certifications ?? []
			);
			if (orgCheck.status !== 'certified') return [];
		} catch {
			return [];
		}
		const keys: string[] = [];
		for (const k of previous.slice(0, MAX_MAILBOX_KEY_CHAIN)) {
			try {
				await verifyResourceStatement(
					{
						org_id: org,
						certification: k.certification,
						chain: k.chain,
						org_public_key: history.org_public_key
					},
					{ owner: org, purpose: CERT_PURPOSE.resourceKey, ref: mailbox },
					k.public_key
				);
				// Nothing is remembered here: these keys check signatures, and the memory of
				// the newest key is about the key that content is encrypted to.
				keys.push(k.public_key);
			} catch {
				// Not a key the organization vouches for: it checks nothing.
			}
		}
		return keys;
	}

	async function previousMailKeys(email: string): Promise<string[]> {
		const peer = normalize(email);
		try {
			const master = await identityOf(peer);
			const published = master ? await deps.fetchPublished(peer) : null;
			if (!master || !published) return [];
			const account = normalize(published.user_id || peer);
			const keys: string[] = [];
			for (const k of published.previous_mail_keys ?? []) {
				if (normalize(k.ref) !== peer) continue;
				// A replaced key has one of two statements: the one made for it as a replaced
				// key, or the one it had while it was the current key, which moved with it.
				let vouched = false;
				for (const purpose of [CERT_PURPOSE.retiredMailKey, CERT_PURPOSE.mailKey]) {
					try {
						await verifyCertification(fromBase64(k.certification), master, {
							owner: account,
							purpose,
							ref: peer,
							publicKeyArmor: k.public_key_armor
						});
						vouched = true;
						break;
					} catch {
						// Not this kind of statement; the other is tried.
					}
				}
				// Without a statement it is not a key this person vouches for: it checks nothing.
				if (vouched) keys.push(k.public_key_armor);
			}
			return keys;
		} catch {
			return [];
		}
	}

	function markChecked(email: string, fingerprint: string): void {
		const peer = normalize(email);
		const fp = fingerprint.toLowerCase();
		pin(peer, fp);
		try {
			deps.storage()?.setItem(CHECKED_PREFIX + peer, fp);
		} catch {
			// Cannot remember the comparison; the identity itself was remembered above if possible.
		}
	}

	function checkedIdentity(peer: string): string | null {
		try {
			return deps.storage()?.getItem(CHECKED_PREFIX + peer) || null;
		} catch {
			return null;
		}
	}

	async function peekIdentity(
		email: string
	): Promise<{ fingerprint: string; remembered: string | null; checked: boolean } | null> {
		const peer = normalize(email);
		const published = await deps.fetchPublished(peer);
		if (!published) return null;
		const { readKey } = await import('openpgp');
		const master = await readKey({ armoredKey: published.master_public_key });
		const fingerprint = master.getFingerprint().toLowerCase();
		return {
			fingerprint,
			remembered: pinnedIdentity(peer),
			checked: checkedIdentity(peer) === fingerprint
		};
	}

	return {
		pinnedIdentity,
		knownMailbox,
		peekIdentity,
		previousMailKeys,
		previousMailboxKeys,
		markChecked,
		checkMailboxKey,
		checkResourceKey,
		acceptIdentity: (email, fingerprint) => pin(normalize(email), fingerprint.toLowerCase()),
		identityOf,
		rememberedOrgOwner,
		checkOwnershipKey,
		checkOrgKey,
		checkPeerKey: (email, purpose, ref, publicKeyArmor) =>
			check(email, [{ purpose, ref }], publicKeyArmor),
		checkPeerWrappingKey: (email, publicKeyArmor) =>
			check(
				email,
				[
					{ purpose: CERT_PURPOSE.contentKey, ref: '' },
					{ purpose: CERT_PURPOSE.mailKey, ref: email }
				],
				publicKeyArmor
			)
	};
}

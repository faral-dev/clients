import { translate as faralTranslate } from '@faral/i18n';
import { getLocale, translate } from '@faral/i18n';
/**
 * Recipient key lookup and caching service.
 * Calls the backend /api/keys/lookup endpoint which checks local DB, external WKD, and HKP.
 */
import * as openpgp from 'openpgp';
import { api } from '$lib/api/client.js';
import { CERT_PURPOSE } from '@faral/keys/certify';
import type { MailboxKeyStatement } from '@faral/keys/trust';
import {
	checkMailboxKey,
	knownMailbox,
	checkPeerKey,
	KeyTrustError,
	pinnedIdentity,
	trustStoreReady
} from '$lib/kms/key-trust.js';
import { keyHasPostQuantumSubkey } from '@faral/keys/post-quantum';

export type RecipientKeyStatus =
	'verified' | 'warning' | 'portal' | 'blocked' | 'loading' | 'error';

export interface RecipientKeyInfo {
	email: string;
	status: RecipientKeyStatus;
	publicKey?: openpgp.Key;
	publicKeyArmor?: string;
	fingerprint?: string;
	reason?: string;
	/** For a blocked recipient that Faral could not confirm: the refusal, for the explanation. */
	trustError?: KeyTrustError;
	expiresAt?: Date;
	isRevoked?: boolean;
	isExpired?: boolean;
	expiresSoon?: boolean;
	/**
	 * The recipient's key has an ML-KEM subkey, so the message to them is post-quantum
	 * encrypted. Without it the message is ordinary PGP.
	 */
	postQuantum?: boolean;
}

const EXPIRY_WARN_DAYS = 30;

// Session-scoped key cache with TTL for non-verified results
const keyCache = new Map<string, RecipientKeyInfo>();
const keyCacheTime = new Map<string, number>();
const CACHE_TTL_MISS = 30_000; // 30s for "no key" results. A failed lookup is never cached.
const CACHE_TTL_HIT = 5 * 60_000; // 5min for verified/blocked keys

export function getCachedKey(email: string): RecipientKeyInfo | undefined {
	const lower = email.toLowerCase();
	const info = keyCache.get(lower);
	if (!info) return undefined;
	const ts = keyCacheTime.get(lower) ?? 0;
	const ttl = info.status === 'portal' || info.status === 'error' ? CACHE_TTL_MISS : CACHE_TTL_HIT;
	if (Date.now() - ts > ttl) {
		keyCache.delete(lower);
		keyCacheTime.delete(lower);
		return undefined;
	}
	return info;
}

export function clearKeyCache(): void {
	keyCache.clear();
	keyCacheTime.clear();
}

function cacheResult(email: string, info: RecipientKeyInfo): void {
	keyCache.set(email, info);
	keyCacheTime.set(email, Date.now());
}

/**
 * Look up PGP public keys for multiple recipients in parallel.
 */
export async function lookupRecipientKeys(
	emails: string[]
): Promise<Map<string, RecipientKeyInfo>> {
	const results = new Map<string, RecipientKeyInfo>();
	const lookups = emails.map(async (email) => {
		const info = await lookupRecipientKey(email);
		results.set(email.toLowerCase(), info);
	});
	await Promise.all(lookups);
	return results;
}

/**
 * The result when the server gives no key for an address. For an address that this browser
 * holds an identity for, that is a refusal: mail to "no key" leaves unencrypted, so a server
 * could make mail to a known person readable by answering that the key is gone. The same
 * holds for a mailbox whose key this browser saw vouched for by its organization.
 */
async function noKeyResult(lower: string, reason: string): Promise<RecipientKeyInfo> {
	await trustStoreReady();
	if (pinnedIdentity(lower) !== null || knownMailbox(lower)) {
		return {
			email: lower,
			status: 'blocked',
			reason: faralTranslate('keys.knownRecipientNoKey', { email: lower })
		};
	}
	return { email: lower, status: 'portal', reason };
}

/**
 * Look up a PGP public key for a single recipient.
 * Checks cache first, then calls the backend lookup endpoint.
 */
export async function lookupRecipientKey(email: string): Promise<RecipientKeyInfo> {
	const lower = email.toLowerCase();
	const cached = getCachedKey(lower);
	if (cached) return cached;

	let armor: string | null = null;
	let source = '';
	// Set when the address is a shared or personal mailbox: who vouches for its key.
	let mailbox: MailboxKeyStatement | null = null;

	try {
		const resp = await api.get<{
			publicKeyArmor: string;
			source: string;
			mailbox?: MailboxKeyStatement;
		}>(`/keys/lookup?email=${encodeURIComponent(lower)}`);
		armor = resp.publicKeyArmor || null;
		source = resp.source ?? '';
		mailbox = resp.mailbox ?? null;
	} catch (err: any) {
		if (err?.status === 404) {
			const info = await noKeyResult(lower, faralTranslate('helper.13fa9954f2467059'));
			cacheResult(lower, info);
			return info;
		}
		const info: RecipientKeyInfo = {
			email: lower,
			status: 'error',
			reason: faralTranslate('helper.bab3f737b3c8916a')
		};
		// Not cached: a failed lookup says nothing about the address, and the next try, by
		// the user or by the send, must reach the server.
		return info;
	}

	if (!armor) {
		const info = await noKeyResult(lower, faralTranslate('helper.45c8c8f3904e375c'));
		cacheResult(lower, info);
		return info;
	}

	// A key faral itself serves for one of its own users is checked against the identity that
	// user published (key-trust.ts). The check also runs for any address that was seen with a
	// published identity before, whatever source the server names now: otherwise a server
	// could avoid the check by calling its own key a WKD result.
	// A mailbox address has no person behind it: its organization vouches for its key instead.
	// An address that was seen as a person stays a person: the server cannot move it to the
	// mailbox check, which accepts a key with no statement, by adding a `mailbox` field.
	await trustStoreReady();
	const knownPerson = pinnedIdentity(lower) !== null;
	if (mailbox || source === 'local' || knownPerson) {
		try {
			if (mailbox && !knownPerson) {
				// A mailbox key that no organization vouches for could be a key that the
				// server made: with the `mailbox` field it could give one for any address.
				// What cannot be confirmed is refused.
				if ((await checkMailboxKey(lower, armor, mailbox)) !== 'certified') {
					const info: RecipientKeyInfo = {
						email: lower,
						status: 'blocked',
						reason: faralTranslate('keys.mailboxNotVouched', { email: lower })
					};
					cacheResult(lower, info);
					return info;
				}
			} else await checkPeerKey(lower, CERT_PURPOSE.mailKey, lower, armor);
		} catch (err) {
			const info: RecipientKeyInfo =
				err instanceof KeyTrustError
					? { email: lower, status: 'blocked', reason: err.message, trustError: err }
					: { email: lower, status: 'error', reason: `The key of ${lower} could not be checked` };
			// A refusal is remembered; a check that could not run is tried again next time.
			if (info.status !== 'error') cacheResult(lower, info);
			return info;
		}
	}

	const info = await validateRecipientKey(lower, armor, EXTERNAL_SOURCES.has(source));
	cacheResult(lower, info);
	return info;
}

/**
 * Sources outside faral. A key from WKD or HKP is published by a third party, so it must name the
 * address it was looked up for: a structurally valid key for another identity is not this
 * recipient's key. Local keys are not checked here: a shared mailbox key can carry a placeholder
 * user ID (`resource-crypto.ts`), and a local key is as trusted as the server that serves it.
 */
const EXTERNAL_SOURCES = new Set(['wkd', 'hkp']);

/** Whether any user ID on the key names this address (case-insensitive). */
function keyNamesAddress(key: openpgp.Key, email: string): boolean {
	return (key.users ?? []).some((u) => u.userID?.email?.toLowerCase() === email);
}

/**
 * Invalidate a cached key for a specific email (e.g., after user confirms a fingerprint change).
 */
export function invalidateCachedKey(email: string): void {
	keyCache.delete(email.toLowerCase());
}

async function validateRecipientKey(
	email: string,
	armor: string,
	mustNameAddress: boolean
): Promise<RecipientKeyInfo> {
	try {
		const key = await openpgp.readKey({ armoredKey: armor });
		const fingerprint = key.getFingerprint().toUpperCase();

		if (mustNameAddress && !keyNamesAddress(key, email)) {
			return {
				email,
				status: 'blocked',
				publicKeyArmor: armor,
				fingerprint,
				reason: faralTranslate('helper.af4a8a484649031e')
			};
		}

		// Check revocation
		const revocationSignatures = key.revocationSignatures;
		if (revocationSignatures && revocationSignatures.length > 0) {
			return {
				email,
				status: 'blocked',
				publicKeyArmor: armor,
				fingerprint,
				isRevoked: true,
				reason: faralTranslate('helper.367b710c2bfb972d')
			};
		}

		// Check expiry
		const expirationTime = await key.getExpirationTime();
		const now = new Date();
		let expiresAt: Date | undefined;
		let expiresSoon = false;

		if (expirationTime instanceof Date) {
			expiresAt = expirationTime;
			if (expirationTime <= now) {
				return {
					email,
					status: 'blocked',
					publicKeyArmor: armor,
					fingerprint,
					expiresAt,
					isExpired: true,
					reason: faralTranslate('helper.b90e7c123ef5c3de')
				};
			}
			const warnDate = new Date(now.getTime() + EXPIRY_WARN_DAYS * 86_400_000);
			if (expirationTime <= warnDate) {
				expiresSoon = true;
			}
		}

		// Key is valid
		if (expiresSoon) {
			return {
				email,
				status: 'warning',
				publicKey: key,
				postQuantum: keyHasPostQuantumSubkey(key),
				publicKeyArmor: armor,
				fingerprint,
				expiresAt,
				isExpired: false,
				expiresSoon: true,
				reason: expiresAt
					? translate('keys.expires', { date: expiresAt.toLocaleDateString(getLocale()) })
					: translate('keys.expires.soon')
			};
		}

		return {
			email,
			status: 'verified',
			publicKey: key,
			postQuantum: keyHasPostQuantumSubkey(key),
			publicKeyArmor: armor,
			fingerprint,
			expiresAt,
			isExpired: false,
			expiresSoon: false
		};
	} catch (err) {
		return {
			email,
			status: 'blocked',
			reason: translate('keys.invalid', {
				reason: err instanceof Error ? err.message : translate('keys.invalid.parseError')
			})
		};
	}
}

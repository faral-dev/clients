import { translate as faralTranslate } from '@faral/i18n';
/**
 * The security section of the settings page: checks on the password and authenticator-code
 * fields, the base64url conversion a WebAuthn ceremony needs, and the date a passkey shows.
 */
import { fromBase64Url, toBase64Url } from '$lib/vault/link-crypto.js';

/** Why the password change form cannot be sent, or null when it can. */
export function passwordChangeError(current: string, next: string, confirm: string): string | null {
	if (!current || !next) return faralTranslate('helper.e7396aa742a2de7f');
	if (next !== confirm) return faralTranslate('helper.fce59c2c91e22aee');
	if (next.length < 8) return faralTranslate('helper.3a03ff72e5b4656f');
	return null;
}

/** Whether a code from an authenticator app has the six characters the server expects. */
export function isTotpCode(code: string): boolean {
	return !!code && code.length === 6;
}

/** A base64url string from the server (a challenge, a user or credential id) as WebAuthn's buffer. */
export function base64urlToBuffer(b64url: string): ArrayBuffer {
	return fromBase64Url(b64url).buffer;
}

/** A WebAuthn buffer as base64url without padding, as the server reads it. */
export function bufferToBase64url(buffer: ArrayBuffer): string {
	return toBase64Url(new Uint8Array(buffer));
}

/** The day a passkey was added, in the user's locale, e.g. "Nov 14, 2026". */
export function formatDate(iso: string): string {
	return new Date(iso).toLocaleDateString(undefined, {
		year: 'numeric',
		month: 'short',
		day: 'numeric'
	});
}

/**
 * What a failed read of the escrow status means. Only "not found" says there is no escrow; any
 * other failure (the network, a server error) says nothing, and must not be shown as "an
 * administrator cannot recover this account".
 */
export function escrowStatusFromError(err: unknown): 'none' | 'unknown' {
	return (err as { status?: unknown } | null)?.status === 404 ? 'none' : 'unknown';
}

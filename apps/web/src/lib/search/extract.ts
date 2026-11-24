// Extract searchable plaintext from an email, decrypting PGP if needed.

import { vault } from '$lib/vault/vault.svelte.js';
import { authFetch } from '$lib/api/client.js';
import { attachmentDownloadPath } from '$lib/api/mail.js';
import type { PrivateKey } from 'openpgp';
import {
	isPGPEncrypted,
	decryptMessage,
	decryptBinaryMessage,
	detectPGPMIME,
	parseMIMEBody
} from '$lib/vault/openpgp.js';
import type { Email } from '$lib/api/types.js';
import type { MailSearchDoc } from './protocol.js';

/** Strip HTML tags to get plain text for indexing. */
function stripHtml(html: string): string {
	return html
		.replace(/<br\s*\/?>/gi, ' ')
		.replace(/<\/?(p|div|h[1-6]|li|tr|td|th|blockquote)[^>]*>/gi, ' ')
		.replace(/<[^>]+>/g, '')
		.replace(/&nbsp;/gi, ' ')
		.replace(/&amp;/gi, '&')
		.replace(/&lt;/gi, '<')
		.replace(/&gt;/gi, '>')
		.replace(/&quot;/gi, '"')
		.replace(/\s+/g, ' ')
		.trim();
}

/** Get the raw text body from an email's bodyValues. */
function getRawTextBody(email: Email): string {
	if (!email?.bodyValues || !email.textBody?.length) return '';
	const partId = email.textBody[0].partId;
	return email.bodyValues[partId]?.value ?? '';
}

/**
 * How an indexed body was obtained. A shared snapshot merges entries from several members, and
 * prefers one that holds the body (`plain`, `decrypted`) over one that could not (`failed`):
 * a member who lacks an old key version must not blank out a body another member indexed.
 */
export type BodyState = 'plain' | 'decrypted' | 'failed';

/**
 * Download and decrypt an email's PGP/MIME part and return the MIME text inside, or null when the
 * email has no such part or the download fails. Throws when it cannot be decrypted. No signature
 * check: callers that need to trust the sender use other evidence (the calendar processor uses
 * the server's DMARC result).
 */
export async function decryptPGPMIME(
	email: Email,
	source: MailSource,
	keys?: PrivateKey[]
): Promise<string | null> {
	const blobId = detectPGPMIME(email.attachments);
	if (!blobId) return null;
	const privateKey = keys ?? (await source.keys());
	if (privateKey.length === 0) return null;
	const encPart = email.attachments?.find((a) => a.blobId === blobId);
	const resp = await authFetch(
		attachmentDownloadPath(source.account, blobId, encPart?.name || 'encrypted.asc')
	);
	if (!resp.ok) return null;

	const rawBytes = new Uint8Array(await resp.arrayBuffer());
	const textContent = new TextDecoder().decode(rawBytes);
	const result = textContent.includes('-----BEGIN PGP MESSAGE-----')
		? await decryptMessage({ armoredMessage: textContent, privateKey, senderPublicKey: undefined })
		: await decryptBinaryMessage({
				binaryMessage: rawBytes,
				privateKey,
				senderPublicKey: undefined
			});
	return result.text;
}

/**
 * Extract searchable plaintext from an email.
 * Handles PGP/inline, PGP/MIME, and plaintext emails.
 * Returns empty text and `failed` if decryption fails (non-critical for search).
 */
async function extractBodyText(
	email: Email,
	source: MailSource
): Promise<{ text: string; state: BodyState }> {
	const failed = { text: '', state: 'failed' as const };
	const keys = await source.keys();
	if (keys.length === 0) return failed;

	const rawText = getRawTextBody(email);
	const pgpMimeBlobId = detectPGPMIME(email.attachments);

	// PGP/MIME: download and decrypt the encrypted MIME part
	if (pgpMimeBlobId) {
		try {
			const decrypted = await decryptPGPMIME(email, source, keys);
			if (decrypted === null) return failed;
			const mime = parseMIMEBody(decrypted);
			if (mime.text) return { text: mime.text, state: 'decrypted' };
			if (mime.html) return { text: stripHtml(mime.html), state: 'decrypted' };
			return { text: stripHtml(decrypted), state: 'decrypted' };
		} catch {
			return failed;
		}
	}

	// PGP/inline: decrypt the text body
	if (isPGPEncrypted(rawText)) {
		try {
			const result = await decryptMessage({
				armoredMessage: rawText,
				privateKey: keys,
				senderPublicKey: undefined
			});
			const trimmed = result.text.trim();
			if (trimmed.startsWith('<')) return { text: stripHtml(trimmed), state: 'decrypted' };
			return { text: trimmed, state: 'decrypted' };
		} catch {
			return failed;
		}
	}

	// Plaintext email (unlikely in this codebase, but handle gracefully)
	if (rawText) return { text: rawText, state: 'plain' };

	// HTML body fallback
	if (email.htmlBody?.length && email.bodyValues) {
		const partId = email.htmlBody[0].partId;
		const html = email.bodyValues[partId]?.value;
		if (html) return { text: stripHtml(html), state: 'plain' };
	}

	return { text: '', state: 'plain' };
}

/**
 * Convert an Email object into a MailSearchDoc for indexing.
 * Decrypts PGP content to extract searchable plaintext.
 */
// MAIL_BODY_INDEX_MAX caps how much of an email body is fed to the indexer.
// Past ~50 KB of text the marginal hit-rate is dwarfed by the storage cost
// of the inverted index after newsletters and quoted-reply threads.
const MAIL_BODY_INDEX_MAX = 50_000;

/**
 * Where an email comes from: the account its blobs are downloaded from, and the keys that
 * open it. The user's own mailbox uses their mail keys; any other mailbox uses that resource's
 * keys. Mixing them up indexes an empty body, or downloads from the wrong account.
 */
export interface MailSource {
	account: string | null;
	keys: () => Promise<PrivateKey[]>;
	/**
	 * A shared mailbox's resource keys with their versions, newest first. Its shared search
	 * snapshot is wrapped to the newest and opened with whichever version it names. Absent for
	 * the user's own mailbox, which has no shared snapshot.
	 */
	keyring?: () => Promise<VersionedKey[]>;
}

export interface VersionedKey {
	version: number;
	key: PrivateKey;
}

/** The user's own mailbox, opened with their own mail keys. */
export const OWN_MAILBOX: MailSource = {
	account: null,
	keys: async () => {
		await vault.ensureMailKey();
		return vault.mailPrivateKey ? vault.mailPrivateKeys : [];
	}
};

/** An indexed email and how its body was obtained. */
export interface MailIndexEntry {
	doc: MailSearchDoc;
	body: BodyState;
}

export async function emailToSearchEntry(
	email: Email,
	source: MailSource = OWN_MAILBOX
): Promise<MailIndexEntry> {
	let extracted: { text: string; state: BodyState } = { text: '', state: 'failed' };
	try {
		extracted = await extractBodyText(email, source);
	} catch {
		// Decryption failure is non-critical — index with empty body
	}

	return {
		doc: {
			id: email.id,
			subject: email.subject || '',
			from: (email.from || []).map((a) => `${a.name} ${a.email}`).join(' '),
			to: (email.to || []).map((a) => `${a.name} ${a.email}`).join(' '),
			body: extracted.text.slice(0, MAIL_BODY_INDEX_MAX)
		},
		body: extracted.state
	};
}

export async function emailToSearchDoc(
	email: Email,
	source: MailSource = OWN_MAILBOX
): Promise<MailSearchDoc> {
	return (await emailToSearchEntry(email, source)).doc;
}

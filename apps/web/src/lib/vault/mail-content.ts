import type { PrivateKey } from 'openpgp';
import {
	decryptMessage,
	decryptBinaryMessage,
	parseMIMEBody,
	looksLikeMIMEMessage
} from './openpgp.js';
import { plainTextToHTML } from '$lib/utils/sanitize.js';

/** Fast-path content and signature state, before optional sender-key discovery. */
export async function decryptMailContent(
	rawText: string,
	pgpMimeBytes: Uint8Array | undefined,
	mailKeys: PrivateKey[]
) {
	let bodyHtml: string;
	let signatureValid: boolean | null = null;
	let signerFingerprint: string | undefined;
	let hasPGPSignature = false;
	let decryptedAttachments: { name: string; type: string; size: number; data: Uint8Array }[] = [];

	if (pgpMimeBytes) {
		// Decrypt without sender key first — fast path
		let result: { text: string; signatureValid: boolean | null; signerFingerprint?: string };
		const rawBytes = pgpMimeBytes;
		const textContent = new TextDecoder().decode(rawBytes);

		if (textContent.includes('-----BEGIN PGP MESSAGE-----')) {
			result = await decryptMessage({
				armoredMessage: textContent,
				privateKey: mailKeys,
				senderPublicKey: undefined
			});
		} else {
			result = await decryptBinaryMessage({
				binaryMessage: rawBytes,
				privateKey: mailKeys,
				senderPublicKey: undefined
			});
		}
		// signatureValid=false means signatures exist but weren't verified (no key provided)
		signatureValid = result.signatureValid;
		hasPGPSignature = result.signatureValid === false;
		signerFingerprint = result.signerFingerprint;

		// Parse the decrypted MIME entity
		const mime = parseMIMEBody(result.text);
		decryptedAttachments = mime.attachments;
		if (mime.html) {
			bodyHtml = mime.html;
		} else if (mime.text) {
			bodyHtml = plainTextToHTML(mime.text);
		} else {
			bodyHtml = plainTextToHTML(result.text);
		}
	} else {
		// PGP/inline: decrypt the text body without sender key
		const result = await decryptMessage({
			armoredMessage: rawText,
			privateKey: mailKeys,
			senderPublicKey: undefined
		});
		signatureValid = result.signatureValid;
		hasPGPSignature = result.signatureValid === false;
		signerFingerprint = result.signerFingerprint;

		const trimmed = result.text.trim();

		// Stalwart's encryption-at-rest wraps the full RFC-2822 message
		// (headers + multipart envelope + parts) inside a single inline
		// PGP blob, so the decrypted output is itself a MIME message
		// rather than a body. Detect and re-parse — extracting the
		// text/html part — before falling back to verbatim rendering.
		if (looksLikeMIMEMessage(trimmed)) {
			const mime = parseMIMEBody(result.text);
			decryptedAttachments = mime.attachments;
			if (mime.html) {
				bodyHtml = mime.html;
			} else if (mime.text) {
				bodyHtml = plainTextToHTML(mime.text);
			} else {
				bodyHtml = plainTextToHTML(result.text);
			}
		} else if (
			trimmed.startsWith('<') &&
			(trimmed.startsWith('<!') ||
				trimmed.startsWith('<html') ||
				trimmed.startsWith('<p') ||
				trimmed.startsWith('<div'))
		) {
			bodyHtml = trimmed;
		} else {
			try {
				const parsed = JSON.parse(result.text);
				bodyHtml = parsed.html ? parsed.html : plainTextToHTML(parsed.text || result.text);
			} catch {
				bodyHtml = plainTextToHTML(result.text);
			}
		}
	}

	return {
		html: bodyHtml,
		signatureValid,
		signerFingerprint,
		attachments: decryptedAttachments,
		hasPGPSignature
	};
}

import * as openpgp from 'openpgp';
import { postQuantumEncryptionKeyIDs } from '@faral/keys/post-quantum';

export async function generateKeyPair(
	name: string,
	email: string
): Promise<{ publicKeyArmor: string; privateKeyArmor: string; fingerprint: string }> {
	const { privateKey, publicKey } = await openpgp.generateKey({
		// type:'ecc' + curve:'curve25519Legacy' generates v4 keys (EdDSA + ECDH)
		// compatible with Proton and WKD validators. type:'curve25519' alone
		// generates v6 keys (RFC 9580) which most clients don't support yet.
		type: 'ecc',
		curve: 'curve25519Legacy',
		userIDs: [{ name, email }],
		format: 'armored'
	});

	const pubKey = await openpgp.readKey({ armoredKey: publicKey });
	const fingerprint = pubKey.getFingerprint().toUpperCase();

	return {
		publicKeyArmor: publicKey,
		privateKeyArmor: privateKey,
		fingerprint
	};
}

export async function readPrivateKey(armor: string): Promise<openpgp.PrivateKey> {
	return openpgp.readPrivateKey({ armoredKey: armor });
}

export async function readPublicKey(armor: string): Promise<openpgp.Key> {
	return openpgp.readKey({ armoredKey: armor });
}

export function isPGPEncrypted(content: string): boolean {
	return content.includes('-----BEGIN PGP MESSAGE-----');
}

/**
 * Sign-then-encrypt a message for PGP recipients.
 * All recipient public keys + sender's own public key should be in encryptionKeys.
 */
export async function encryptMessage(opts: {
	text: string;
	signingKey: openpgp.PrivateKey;
	encryptionKeys: openpgp.Key[];
}): Promise<string> {
	const message = await openpgp.createMessage({ text: opts.text });
	return (await openpgp.encrypt({
		message,
		encryptionKeys: opts.encryptionKeys,
		// One ML-KEM recipient packet for a key that has the subkey; a key without it gets a
		// classical one (docs/designs/post-quantum-mail.md).
		encryptionKeyIDs: postQuantumEncryptionKeyIDs(opts.encryptionKeys),
		signingKeys: opts.signingKey,
		format: 'armored'
	})) as string;
}

/**
 * Encrypt a message with a passphrase (symmetric) for portal recipients.
 * Signs with sender's private key.
 */
export async function encryptMessageSymmetric(opts: {
	text: string;
	signingKey: openpgp.PrivateKey;
	passphrase: string;
}): Promise<string> {
	const message = await openpgp.createMessage({ text: opts.text });
	return (await openpgp.encrypt({
		message,
		passwords: [opts.passphrase],
		signingKeys: opts.signingKey,
		format: 'armored'
	})) as string;
}

/**
 * Decrypt a PGP message with recipient's private key.
 * Optionally verifies the sender's signature.
 */
export async function decryptMessage(opts: {
	armoredMessage: string;
	/** One key, or every key the account holds — openpgp picks the one the message names. */
	privateKey: openpgp.PrivateKey | openpgp.PrivateKey[];
	/** The sender's key, or several when a signature may be from a key they have since replaced. */
	senderPublicKey?: openpgp.Key | openpgp.Key[];
}): Promise<{ text: string; signatureValid: boolean | null; signerFingerprint?: string }> {
	const message = await openpgp.readMessage({ armoredMessage: opts.armoredMessage });
	const result = await openpgp.decrypt({
		message,
		decryptionKeys: opts.privateKey,
		verificationKeys: opts.senderPublicKey ? opts.senderPublicKey : undefined
	});

	let signatureValid: boolean | null = null;
	let signerFingerprint: string | undefined;

	if (result.signatures && result.signatures.length > 0) {
		try {
			await result.signatures[0].verified;
			signatureValid = true;
			signerFingerprint = result.signatures[0].keyID.toHex().toUpperCase();
		} catch {
			signatureValid = false;
		}
	}

	return {
		text: result.data as string,
		signatureValid,
		signerFingerprint
	};
}

/**
 * Decrypt a PGP message from binary (non-armored) data.
 * Used for PGP/MIME where the encrypted part may be binary OpenPGP packets.
 */
export async function decryptBinaryMessage(opts: {
	binaryMessage: Uint8Array;
	/** One key, or every key the account holds — openpgp picks the one the message names. */
	privateKey: openpgp.PrivateKey | openpgp.PrivateKey[];
	/** The sender's key, or several when a signature may be from a key they have since replaced. */
	senderPublicKey?: openpgp.Key | openpgp.Key[];
}): Promise<{ text: string; signatureValid: boolean | null; signerFingerprint?: string }> {
	const message = await openpgp.readMessage({ binaryMessage: opts.binaryMessage });
	const result = await openpgp.decrypt({
		message,
		decryptionKeys: opts.privateKey,
		verificationKeys: opts.senderPublicKey ? opts.senderPublicKey : undefined
	});

	let signatureValid: boolean | null = null;
	let signerFingerprint: string | undefined;

	if (result.signatures && result.signatures.length > 0) {
		try {
			await result.signatures[0].verified;
			signatureValid = true;
			signerFingerprint = result.signatures[0].keyID.toHex().toUpperCase();
		} catch {
			signatureValid = false;
		}
	}

	return {
		text: result.data as string,
		signatureValid,
		signerFingerprint
	};
}

/**
 * Decrypt a passphrase-encrypted (symmetric) message.
 * If senderPublicKey is provided, verifies the sender's signature.
 */
export async function decryptMessageSymmetric(opts: {
	armoredMessage: string;
	passphrase: string;
	/** The sender's key, or several when a signature may be from a key they have since replaced. */
	senderPublicKey?: openpgp.Key | openpgp.Key[];
}): Promise<{ text: string; signatureValid: boolean | null }> {
	const message = await openpgp.readMessage({ armoredMessage: opts.armoredMessage });
	const result = await openpgp.decrypt({
		message,
		passwords: [opts.passphrase],
		verificationKeys: opts.senderPublicKey ? opts.senderPublicKey : undefined
	});

	let signatureValid: boolean | null = null;
	if (result.signatures && result.signatures.length > 0) {
		try {
			await result.signatures[0].verified;
			signatureValid = true;
		} catch {
			signatureValid = false;
		}
	}

	return {
		text: result.data as string,
		signatureValid
	};
}

/**
 * Encode a string as quoted-printable (RFC 2045).
 */
export function quotedPrintableEncode(input: string): string {
	const encoded = Array.from(new TextEncoder().encode(input));
	const lines: string[] = [];
	let line = '';

	for (const byte of encoded) {
		let char: string;
		// Printable ASCII (except =) pass through
		if ((byte >= 33 && byte <= 126 && byte !== 61) || byte === 9 || byte === 32) {
			char = String.fromCharCode(byte);
		} else if (byte === 13 || byte === 10) {
			// CR/LF pass through as-is for line breaks
			lines.push(line);
			line = '';
			continue;
		} else {
			char = '=' + byte.toString(16).toUpperCase().padStart(2, '0');
		}

		// Soft line break at 76 chars
		if (line.length + char.length > 75) {
			lines.push(line + '=');
			line = char;
		} else {
			line += char;
		}
	}
	lines.push(line);
	return lines.join('\r\n');
}

/**
 * Construct a multipart/alternative MIME entity (text + HTML) and encrypt it
 * as a PGP/MIME inner body. Returns armored ciphertext.
 */
export async function encryptMIMEMessage(opts: {
	textBody: string;
	htmlBody: string;
	signingKey: openpgp.PrivateKey;
	encryptionKeys: openpgp.Key[];
	attachments?: Array<{ filename: string; contentType: string; data: Uint8Array; cid?: string }>;
}): Promise<string> {
	// For PGP/MIME, use dual encoding for inline images: keep data: URI in the
	// HTML src (so Proton and other clients that break CID resolution still
	// render them) while also attaching each image as a MIME part with
	// Content-ID (for standards-compliant clients). A data-cid attribute links
	// the two so Faral's reader can swap to the CID-resolved version.
	let htmlBody = opts.htmlBody;
	const cidAtts = opts.attachments?.filter((a) => a.cid) ?? [];
	for (const att of cidAtts) {
		const b64 = uint8ToBase64(att.data);
		const dataUrl = `data:${att.contentType};base64,${b64}`;
		const escapedCid = att.cid!.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		htmlBody = htmlBody.replace(
			new RegExp(`src=["']cid:${escapedCid}["']`, 'gi'),
			`src="${dataUrl}" data-cid="${att.cid}"`
		);
	}

	const altBoundary = 'faral-alt-' + crypto.randomUUID();
	const altParts: string[] = [];

	altParts.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
	altParts.push('');

	// Plain text part
	altParts.push(`--${altBoundary}`);
	altParts.push('Content-Type: text/plain; charset=utf-8');
	altParts.push('Content-Transfer-Encoding: quoted-printable');
	altParts.push('');
	altParts.push(quotedPrintableEncode(opts.textBody));
	altParts.push('');

	// HTML part — use base64 encoding because data: URIs create very long lines
	// that break quoted-printable's 76-char line limit
	altParts.push(`--${altBoundary}`);
	altParts.push('Content-Type: text/html; charset=utf-8');
	altParts.push('Content-Transfer-Encoding: base64');
	altParts.push('');
	altParts.push(stringToBase64Lines(htmlBody));
	altParts.push('');

	altParts.push(`--${altBoundary}--`);

	let mimeEntity: string;

	if (opts.attachments && opts.attachments.length > 0) {
		const inlineAtts = opts.attachments.filter((a) => a.cid);
		const regularAtts = opts.attachments.filter((a) => !a.cid);

		// Build the body part (with inline images in multipart/related if needed)
		let bodyEntity: string;
		if (inlineAtts.length > 0) {
			// multipart/related: HTML + inline images
			const relBoundary = 'faral-rel-' + crypto.randomUUID();
			const relParts: string[] = [];
			relParts.push(
				`Content-Type: multipart/related; type="multipart/alternative"; boundary="${relBoundary}"`
			);
			relParts.push('');
			// HTML body (alternative — root part)
			relParts.push(`--${relBoundary}`);
			relParts.push(altParts.join('\r\n'));
			relParts.push('');
			// Inline images
			for (const att of inlineAtts) {
				relParts.push(`--${relBoundary}`);
				relParts.push(`Content-Type: ${att.contentType}; name="${att.filename}"`);
				relParts.push(`Content-Disposition: inline; filename="${att.filename}"`);
				relParts.push(`Content-ID: <${att.cid}>`);
				relParts.push('Content-Transfer-Encoding: base64');
				relParts.push('');
				relParts.push(uint8ToBase64Lines(att.data));
				relParts.push('');
			}
			relParts.push(`--${relBoundary}--`);
			bodyEntity = relParts.join('\r\n');
		} else {
			bodyEntity = altParts.join('\r\n');
		}

		if (regularAtts.length > 0) {
			// Wrap body + regular attachments in multipart/mixed
			const mixedBoundary = 'faral-mix-' + crypto.randomUUID();
			const mixedParts: string[] = [];
			mixedParts.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`);
			mixedParts.push('');
			mixedParts.push(`--${mixedBoundary}`);
			mixedParts.push(bodyEntity);
			mixedParts.push('');
			for (const att of regularAtts) {
				mixedParts.push(`--${mixedBoundary}`);
				mixedParts.push(`Content-Type: ${att.contentType}; name="${att.filename}"`);
				mixedParts.push(`Content-Disposition: attachment; filename="${att.filename}"`);
				mixedParts.push('Content-Transfer-Encoding: base64');
				mixedParts.push('');
				mixedParts.push(uint8ToBase64Lines(att.data));
				mixedParts.push('');
			}
			mixedParts.push(`--${mixedBoundary}--`);
			mimeEntity = mixedParts.join('\r\n');
		} else {
			mimeEntity = bodyEntity;
		}
	} else {
		mimeEntity = altParts.join('\r\n');
	}

	const message = await openpgp.createMessage({ text: mimeEntity });
	return (await openpgp.encrypt({
		message,
		encryptionKeys: opts.encryptionKeys,
		// One ML-KEM recipient packet for a key that has the subkey; a key without it gets a
		// classical one (docs/designs/post-quantum-mail.md).
		encryptionKeyIDs: postQuantumEncryptionKeyIDs(opts.encryptionKeys),
		signingKeys: opts.signingKey,
		format: 'armored'
	})) as string;
}

/** Encode binary data to base64 (no line wrapping — for data: URIs). */
function uint8ToBase64(data: Uint8Array): string {
	let binary = '';
	const chunkSize = 8192;
	for (let i = 0; i < data.length; i += chunkSize) {
		const end = Math.min(i + chunkSize, data.length);
		for (let j = i; j < end; j++) binary += String.fromCharCode(data[j]);
	}
	return btoa(binary);
}

/** Encode binary data to base64 with 76-char line wrapping (RFC 2045). */
function uint8ToBase64Lines(data: Uint8Array): string {
	const raw = uint8ToBase64(data);
	return raw.match(/.{1,76}/g)?.join('\r\n') ?? '';
}

/** Encode a UTF-8 string to base64 with 76-char line wrapping (RFC 2045). */
function stringToBase64Lines(str: string): string {
	const encoder = new TextEncoder();
	return uint8ToBase64Lines(encoder.encode(str));
}

/**
 * Detect whether an email is PGP/MIME (RFC 3156) based on its attachments.
 * Returns the blobId of the encrypted part, or null if not PGP/MIME.
 */
export function detectPGPMIME(
	attachments?: { type?: string; name?: string; blobId?: string; size?: number }[]
): string | null {
	if (!attachments || attachments.length < 1) return null;

	// Look for the PGP/MIME version indicator part
	const hasVersionPart = attachments.some(
		(a) =>
			a.type === 'application/pgp-encrypted' ||
			(a.size !== undefined && a.size <= 20 && a.type === 'text/plain')
	);

	// Find the encrypted data part (application/octet-stream, not the version indicator)
	const encryptedPart = attachments.find((a) => a.type === 'application/octet-stream' && a.blobId);

	// If we have a version indicator and an encrypted part, it's PGP/MIME
	if (hasVersionPart && encryptedPart?.blobId) return encryptedPart.blobId;

	// Fallback: single .asc attachment that looks like PGP/MIME
	const ascPart = attachments.find((a) => a.name?.endsWith('.asc') && a.blobId);
	if (ascPart?.blobId) return ascPart.blobId;

	return null;
}

/**
 * Parse a decrypted MIME entity (from PGP/MIME) and extract text/html parts.
 * Handles nested multipart (alternative, related, mixed), base64, and QP encoding.
 */
export interface MIMEAttachment {
	name: string;
	type: string;
	size: number;
	data: Uint8Array;
}

// looksLikeMIMEMessage is a cheap probe for the case where a decrypted PGP
// blob turns out to be a full RFC-2822 message (or a MIME-structured part
// thereof) rather than a bare body — e.g. Stalwart's encryption-at-rest,
// which encrypts the entire message including its multipart envelope into
// a single inline PGP block.
//
// Heuristic: the decrypted text begins with a header block (Field: value
// lines, RFC-2822 form), and one of those headers is Content-Type with a
// MIME type. This is strict enough that ordinary plaintext starting with
// the literal "Content-Type:" doesn't match (it'd need to look like a
// header block first), but loose enough to work even when Stalwart strips
// the outer MIME-Version header during encryption-at-rest.
export function looksLikeMIMEMessage(text: string): boolean {
	const head = text.slice(0, 4096); // header block fits comfortably
	// header lines: Field-Name: value, with continuation lines starting
	// with whitespace. Must terminate with an empty line before any body.
	return /^(?:[A-Za-z][\w-]*:[^\r\n]*(?:\r?\n[ \t][^\r\n]*)*\r?\n)*content-type:\s*\S+\/\S+/im.test(
		head
	);
}

export function parseMIMEBody(mimeText: string): {
	text: string;
	html: string;
	attachments: MIMEAttachment[];
} {
	const cidMap = new Map<string, string>(); // cid -> data URL
	const attachments: MIMEAttachment[] = [];
	const result = { text: '', html: '' };
	parseMIMEPart(mimeText, result, cidMap, attachments);

	// Replace cid: references with inline data URLs
	if (result.html && cidMap.size > 0) {
		for (const [cid, dataUrl] of cidMap) {
			result.html = result.html.replace(
				new RegExp(`src=["']cid:${cid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`, 'gi'),
				`src="${dataUrl}"`
			);
		}
	}

	return { ...result, attachments };
}

function parseMIMEPart(
	raw: string,
	out: { text: string; html: string },
	cidMap: Map<string, string>,
	attachments: MIMEAttachment[]
): void {
	// Split headers from body (try \r\n\r\n first, then \n\n)
	let headerEnd = raw.indexOf('\r\n\r\n');
	let sep = 4;
	if (headerEnd === -1) {
		headerEnd = raw.indexOf('\n\n');
		sep = 2;
	}
	if (headerEnd === -1) return;

	const headers = raw.substring(0, headerEnd);
	const body = raw.substring(headerEnd + sep);

	// Unfold headers (continuation lines starting with whitespace)
	const unfoldedHeaders = headers.replace(/\r?\n[ \t]+/g, ' ');

	// Check for multipart boundary. The non-quoted form must terminate at
	// whitespace OR `;` — otherwise a Content-Type with another parameter
	// after `boundary=...` (e.g. `boundary=abc; charset=UTF-8`) captures the
	// trailing `;` into the boundary value and the body fails to split.
	const boundaryMatch = unfoldedHeaders.match(/boundary=(?:"([^"]+)"|([^\s;]+))/i);
	if (boundaryMatch) {
		const boundary = boundaryMatch[1] || boundaryMatch[2];
		const parts = body.split(new RegExp(`--${escapeRegex(boundary)}`));

		for (const part of parts) {
			const trimmed = part.trimStart();
			if (trimmed.startsWith('--') || trimmed === '' || trimmed === '\r\n' || trimmed === '\n')
				continue;
			parseMIMEPart(trimmed, out, cidMap, attachments);
		}
		return;
	}

	// Leaf part — decode content
	const isBase64 = /content-transfer-encoding:\s*base64/i.test(unfoldedHeaders);
	const isQP = /content-transfer-encoding:\s*quoted-printable/i.test(unfoldedHeaders);
	const ctMatch = unfoldedHeaders.match(/content-type:\s*([^\s;]+)/i);
	const contentType = (ctMatch?.[1] || 'application/octet-stream').toLowerCase();

	// Extract charset from Content-Type (default to UTF-8)
	const charsetMatch = unfoldedHeaders.match(/charset=(?:"([^"]+)"|(\S+?)(?:\s|;|$))/i);
	const charset = (charsetMatch?.[1] || charsetMatch?.[2] || 'utf-8').trim().toLowerCase();

	if (contentType === 'text/html') {
		out.html = isBase64
			? decodeBase64Body(body, charset)
			: isQP
				? decodeQPBody(body, charset)
				: body;
	} else if (contentType === 'text/plain') {
		out.text = isBase64
			? decodeBase64Body(body, charset)
			: isQP
				? decodeQPBody(body, charset)
				: body;
	} else if (contentType.startsWith('image/')) {
		// Inline image — extract Content-ID and convert to data URL
		const cidMatch = unfoldedHeaders.match(/content-id:\s*<?([^>\s]+)>?/i);
		if (cidMatch && isBase64) {
			const cid = cidMatch[1];
			const cleanBase64 = body.replace(/\s/g, '');
			cidMap.set(cid, `data:${contentType};base64,${cleanBase64}`);
			return; // inline image, not an attachment
		}
		// Image without CID — treat as attachment (fall through)
	} else if (contentType.startsWith('multipart/')) {
		return; // skip multipart containers without boundary (malformed)
	}

	// Non-text, non-inline-image parts → attachment
	if (contentType !== 'text/html' && contentType !== 'text/plain') {
		const nameMatch = unfoldedHeaders.match(/(?:file)?name=(?:"([^"]+)"|(\S+?)(?:\s|;|$))/i);
		const name = nameMatch?.[1] || nameMatch?.[2] || 'attachment';

		let data: Uint8Array;
		if (isBase64) {
			const cleanBase64 = body.replace(/\s/g, '');
			const binaryString = atob(cleanBase64);
			data = new Uint8Array(binaryString.length);
			for (let i = 0; i < binaryString.length; i++) data[i] = binaryString.charCodeAt(i);
		} else {
			data = new TextEncoder().encode(isQP ? decodeQPBody(body, charset) : body);
		}

		attachments.push({ name, type: contentType, size: data.length, data });
	}
}

function escapeRegex(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Decode quoted-printable body with charset support. */
function decodeQPBody(input: string, charset: string = 'utf-8'): string {
	const cleaned = input.replace(/=\r?\n/g, '');
	const bytes: number[] = [];
	let i = 0;
	while (i < cleaned.length) {
		if (cleaned[i] === '=' && i + 2 < cleaned.length) {
			const hex = cleaned.substring(i + 1, i + 3);
			if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
				bytes.push(parseInt(hex, 16));
				i += 3;
				continue;
			}
		}
		bytes.push(cleaned.charCodeAt(i));
		i++;
	}
	try {
		return new TextDecoder(charset).decode(new Uint8Array(bytes));
	} catch {
		return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
	}
}

/** Decode base64-encoded MIME body with charset support. */
function decodeBase64Body(input: string, charset: string = 'utf-8'): string {
	const cleaned = input.replace(/[\r\n\s]/g, '');
	const binary = atob(cleaned);
	const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
	try {
		return new TextDecoder(charset).decode(bytes);
	} catch {
		return new TextDecoder('utf-8').decode(bytes);
	}
}

/**
 * Filter out PGP/MIME structural attachments (version indicator + encrypted.asc)
 * so they don't show up as downloadable attachments after decryption.
 */
export function filterPGPMIMEAttachments(
	attachments: { type?: string; name?: string; blobId?: string; size?: number }[]
): typeof attachments {
	return attachments.filter(
		(a) =>
			a.type !== 'application/pgp-encrypted' &&
			!(a.type === 'application/octet-stream' && a.name?.endsWith('.asc')) &&
			!(a.size !== undefined && a.size <= 20 && !a.name)
	);
}

/**
 * Encrypt a draft with the sender's own public key (no signing needed).
 */
export async function encryptDraft(opts: {
	text: string;
	senderPublicKey: openpgp.Key;
}): Promise<string> {
	const message = await openpgp.createMessage({ text: opts.text });
	return (await openpgp.encrypt({
		message,
		encryptionKeys: opts.senderPublicKey,
		encryptionKeyIDs: postQuantumEncryptionKeyIDs([opts.senderPublicKey]),
		format: 'armored'
	})) as string;
}

/**
 * Decrypt a draft with the sender's private key.
 */
export async function decryptDraft(opts: {
	armoredMessage: string;
	privateKey: openpgp.PrivateKey | openpgp.PrivateKey[];
}): Promise<string> {
	const message = await openpgp.readMessage({ armoredMessage: opts.armoredMessage });
	const result = await openpgp.decrypt({
		message,
		decryptionKeys: opts.privateKey
	});
	return result.data as string;
}

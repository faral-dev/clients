import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { parseMIMEBody, looksLikeMIMEMessage, decryptMessage } from './openpgp.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures', name), 'utf8');

describe('parseMIMEBody', () => {
	it('extracts text/plain and text/html from a standard multipart/alternative', () => {
		const mime =
			'Content-Type: multipart/alternative; boundary="frontier"\r\n' +
			'\r\n' +
			'--frontier\r\n' +
			'Content-Type: text/plain; charset=UTF-8\r\n' +
			'\r\n' +
			'plain hello\r\n' +
			'--frontier\r\n' +
			'Content-Type: text/html; charset=UTF-8\r\n' +
			'\r\n' +
			'<p>html hello</p>\r\n' +
			'--frontier--\r\n';
		const out = parseMIMEBody(mime);
		expect(out.text).toContain('plain hello');
		expect(out.html).toContain('<p>html hello</p>');
	});

	// Regression for a header where another parameter
	// follows boundary=... — the non-greedy boundary capture must stop at `;`.
	// Pre-fix the parser greedily ate the trailing `;`, body.split missed every
	// boundary, the leaf branch saw a multipart container and bailed, and the
	// caller's fallback rendered the entire raw MIME envelope as plaintext.
	it('handles a parameter after boundary= (boundary=...; charset=...)', () => {
		const mime =
			'Content-Type: multipart/alternative;\r\n' +
			'\tboundary=mk3-b3872039de4a4af7a22d1d39b2db89a2; charset=UTF-8\r\n' +
			'\r\n' +
			'--mk3-b3872039de4a4af7a22d1d39b2db89a2\r\n' +
			'Content-Type: text/plain; charset=UTF-8\r\n' +
			'Content-Transfer-Encoding: quoted-printable\r\n' +
			'\r\n' +
			'aa=\r\nnbieden\r\n' +
			'--mk3-b3872039de4a4af7a22d1d39b2db89a2\r\n' +
			'Content-Type: text/html; charset=UTF-8\r\n' +
			'Content-Transfer-Encoding: quoted-printable\r\n' +
			'\r\n' +
			'<p>html part</p>\r\n' +
			'--mk3-b3872039de4a4af7a22d1d39b2db89a2--\r\n';
		const out = parseMIMEBody(mime);
		// QP soft-wrap must be joined: "aa=\nnbieden" → "aanbieden"
		expect(out.text.replace(/\s/g, '')).toBe('aanbieden');
		expect(out.html).toContain('<p>html part</p>');
	});

	it('handles quoted boundary value', () => {
		const mime =
			'Content-Type: multipart/alternative; boundary="weird;boundary"\r\n' +
			'\r\n' +
			'--weird;boundary\r\n' +
			'Content-Type: text/plain\r\n' +
			'\r\n' +
			'hello\r\n' +
			'--weird;boundary--\r\n';
		const out = parseMIMEBody(mime);
		expect(out.text).toContain('hello');
	});

	// A made-up notification mail with the shape of a real transactional mail: headers before
	// the body, a folded Content-Type with a parameter after boundary=, and quoted-printable
	// soft line breaks inside a word, inside a URL and inside a multi-byte character. It
	// mimics what the inline-PGP path sees after decryption when the mail server's encryption
	// at rest wraps the entire message: the plaintext starts at the outer Content-Type header.
	it('parses a whole received message starting at Content-Type', () => {
		const raw = fixture('club-payment-reminder.eml');
		const idx = raw.search(/^Content-Type:\s*multipart\/alternative/im);
		expect(idx).toBeGreaterThan(0);
		const decrypted = raw.slice(idx);

		expect(looksLikeMIMEMessage(decrypted)).toBe(true);

		const out = parseMIMEBody(decrypted);
		expect(out.text).toContain('Riverside Judo Club');
		// Soft line breaks ("off=\ner", "mem=\nbership", "http=\ns://") must be joined.
		expect(out.text).toContain('offer you');
		expect(out.text).toContain('membership fee');
		expect(out.text).toContain('€ 85,00');
		expect(out.text).toContain('https://club.example.test/schedule/spring-term');
		expect(out.text).toContain('https://pay.example.test/code/en/QX-12-AB-34-CD');
		expect(out.html).toContain('<table');
		expect(out.html).toContain('Open the payment page');
	});
});

describe('looksLikeMIMEMessage', () => {
	it('returns true for a header block ending with Content-Type', () => {
		expect(
			looksLikeMIMEMessage(
				'Content-Type: multipart/alternative; boundary=abc\r\n\r\n--abc\r\nhi\r\n--abc--\r\n'
			)
		).toBe(true);
	});

	it('returns true for a multi-header block (Content-Type not first)', () => {
		expect(
			looksLikeMIMEMessage(
				'Date: Wed, 29 Apr 2026 10:20:35 +0000\r\nMIME-Version: 1.0\r\nContent-Type: text/html\r\n\r\n<p>hi</p>'
			)
		).toBe(true);
	});

	it('returns false for plaintext that mentions Content-Type', () => {
		expect(looksLikeMIMEMessage('hi! the Content-Type: header is weird right')).toBe(false);
	});

	it('returns false for HTML', () => {
		expect(looksLikeMIMEMessage('<html><body>hi</body></html>')).toBe(false);
	});
});

// --- Multi-address accounts (alias keys) ---
//
// An account has one mail keypair PER ADDRESS: the primary and one for every alias, each with
// its own User ID, and each published to WKD. An external sender who looks up
// `admin@faral.io` therefore encrypts to the ALIAS key, not the primary one. Decrypting with
// the primary key alone fails on exactly that mail, which is why every decryption path hands
// openpgp the whole key set.
describe("decryption across an account's addresses", () => {
	async function addressKeypair(email: string) {
		const { generateKey, readPrivateKey } = await import('openpgp');
		const { privateKey, publicKey } = await generateKey({
			type: 'ecc',
			curve: 'curve25519Legacy',
			userIDs: [{ name: email, email }],
			format: 'armored'
		});
		return {
			privateKey: await readPrivateKey({ armoredKey: privateKey }),
			publicKeyArmor: publicKey
		};
	}

	async function encryptTo(publicKeyArmor: string, text: string): Promise<string> {
		const { createMessage, encrypt, readKey } = await import('openpgp');
		return (await encrypt({
			message: await createMessage({ text }),
			encryptionKeys: await readKey({ armoredKey: publicKeyArmor }),
			format: 'armored'
		})) as string;
	}

	it('opens mail sent to an alias address when given every key', async () => {
		const primary = await addressKeypair('qx7-zorb@faralmail.com');
		const alias = await addressKeypair('admin@faral.io');
		const armoredMessage = await encryptTo(alias.publicKeyArmor, 'sent to the custom domain');

		const result = await decryptMessage({
			armoredMessage,
			privateKey: [primary.privateKey, alias.privateKey]
		});

		expect(result.text).toBe('sent to the custom domain');
	});

	it('cannot open it with the primary key alone — the regression this guards', async () => {
		const primary = await addressKeypair('qx7-zorb@faralmail.com');
		const alias = await addressKeypair('admin@faral.io');
		const armoredMessage = await encryptTo(alias.publicKeyArmor, 'sent to the custom domain');

		await expect(
			decryptMessage({ armoredMessage, privateKey: primary.privateKey })
		).rejects.toThrow();
	});

	it('still opens mail sent to the primary address', async () => {
		const primary = await addressKeypair('qx7-zorb@faralmail.com');
		const alias = await addressKeypair('admin@faral.io');
		const armoredMessage = await encryptTo(primary.publicKeyArmor, 'sent to the platform domain');

		const result = await decryptMessage({
			armoredMessage,
			privateKey: [primary.privateKey, alias.privateKey]
		});

		expect(result.text).toBe('sent to the platform domain');
	});

	it('a key belonging to someone else does not open it', async () => {
		const alias = await addressKeypair('admin@faral.io');
		const stranger = await addressKeypair('someone@example.com');
		const armoredMessage = await encryptTo(alias.publicKeyArmor, 'private');

		await expect(
			decryptMessage({ armoredMessage, privateKey: [stranger.privateKey] })
		).rejects.toThrow();
	});
});

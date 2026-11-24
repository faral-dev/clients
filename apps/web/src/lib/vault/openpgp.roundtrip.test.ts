import { beforeAll, describe, expect, it } from 'vitest';
import * as pgp from 'openpgp';
import {
	decryptBinaryMessage,
	decryptDraft,
	decryptMessage,
	decryptMessageSymmetric,
	detectPGPMIME,
	encryptDraft,
	encryptMessage,
	encryptMessageSymmetric,
	encryptMIMEMessage,
	filterPGPMIMEAttachments,
	generateKeyPair,
	isPGPEncrypted,
	parseMIMEBody,
	quotedPrintableEncode,
	readPrivateKey,
	readPublicKey
} from './openpgp.js';

// What the mail client does with OpenPGP end to end: what it encrypts can be decrypted by the
// recipient and only by the recipient, signatures say who wrote it and catch forgeries, and a
// PGP/MIME body survives the trip with its HTML, inline images and attachments intact.

type Party = { priv: pgp.PrivateKey; pub: pgp.Key; fingerprint: string; publicKeyArmor: string };

async function party(name: string, email: string): Promise<Party> {
	const kp = await generateKeyPair(name, email);
	return {
		priv: await readPrivateKey(kp.privateKeyArmor),
		pub: await readPublicKey(kp.publicKeyArmor),
		fingerprint: kp.fingerprint,
		publicKeyArmor: kp.publicKeyArmor
	};
}

let alice: Party;
let bob: Party;
let mallory: Party;

beforeAll(async () => {
	[alice, bob, mallory] = await Promise.all([
		party('Alice', 'zq1-alba@faralmail.com'),
		party('Bob', 'bob@example.com'),
		party('Mallory', 'mallory@example.com')
	]);
});

describe('generateKeyPair', () => {
	it('makes a v4 EdDSA key bound to the address, as WKD and Proton expect', async () => {
		expect(alice.fingerprint).toMatch(/^[0-9A-F]{40}$/);
		expect(alice.pub.getFingerprint().toUpperCase()).toBe(alice.fingerprint);
		expect(alice.pub.keyPacket.version).toBe(4);
		expect(alice.pub.getAlgorithmInfo().algorithm).toBe('eddsaLegacy');
		const user = await alice.pub.getPrimaryUser();
		expect(user.user.userID?.email).toBe('zq1-alba@faralmail.com');
		expect(user.user.userID?.name).toBe('Alice');
		expect(alice.priv.isDecrypted()).toBe(true);
	});
});

describe('public-key messages', () => {
	it('round-trips to the recipient with a verified signature from the sender', async () => {
		const armored = await encryptMessage({
			text: 'quarterly numbers',
			signingKey: alice.priv,
			encryptionKeys: [bob.pub, alice.pub]
		});
		expect(isPGPEncrypted(armored)).toBe(true);
		expect(armored).not.toContain('quarterly numbers');

		const forBob = await decryptMessage({
			armoredMessage: armored,
			privateKey: bob.priv,
			senderPublicKey: alice.pub
		});
		expect(forBob.text).toBe('quarterly numbers');
		expect(forBob.signatureValid).toBe(true);
		expect(alice.fingerprint.endsWith(forBob.signerFingerprint!)).toBe(true);

		// The sender keeps a readable copy because she encrypted to herself too.
		expect((await decryptMessage({ armoredMessage: armored, privateKey: alice.priv })).text).toBe(
			'quarterly numbers'
		);
	});

	it('flags a signature that does not belong to the claimed sender', async () => {
		const armored = await encryptMessage({
			text: 'trust me',
			signingKey: mallory.priv,
			encryptionKeys: [bob.pub]
		});
		const result = await decryptMessage({
			armoredMessage: armored,
			privateKey: bob.priv,
			senderPublicKey: alice.pub
		});
		expect(result.text).toBe('trust me');
		expect(result.signatureValid).toBe(false);
		expect(result.signerFingerprint).toBeUndefined();
	});

	it('reports no signature for an unsigned message', async () => {
		const armored = (await pgp.encrypt({
			message: await pgp.createMessage({ text: 'unsigned' }),
			encryptionKeys: bob.pub
		})) as string;
		const result = await decryptMessage({ armoredMessage: armored, privateKey: bob.priv });
		expect(result).toEqual({
			text: 'unsigned',
			signatureValid: null,
			signerFingerprint: undefined
		});
	});

	it('cannot be read by anyone it was not encrypted to', async () => {
		const armored = await encryptMessage({
			text: 'for bob',
			signingKey: alice.priv,
			encryptionKeys: [bob.pub]
		});
		await expect(
			decryptMessage({ armoredMessage: armored, privateKey: mallory.priv })
		).rejects.toThrow();
	});

	it('decrypts binary OpenPGP packets as PGP/MIME delivers them', async () => {
		const binary = (await pgp.encrypt({
			message: await pgp.createMessage({ text: 'binary body' }),
			encryptionKeys: bob.pub,
			signingKeys: alice.priv,
			format: 'binary'
		})) as Uint8Array;

		const ok = await decryptBinaryMessage({
			binaryMessage: binary,
			privateKey: [mallory.priv, bob.priv],
			senderPublicKey: alice.pub
		});
		expect(ok).toMatchObject({ text: 'binary body', signatureValid: true });

		const forged = await decryptBinaryMessage({
			binaryMessage: binary,
			privateKey: bob.priv,
			senderPublicKey: mallory.pub
		});
		expect(forged.signatureValid).toBe(false);

		const unsigned = (await pgp.encrypt({
			message: await pgp.createMessage({ text: 'plain' }),
			encryptionKeys: bob.pub,
			format: 'binary'
		})) as Uint8Array;
		expect(
			(await decryptBinaryMessage({ binaryMessage: unsigned, privateKey: bob.priv })).signatureValid
		).toBeNull();
		await expect(
			decryptBinaryMessage({ binaryMessage: binary, privateKey: mallory.priv })
		).rejects.toThrow();
	});
});

describe('passphrase (portal) messages', () => {
	it('opens with the passphrase and verifies the sender', async () => {
		const armored = await encryptMessageSymmetric({
			text: 'portal hello',
			signingKey: alice.priv,
			passphrase: 'correct horse'
		});
		const result = await decryptMessageSymmetric({
			armoredMessage: armored,
			passphrase: 'correct horse',
			senderPublicKey: alice.pub
		});
		expect(result).toEqual({ text: 'portal hello', signatureValid: true });

		const wrongSender = await decryptMessageSymmetric({
			armoredMessage: armored,
			passphrase: 'correct horse',
			senderPublicKey: mallory.pub
		});
		expect(wrongSender.signatureValid).toBe(false);
	});

	it('does not open with the wrong passphrase', async () => {
		const armored = await encryptMessageSymmetric({
			text: 'portal hello',
			signingKey: alice.priv,
			passphrase: 'correct horse'
		});
		await expect(
			decryptMessageSymmetric({ armoredMessage: armored, passphrase: 'battery staple' })
		).rejects.toThrow();
	});

	it('reports no signature when the message carries none', async () => {
		const armored = (await pgp.encrypt({
			message: await pgp.createMessage({ text: 'anon' }),
			passwords: ['pw']
		})) as string;
		expect(await decryptMessageSymmetric({ armoredMessage: armored, passphrase: 'pw' })).toEqual({
			text: 'anon',
			signatureValid: null
		});
	});
});

describe('drafts', () => {
	it('are readable only by their author', async () => {
		const armored = await encryptDraft({ text: 'half-written', senderPublicKey: alice.pub });
		expect(await decryptDraft({ armoredMessage: armored, privateKey: alice.priv })).toBe(
			'half-written'
		);
		await expect(decryptDraft({ armoredMessage: armored, privateKey: bob.priv })).rejects.toThrow();
	});
});

describe('PGP/MIME bodies', () => {
	async function roundTrip(
		opts: Omit<Parameters<typeof encryptMIMEMessage>[0], 'signingKey' | 'encryptionKeys'>
	) {
		const armored = await encryptMIMEMessage({
			...opts,
			signingKey: alice.priv,
			encryptionKeys: [bob.pub]
		});
		const { text, signatureValid } = await decryptMessage({
			armoredMessage: armored,
			privateKey: bob.priv,
			senderPublicKey: alice.pub
		});
		expect(signatureValid).toBe(true);
		return { mime: text, parsed: parseMIMEBody(text) };
	}

	it('carries the text and HTML alternatives, including non-ASCII', async () => {
		const { mime, parsed } = await roundTrip({
			textBody: 'Grüße — 10 €',
			htmlBody: '<p>Grüße — 10 €</p>'
		});
		expect(mime).toContain('multipart/alternative');
		expect(parsed.text.trim()).toBe('Grüße — 10 €');
		expect(parsed.html.trim()).toBe('<p>Grüße — 10 €</p>');
		expect(parsed.attachments).toEqual([]);
	});

	it('keeps inline images visible both as data: URIs and as CID parts', async () => {
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
		const { mime, parsed } = await roundTrip({
			textBody: 'see image',
			htmlBody: '<img src="cid:logo.1@faral">',
			attachments: [
				{ filename: 'logo.png', contentType: 'image/png', data: png, cid: 'logo.1@faral' }
			]
		});
		expect(mime).toContain('multipart/related');
		expect(mime).not.toContain('multipart/mixed');
		expect(mime).toContain('Content-ID: <logo.1@faral>');
		const dataUrl = 'data:image/png;base64,' + btoa(String.fromCharCode(...png));
		expect(parsed.html).toContain(`src="${dataUrl}"`);
		expect(parsed.html).toContain('data-cid="logo.1@faral"');
		expect(parsed.attachments, 'an inline image is not a download').toEqual([]);
	});

	it('delivers regular attachments byte for byte', async () => {
		const pdf = new Uint8Array(2000).map((_, i) => (i * 7) % 256);
		const { mime, parsed } = await roundTrip({
			textBody: 'contract attached',
			htmlBody: '<p>contract attached</p>',
			attachments: [
				{ filename: 'contract.pdf', contentType: 'application/pdf', data: pdf },
				{ filename: 'logo.png', contentType: 'image/png', data: new Uint8Array([1, 2]), cid: 'c1' }
			]
		});
		expect(mime).toContain('multipart/mixed');
		expect(mime).toContain('multipart/related');
		expect(parsed.attachments).toHaveLength(1);
		expect(parsed.attachments[0]).toMatchObject({
			name: 'contract.pdf',
			type: 'application/pdf',
			size: 2000
		});
		expect(parsed.attachments[0].data).toEqual(pdf);
	});

	it('wraps attachments without inline images in multipart/mixed only', async () => {
		const { mime, parsed } = await roundTrip({
			textBody: 't',
			htmlBody: '<p>t</p>',
			attachments: [
				{
					filename: 'a.txt',
					contentType: 'application/octet-stream',
					data: new TextEncoder().encode('abc')
				}
			]
		});
		expect(mime).toContain('multipart/mixed');
		expect(mime).not.toContain('multipart/related');
		expect(new TextDecoder().decode(parsed.attachments[0].data)).toBe('abc');
	});
});

describe('quotedPrintableEncode', () => {
	it('escapes what is not printable ASCII and the equals sign', () => {
		expect(quotedPrintableEncode('a=b')).toBe('a=3Db');
		expect(quotedPrintableEncode('é')).toBe('=C3=A9');
		expect(quotedPrintableEncode('tab\there')).toBe('tab\there');
	});

	it('keeps lines under 76 characters with soft breaks and preserves hard breaks', () => {
		const encoded = quotedPrintableEncode('x'.repeat(200) + '\nnext');
		const lines = encoded.split('\r\n');
		for (const line of lines) expect(line.length).toBeLessThanOrEqual(76);
		expect(lines.slice(0, -1).filter((l) => l.endsWith('=')).length).toBeGreaterThan(1);
		expect(lines[lines.length - 1]).toBe('next');
		// Decoding the soft breaks away gives the original back.
		const decoded = parseMIMEBody(
			'Content-Type: text/plain\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n' + encoded
		).text;
		expect(decoded).toBe('x'.repeat(200) + '\r\nnext');
	});
});

describe('parseMIMEBody edge cases', () => {
	it('decodes declared charsets and falls back to UTF-8 for unknown ones', () => {
		const latin1 = parseMIMEBody(
			'Content-Type: text/plain; charset="iso-8859-1"\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\ncaf=E9'
		);
		expect(latin1.text).toBe('café');
		const b64 = parseMIMEBody(
			'Content-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n' +
				btoa('<b>hi</b>')
		);
		expect(b64.html).toBe('<b>hi</b>');
		const unknown = parseMIMEBody(
			'Content-Type: text/plain; charset=x-klingon\r\nContent-Transfer-Encoding: base64\r\n\r\n' +
				btoa('ok')
		);
		expect(unknown.text).toBe('ok');
		const unknownQP = parseMIMEBody(
			'Content-Type: text/plain; charset=x-klingon\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nok=21'
		);
		expect(unknownQP.text).toBe('ok!');
	});

	it('treats a CID-less image and other parts as attachments', () => {
		const mime = [
			'Content-Type: multipart/mixed; boundary=b',
			'',
			'--b',
			'Content-Type: image/gif; name="pic.gif"',
			'Content-Transfer-Encoding: base64',
			'',
			btoa('GIF89a'),
			'--b',
			'Content-Type: text/csv',
			'',
			'a,b',
			'--b',
			'Content-Type: application/json',
			'Content-Transfer-Encoding: quoted-printable',
			'Content-Disposition: attachment; filename=data.json',
			'',
			'{"k":=221=22}',
			'--b--'
		].join('\r\n');
		const parsed = parseMIMEBody(mime);
		expect(parsed.attachments.map((a) => a.name)).toEqual(['pic.gif', 'attachment', 'data.json']);
		expect(new TextDecoder().decode(parsed.attachments[0].data)).toBe('GIF89a');
		expect(new TextDecoder().decode(parsed.attachments[2].data).trim()).toBe('{"k":"1"}');
	});

	it('ignores a malformed multipart part and a part without a header block', () => {
		expect(parseMIMEBody('no headers here').text).toBe('');
		const parsed = parseMIMEBody('Content-Type: multipart/mixed\n\nbody without a boundary');
		expect(parsed).toEqual({ text: '', html: '', attachments: [] });
	});

	it('resolves cid references to inline images', () => {
		const mime = [
			'Content-Type: multipart/related; boundary="r"',
			'',
			'--r',
			'Content-Type: text/html',
			'',
			'<img src="cid:a.b"><img src=\'cid:a.b\'>',
			'--r',
			'Content-Type: image/png',
			'Content-ID: <a.b>',
			'Content-Transfer-Encoding: base64',
			'',
			'iVBO',
			'--r--'
		].join('\n');
		const parsed = parseMIMEBody(mime);
		expect(parsed.html.match(/data:image\/png;base64,iVBO/g)).toHaveLength(2);
		expect(parsed.attachments).toEqual([]);
	});
});

describe('PGP/MIME detection', () => {
	it('finds the encrypted part next to the version indicator', () => {
		expect(
			detectPGPMIME([
				{ type: 'application/pgp-encrypted', blobId: 'v' },
				{ type: 'application/octet-stream', blobId: 'enc' }
			])
		).toBe('enc');
		expect(
			detectPGPMIME([
				{ type: 'text/plain', size: 10, blobId: 'v' },
				{ type: 'application/octet-stream', blobId: 'enc' }
			])
		).toBe('enc');
	});

	it('falls back to a lone .asc part, and otherwise says no', () => {
		expect(
			detectPGPMIME([{ type: 'text/plain', name: 'encrypted.asc', blobId: 'asc', size: 900 }])
		).toBe('asc');
		expect(detectPGPMIME([{ type: 'application/pdf', name: 'doc.pdf', blobId: 'pdf' }])).toBeNull();
		expect(detectPGPMIME([])).toBeNull();
		expect(detectPGPMIME(undefined)).toBeNull();
	});

	it('hides the structural parts once decrypted, but keeps real attachments', () => {
		const kept = filterPGPMIMEAttachments([
			{ type: 'application/pgp-encrypted', size: 12 },
			{ type: 'application/octet-stream', name: 'encrypted.asc' },
			{ type: 'text/plain', size: 10 },
			{ type: 'application/pdf', name: 'invoice.pdf', size: 5000 },
			{ type: 'text/plain', name: 'note.txt', size: 5 }
		]);
		expect(kept.map((a) => a.name)).toEqual(['invoice.pdf', 'note.txt']);
	});
});

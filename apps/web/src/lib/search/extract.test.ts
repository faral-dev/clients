import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '$lib/api/types.js';

// emailToSearchDoc turns an encrypted email into the plaintext the index is built from. It
// runs the real OpenPGP decryption with a throwaway mail key; only the vault and the blob
// download are stand-ins.

const h = vi.hoisted(() => ({
	ensureMailKey: vi.fn(),
	mailPrivateKey: null as unknown,
	mailPrivateKeys: [] as unknown[],
	authFetch: vi.fn()
}));

vi.mock('$lib/vault/vault.svelte.js', () => ({
	vault: {
		ensureMailKey: h.ensureMailKey,
		get mailPrivateKey() {
			return h.mailPrivateKey;
		},
		get mailPrivateKeys() {
			return h.mailPrivateKeys;
		}
	}
}));
vi.mock('$lib/api/client.js', () => ({ authFetch: h.authFetch }));

import { emailToSearchDoc, emailToSearchEntry } from './extract.js';

type Keys = { publicKey: import('openpgp').Key; privateKey: import('openpgp').PrivateKey };
let alice: Keys;
let stranger: Keys;

async function keypair(email: string): Promise<Keys> {
	const { generateKey, readKey, readPrivateKey } = await import('openpgp');
	const pair = await generateKey({
		type: 'ecc',
		curve: 'curve25519Legacy',
		userIDs: [{ email }],
		format: 'armored'
	});
	return {
		publicKey: await readKey({ armoredKey: pair.publicKey }),
		privateKey: await readPrivateKey({ armoredKey: pair.privateKey })
	};
}

async function encryptArmored(text: string, to: Keys = alice): Promise<string> {
	const { createMessage, encrypt } = await import('openpgp');
	return (await encrypt({
		message: await createMessage({ text }),
		encryptionKeys: to.publicKey,
		format: 'armored'
	})) as string;
}

async function encryptBinary(text: string): Promise<Uint8Array> {
	const { createMessage, encrypt } = await import('openpgp');
	return (await encrypt({
		message: await createMessage({ text }),
		encryptionKeys: alice.publicKey,
		format: 'binary'
	})) as Uint8Array;
}

beforeAll(async () => {
	alice = await keypair('zq1-alba@faralmail.com');
	stranger = await keypair('stranger@example.com');
});

beforeEach(() => {
	h.ensureMailKey.mockReset().mockResolvedValue(undefined);
	h.mailPrivateKey = alice.privateKey;
	h.mailPrivateKeys = [alice.privateKey];
	h.authFetch.mockReset();
});

function email(over: Partial<Email> = {}): Email {
	return {
		id: 'e1',
		subject: 'Contract renewal',
		from: [{ name: 'Bob Builder', email: 'bob@example.com' }],
		to: [
			{ name: 'Alice', email: 'zq1-alba@faralmail.com' },
			{ name: 'Carol', email: 'carol@example.com' }
		],
		...over
	} as unknown as Email;
}

function textEmail(body: string, over: Partial<Email> = {}): Email {
	return email({
		textBody: [{ partId: '1' }],
		bodyValues: { '1': { value: body } },
		...over
	} as unknown as Partial<Email>);
}

const PGP_MIME_PARTS = [
	{ type: 'application/pgp-encrypted', size: 12, blobId: 'version-part', name: 'version' },
	{ type: 'application/octet-stream', blobId: 'enc/part 1', name: 'encrypted.asc', size: 4096 }
];

describe('emailToSearchDoc', () => {
	it('indexes the decrypted body of an inline PGP message with its headers', async () => {
		const armored = await encryptArmored('Please sign the renewal by Friday.');
		const doc = await emailToSearchDoc(textEmail(armored));

		expect(doc).toEqual({
			id: 'e1',
			subject: 'Contract renewal',
			from: 'Bob Builder bob@example.com',
			to: 'Alice zq1-alba@faralmail.com Carol carol@example.com',
			body: 'Please sign the renewal by Friday.'
		});
		expect(doc.body).not.toContain('BEGIN PGP');
	});

	it('strips markup from an inline PGP message whose plaintext is HTML', async () => {
		const armored = await encryptArmored(
			'  <div><p>Hello <b>team</b></p><br/>Fish&nbsp;&amp;&nbsp;chips &lt;3 &quot;today&quot;</div>'
		);
		const doc = await emailToSearchDoc(textEmail(armored));
		expect(doc.body).toBe('Hello team Fish & chips <3 "today"');
	});

	it('downloads and decrypts a PGP/MIME part (armored)', async () => {
		const mime =
			'Content-Type: text/plain; charset=utf-8\r\n\r\nQuarterly numbers are attached.\r\n';
		h.authFetch.mockResolvedValue(new Response(await encryptArmored(mime)));

		const doc = await emailToSearchDoc(email({ attachments: PGP_MIME_PARTS } as Partial<Email>));

		expect(doc.body.trim()).toBe('Quarterly numbers are attached.');
		expect(h.authFetch).toHaveBeenCalledWith(
			'/api/emails/attachments/download/enc%2Fpart%201/encrypted.asc'
		);
	});

	it('downloads and decrypts a binary PGP/MIME part with an HTML body', async () => {
		const mime =
			'Content-Type: text/html; charset=utf-8\r\n\r\n<p>Board <i>meeting</i> moved</p>\r\n';
		const bytes = await encryptBinary(mime);
		h.authFetch.mockResolvedValue(new Response(new Blob([bytes as Uint8Array<ArrayBuffer>])));

		const doc = await emailToSearchDoc(email({ attachments: PGP_MIME_PARTS } as Partial<Email>));

		expect(doc.body).toBe('Board meeting moved');
	});

	it('falls back to the decrypted text when the PGP/MIME plaintext is not MIME', async () => {
		h.authFetch.mockResolvedValue(new Response(await encryptArmored('just <b>words</b>')));
		const doc = await emailToSearchDoc(email({ attachments: PGP_MIME_PARTS } as Partial<Email>));
		expect(doc.body).toBe('just words');
	});

	it('indexes headers with an empty body when the encrypted part cannot be downloaded', async () => {
		h.authFetch.mockResolvedValue(new Response('nope', { status: 500 }));
		const doc = await emailToSearchDoc(email({ attachments: PGP_MIME_PARTS } as Partial<Email>));
		expect(doc).toMatchObject({ id: 'e1', subject: 'Contract renewal', body: '' });
	});

	it('indexes headers with an empty body when the PGP/MIME part is not for this key', async () => {
		h.authFetch.mockResolvedValue(new Response(await encryptArmored('secret', stranger)));
		const entry = await emailToSearchEntry(
			email({ attachments: PGP_MIME_PARTS } as Partial<Email>)
		);
		expect(entry).toMatchObject({ doc: { id: 'e1', body: '' }, body: 'failed' });
	});

	// A shared snapshot prefers a readable body over a failed one, so the state must be right.
	it('reports how each body was obtained', async () => {
		expect((await emailToSearchEntry(textEmail('Lunch at noon?'))).body).toBe('plain');
		expect((await emailToSearchEntry(textEmail(await encryptArmored('hello')))).body).toBe(
			'decrypted'
		);
		expect((await emailToSearchEntry(textEmail(await encryptArmored('x', stranger)))).body).toBe(
			'failed'
		);
		h.mailPrivateKey = null;
		expect((await emailToSearchEntry(textEmail('plain words'))).body).toBe('failed');
	});

	it('indexes headers with an empty body when the message is not for this key', async () => {
		const armored = await encryptArmored('not for you', stranger);
		const doc = await emailToSearchDoc(textEmail(armored));
		expect(doc).toMatchObject({ id: 'e1', from: 'Bob Builder bob@example.com', body: '' });
	});

	it('indexes nothing from the body while the mail key is unavailable', async () => {
		h.mailPrivateKey = null;
		const doc = await emailToSearchDoc(textEmail('plain words'));
		expect(doc.body).toBe('');
		expect(doc.subject).toBe('Contract renewal');
	});

	it('indexes headers with an empty body when unlocking the key fails', async () => {
		h.ensureMailKey.mockRejectedValue(new Error('vault locked'));
		const doc = await emailToSearchDoc(textEmail('plain words'));
		expect(doc).toMatchObject({ id: 'e1', body: '' });
	});

	it('indexes a plaintext body as is', async () => {
		const doc = await emailToSearchDoc(textEmail('Lunch at noon?'));
		expect(doc.body).toBe('Lunch at noon?');
	});

	it('falls back to the HTML body when there is no text body', async () => {
		const doc = await emailToSearchDoc(
			email({
				htmlBody: [{ partId: 'h' }],
				bodyValues: {
					h: { value: '<html><body><h1>Invoice</h1><p>Due&nbsp;soon</p></body></html>' }
				}
			} as unknown as Partial<Email>)
		);
		expect(doc.body).toBe('Invoice Due soon');
	});

	it('has an empty body when the email carries no body values', async () => {
		const doc = await emailToSearchDoc(email());
		expect(doc.body).toBe('');
	});

	it('caps the indexed body at 50,000 characters', async () => {
		const doc = await emailToSearchDoc(textEmail('a'.repeat(60_000)));
		expect(doc.body).toHaveLength(50_000);
	});

	it('tolerates missing subject and recipients', async () => {
		const doc = await emailToSearchDoc(
			email({ subject: undefined, from: undefined, to: undefined } as unknown as Partial<Email>)
		);
		expect(doc).toEqual({ id: 'e1', subject: '', from: '', to: '', body: '' });
	});
});

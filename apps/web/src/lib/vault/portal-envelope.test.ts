import { describe, expect, it } from 'vitest';
import { NO_REPLY_KEY, openPortalBody, replyKeyOf, sealPortalBody } from './portal-envelope.js';
import { decryptFromPortal, encryptForPortal } from './portal-crypto.js';

const KEY = '-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nsender\n-----END PGP PUBLIC KEY BLOCK-----';

describe('the reply key inside a portal message', () => {
	it('travels inside the blob that only the passphrase opens', async () => {
		const blob = await encryptForPortal(sealPortalBody('<p>Hello</p>', KEY), 'correct horse');
		const opened = openPortalBody(
			await decryptFromPortal(blob.ciphertext, 'correct horse', blob.salt, blob.iv)
		);
		expect(opened).toEqual({ body: '<p>Hello</p>', replyKey: KEY });
	});

	it('gives no reply key for a blob written before the envelope existed', () => {
		expect(openPortalBody('<p>Hello</p>')).toEqual({ body: '<p>Hello</p>' });
		expect(openPortalBody('plain text')).toEqual({ body: 'plain text' });
		// The copy of a reply that the portal page stores for the outside person.
		const reply = JSON.stringify({ text: 'my answer' });
		expect(openPortalBody(reply)).toEqual({ body: reply });
	});

	it('does not take a reply key from something that only looks like the envelope', () => {
		expect(openPortalBody('{not json')).toEqual({ body: '{not json' });
		const other = JSON.stringify({ type: 'something-else', body: 'x', replyKey: KEY });
		expect(openPortalBody(other)).toEqual({ body: other });
		const noBody = JSON.stringify({ type: 'faral-portal-message', v: 1, replyKey: KEY });
		expect(openPortalBody(noBody)).toEqual({ body: noBody });
		for (const replyKey of ['', '   ', 7, null]) {
			expect(
				openPortalBody(JSON.stringify({ type: 'faral-portal-message', v: 1, body: 'x', replyKey }))
			).toEqual({ body: 'x' });
		}
	});

	it('keeps a body that is itself JSON or starts with a brace', () => {
		const body = '{"a":1}';
		expect(openPortalBody(sealPortalBody(body, KEY))).toEqual({ body, replyKey: KEY });
	});
});

describe('the key a reply goes to', () => {
	it('is the reply key of the newest message that carries one', () => {
		expect(replyKeyOf([{ replyKey: 'old' }, { replyKey: 'new' }, {}])).toBe('new');
		expect(replyKeyOf([{ replyKey: 'only' }, {}, {}])).toBe('only');
	});

	it('is nothing when no message carries one, whatever the server names', () => {
		expect(replyKeyOf([])).toBeNull();
		expect(replyKeyOf([{}, { replyKey: undefined }])).toBeNull();
		expect(NO_REPLY_KEY).toContain('Ask the sender');
	});
});

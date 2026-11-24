import { describe, expect, it } from 'vitest';
import { mailEncryptionMark, unencryptedNotice } from './mail-encryption.js';

const received = { inSent: false, sentEncrypted: false, sentPostQuantum: false };
const sent = { inSent: true, signatureValid: null, postQuantum: true };

describe('the shield on an opened message', () => {
	it('is purple for a received message that is signed and post-quantum for everyone', () => {
		expect(mailEncryptionMark({ ...received, signatureValid: true, postQuantum: true })).toEqual({
			level: 'post-quantum'
		});
	});

	it('is green for a received message that is signed and under ordinary PGP', () => {
		expect(mailEncryptionMark({ ...received, signatureValid: true, postQuantum: false })).toEqual({
			level: 'pgp'
		});
	});

	it('is amber when the signature could not be checked, whatever the encryption', () => {
		expect(mailEncryptionMark({ ...received, signatureValid: false, postQuantum: true })).toEqual({
			level: 'unverified'
		});
	});

	// It travelled in the clear: purple would promise more than is true.
	it('is grey for a message that arrived unencrypted, and says how it is stored', () => {
		const pq = mailEncryptionMark({ ...received, signatureValid: null, postQuantum: true });
		expect(pq.level).toBe('stored');
		expect(pq.hint).toContain('Arrived unencrypted');
		expect(pq.hint).toContain('post-quantum');
		const classical = mailEncryptionMark({
			...received,
			signatureValid: undefined,
			postQuantum: false
		});
		expect(classical.level).toBe('stored');
		expect(classical.hint).not.toContain('post-quantum');
	});

	// The sent copy is encrypted to the sender alone; the server's marks say how the
	// recipients got the message.
	it('goes by what the recipients got for a sent copy', () => {
		// The level is what the server recorded at sending; the text says where it comes from.
		const pq = mailEncryptionMark({ ...sent, sentEncrypted: true, sentPostQuantum: true });
		expect(pq.level).toBe('post-quantum');
		expect(pq.hint).toContain('as recorded by the server');
		const pgp = mailEncryptionMark({ ...sent, sentEncrypted: true, sentPostQuantum: false });
		expect(pgp.level).toBe('pgp');
		expect(pgp.hint).toContain('as recorded by the server');
		const mixed = mailEncryptionMark({ ...sent, sentEncrypted: false, sentPostQuantum: false });
		expect(mixed.level).toBe('stored');
		expect(mixed.hint).toContain('Some recipients received this message unencrypted');
	});
});

// A recipient without an encryption key: the composer says who, why, and what to do.
describe('the notice for recipients who are not encrypted to', () => {
	it('says in one short line how many recipients get the message unencrypted', () => {
		expect(unencryptedNotice(['bob@elsewhere.test'], false)).toBe(
			'1 recipient receives this message unencrypted.'
		);
		expect(unencryptedNotice(['bob@elsewhere.test', 'carol@nokey.test'], false)).toBe(
			'2 recipients receive this message unencrypted.'
		);
		expect(unencryptedNotice(['a@x.test', 'b@x.test', 'c@x.test'], false)).toBe(
			'3 recipients receive this message unencrypted.'
		);
	});

	it('says what Secure does when it is on', () => {
		expect(unencryptedNotice(['bob@elsewhere.test'], true)).toBe(
			'1 recipient gets a protected link instead of the message.'
		);
		expect(unencryptedNotice(['a@x.test', 'b@x.test', 'c@x.test'], true)).toBe(
			'3 recipients get a protected link instead of the message.'
		);
	});

	it('says nothing when everyone is encrypted to', () => {
		expect(unencryptedNotice([], false)).toBe('');
	});
});

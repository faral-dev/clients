import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';
import * as pgp from 'openpgp';
import { decryptMailContent } from './mail-content.js';

describe('mail content before sender-key discovery', () => {
	it.each(['inline', 'mime-armored', 'mime-binary'] as const)(
		'keeps a signed %s message unverified when the sender key is unavailable',
		async (format) => {
			const pair = await pgp.generateKey({
				type: 'ecc',
				curve: 'curve25519Legacy',
				userIDs: [{ email: 'sender@example.test' }],
				format: 'object'
			});
			const message = await pgp.createMessage({
				text: 'Content-Type: text/plain\r\n\r\nprivate hello'
			});
			const encrypted = await pgp.encrypt({
				message,
				encryptionKeys: pair.publicKey,
				signingKeys: pair.privateKey,
				format: 'binary'
			});
			const armor = await pgp.encrypt({
				message: await pgp.createMessage({ text: 'Content-Type: text/plain\r\n\r\nprivate hello' }),
				encryptionKeys: pair.publicKey,
				signingKeys: pair.privateKey,
				format: 'armored'
			});
			const result = await decryptMailContent(
				format === 'inline' ? armor : '',
				format === 'mime-binary'
					? encrypted
					: format === 'mime-armored'
						? new TextEncoder().encode(armor)
						: undefined,
				[pair.privateKey]
			);
			expect(result.html).toContain('private hello');
			expect(result.hasPGPSignature).toBe(true);
			expect(result.signatureValid).toBe(false);
		}
	);
	it('does not invent a sender signature on an unsigned encrypted copy', async () => {
		const pair = await pgp.generateKey({
			type: 'ecc',
			curve: 'curve25519Legacy',
			userIDs: [{ email: 'reader@example.test' }],
			format: 'object'
		});
		const encrypted = await pgp.encrypt({
			message: await pgp.createMessage({ text: 'hello' }),
			encryptionKeys: pair.publicKey
		});
		const result = await decryptMailContent(encrypted, undefined, [pair.privateKey]);
		expect(result.signatureValid).toBeNull();
		expect(result.hasPGPSignature).toBe(false);
	});
});

// Captured from mobile sendMail with no attachments, including its HTML signature.
it('renders the mobile MIME payload after PGP/MIME delivery', async () => {
	const wire = readFileSync(new URL('./fixtures/sent_no_attachments.eml', import.meta.url), 'utf8');
	const pair = await pgp.generateKey({
		type: 'ecc',
		curve: 'curve25519Legacy',
		userIDs: [{ email: 'reader@example.test' }],
		format: 'object'
	});
	const armor = await pgp.encrypt({
		message: await pgp.createMessage({ text: wire }),
		encryptionKeys: pair.publicKey,
		signingKeys: pair.privateKey,
		format: 'armored'
	});
	const result = await decryptMailContent('', new TextEncoder().encode(armor), [pair.privateKey]);
	expect(result.html).toContain('Hello web');
	expect(result.html).toContain(
		"font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.5;"
	);
	expect(result.html).toContain('<b>Ada</b>');
	expect(result.html).not.toContain('Content-Type:');
	expect(result.html).not.toContain('"text":');
	expect(result.attachments).toEqual([]);
	expect(result.hasPGPSignature).toBe(true);
});

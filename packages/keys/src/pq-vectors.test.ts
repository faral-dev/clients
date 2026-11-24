/**
 * Version 6 keys and post-quantum key statements
 * (docs/designs/openpgp-v6-and-pq-signatures.md).
 *
 * `internal/kms/testdata/pq_signatures.json` holds one set per OpenPGP library in use: this one
 * (openpgpjs), the server's (go-crypto) and the mobile library (sequoia). Every library must
 * read every set; `internal/kms/pq_vectors_test.go` and `packages/crypto/tests/pq_vectors.rs`
 * run the same checks.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import * as openpgp from 'openpgp';
import {
	CERT_PURPOSE,
	CertificationError,
	openCertification,
	verifyCertification
} from './certify.js';

interface VectorSet {
	owner: string;
	master_public_key: string;
	mail_public_key: string;
	content_public_key: string;
	content_private_key: string;
	mail_certification: string;
	content_certification: string;
	forged_content_certification: string;
	plaintext: string;
	encrypted_to_content_key: string;
}

const all = JSON.parse(
	readFileSync(new URL('./testdata/pq_signatures.json', import.meta.url), 'utf8')
) as Record<string, VectorSet>;
const bytes = (base64: string) => new Uint8Array(Buffer.from(base64, 'base64'));

describe.each(['openpgpjs', 'go-crypto', 'sequoia'])(
	'post-quantum statements made by %s',
	(generator) => {
		const set = all[generator];

		it('has a version 6 Master key with an ML-DSA-65 with Ed25519 primary', async () => {
			const master = await openpgp.readKey({ armoredKey: set.master_public_key });
			expect(master.keyPacket.version).toBe(6);
			expect(master.keyPacket.algorithm).toBe(30);
		});

		it('verifies the statements for the Mail key and the Content key', async () => {
			const master = await openpgp.readKey({ armoredKey: set.master_public_key });
			const mail = await verifyCertification(bytes(set.mail_certification), master, {
				owner: set.owner,
				purpose: CERT_PURPOSE.mailKey,
				ref: set.owner,
				publicKeyArmor: set.mail_public_key
			});
			expect(mail.owner).toBe(set.owner);
			const content = await verifyCertification(bytes(set.content_certification), master, {
				owner: set.owner,
				purpose: CERT_PURPOSE.contentKey,
				ref: '',
				publicKeyArmor: set.content_public_key
			});
			expect(content.purpose).toBe(CERT_PURPOSE.contentKey);
		});

		it('refuses a statement signed by another key, and one changed after signing', async () => {
			const master = await openpgp.readKey({ armoredKey: set.master_public_key });
			await expect(
				openCertification(bytes(set.forged_content_certification), master)
			).rejects.toThrow(CertificationError);
			const tampered = bytes(set.mail_certification);
			tampered[tampered.length - 10] ^= 1;
			await expect(openCertification(tampered, master)).rejects.toThrow(CertificationError);
		});

		it('decrypts and verifies a message for the version 6 Content key', async () => {
			const result = await openpgp.decrypt({
				message: await openpgp.readMessage({ binaryMessage: bytes(set.encrypted_to_content_key) }),
				decryptionKeys: await openpgp.readPrivateKey({ armoredKey: set.content_private_key }),
				verificationKeys: await openpgp.readKey({ armoredKey: set.content_public_key }),
				expectSigned: true
			});
			expect(result.data).toBe(set.plaintext);
		});
	}
);

// The vectors are one set, read by this package and by the server's tests. This package holds
// its own copy so that it tests on its own. Where the server's copy is present (the private
// repository), the two must be the same file.
describe('the vector file', () => {
	const servers = new URL('../../../internal/kms/testdata/pq_signatures.json', import.meta.url);
	it.runIf(existsSync(servers))('is the same as the copy the server tests read', () => {
		expect(readFileSync(new URL('./testdata/pq_signatures.json', import.meta.url), 'utf8')).toBe(
			readFileSync(servers, 'utf8')
		);
	});
});

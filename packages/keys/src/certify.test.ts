import { beforeAll, describe, expect, it } from 'vitest';
import * as openpgp from 'openpgp';
import { writeFileSync } from 'node:fs';
import { generateOrgKeyPair } from './keygen.js';
import { generateMailKeyPair, generatePostQuantumKeyPair } from './post-quantum.js';
import {
	CERT_PURPOSE,
	CertificationError,
	certifyAccountKeys,
	certifyKey,
	fingerprintOf,
	isPostQuantumSigningKey,
	ML_DSA_65_ED25519,
	openCertification,
	verifyCertification,
	type ExpectedKey
} from './certify.js';

const OWNER = 'anna@example.test';

// An account as it is made: a version 6 Master key and Content key that sign with ML-DSA-65
// with Ed25519, and a version 4 Mail key with a classical and an ML-KEM subkey.
async function account(name = 'Anna', email = OWNER) {
	const master = await generatePostQuantumKeyPair(name, `master+${email}`);
	const mail = await generateMailKeyPair(name, email);
	const content = await generatePostQuantumKeyPair(name, `content+${email}`);
	return {
		masterPrivateArmor: master.privateKeyArmor,
		masterPrivate: await openpgp.readPrivateKey({ armoredKey: master.privateKeyArmor }),
		masterPublic: await openpgp.readKey({ armoredKey: master.publicKeyArmor }),
		masterPublicArmor: master.publicKeyArmor,
		mail,
		content
	};
}

type Account = Awaited<ReturnType<typeof account>>;

/** A key of the kind accounts had before: version 4, Ed25519, one classical subkey. */
async function classicalKeyPair(name: string, email: string) {
	const { privateKey, publicKey } = await openpgp.generateKey({
		type: 'ecc',
		curve: 'curve25519Legacy',
		userIDs: [{ name, email }],
		format: 'armored'
	});
	return { privateKeyArmor: privateKey, publicKeyArmor: publicKey };
}

describe('key certification', () => {
	// The tests only read these keys; making them once keeps ML-DSA key generation out of each test.
	let a: Account;
	let server: Account;
	beforeAll(async () => {
		a = await account();
		// The attacker's set: other keys under the same name and address.
		server = await account('Anna', OWNER);
	});

	it('a certified Mail key verifies against the Master key and says what it is', async () => {
		const expected: ExpectedKey = {
			owner: OWNER,
			purpose: CERT_PURPOSE.mailKey,
			ref: 'Alias@Example.Test',
			publicKeyArmor: a.mail.publicKeyArmor
		};
		const cert = await certifyKey(a.masterPrivate, expected, new Date('2026-11-17T00:00:00Z'));

		const statement = await verifyCertification(cert, a.masterPublic, expected);
		expect(statement).toEqual({
			type: 'faral-key-certification',
			v: 1,
			owner: OWNER,
			purpose: 'mail-key',
			ref: 'alias@example.test',
			fingerprint: await fingerprintOf(a.mail.publicKeyArmor),
			created: 1794873600
		});
	});

	it('the Content key has no address, whatever the caller passes', async () => {
		const cert = await certifyKey(a.masterPrivate, {
			owner: OWNER,
			purpose: CERT_PURPOSE.contentKey,
			ref: 'ignored',
			publicKeyArmor: a.content.publicKeyArmor
		});
		const statement = await verifyCertification(cert, a.masterPublic, {
			owner: ' Anna@Example.Test ',
			purpose: CERT_PURPOSE.contentKey,
			ref: '',
			publicKeyArmor: a.content.publicKeyArmor
		});
		expect(statement.ref).toBe('');
	});

	it('an organization key is certified for its organization id', async () => {
		const org = await generateOrgKeyPair('Acme', 'org@example.test');
		const expected: ExpectedKey = {
			owner: OWNER,
			purpose: CERT_PURPOSE.orgKey,
			ref: 'ABCD-1234',
			publicKeyArmor: org.publicKeyArmor
		};
		const cert = await certifyKey(a.masterPrivate, expected);
		expect((await verifyCertification(cert, a.masterPublic, expected)).ref).toBe('abcd-1234');
		await expect(
			verifyCertification(cert, a.masterPublic, { ...expected, ref: 'other-org' })
		).rejects.toThrow(/another organization/);
	});

	it('certifies the keys of a new account in one go, ready to upload', async () => {
		const master = { privateKeyArmor: a.masterPrivateArmor, publicKeyArmor: a.masterPublicArmor };
		const mail = a.mail;
		const org = await generateOrgKeyPair('Acme', 'org@example.test');
		const set = await certifyAccountKeys({
			masterPrivateKeyArmor: master.privateKeyArmor,
			masterPublicKeyArmor: master.publicKeyArmor,
			owner: ' Anna@Example.Test ',
			keys: [
				{
					purpose: CERT_PURPOSE.mailKey,
					ref: 'Anna@Example.Test',
					publicKeyArmor: mail.publicKeyArmor
				},
				{ purpose: CERT_PURPOSE.orgKey, ref: 'ORG-1', publicKeyArmor: org.publicKeyArmor }
			]
		});
		expect(set.master_public_key).toBe(master.publicKeyArmor);
		expect(set.key_certifications.map((c) => [c.purpose, c.ref])).toEqual([
			['mail-key', OWNER],
			['org-key', 'org-1']
		]);

		const masterPublic = await openpgp.readKey({ armoredKey: master.publicKeyArmor });
		const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));
		await verifyCertification(bytes(set.key_certifications[0].certification), masterPublic, {
			owner: OWNER,
			purpose: CERT_PURPOSE.mailKey,
			ref: OWNER,
			publicKeyArmor: mail.publicKeyArmor
		});
		await verifyCertification(bytes(set.key_certifications[1].certification), masterPublic, {
			owner: OWNER,
			purpose: CERT_PURPOSE.orgKey,
			ref: 'org-1',
			publicKeyArmor: org.publicKeyArmor
		});
	});

	it('refuses a certification for another account, kind of key, address or key', async () => {
		const base: ExpectedKey = {
			owner: OWNER,
			purpose: CERT_PURPOSE.mailKey,
			ref: OWNER,
			publicKeyArmor: a.mail.publicKeyArmor
		};
		const cert = await certifyKey(a.masterPrivate, base);

		const cases: [string, ExpectedKey][] = [
			['another account', { ...base, owner: 'eve@example.test' }],
			['another kind of key', { ...base, purpose: CERT_PURPOSE.contentKey, ref: '' }],
			['another address', { ...base, ref: 'other@example.test' }],
			['another key', { ...base, publicKeyArmor: a.content.publicKeyArmor }]
		];
		for (const [reason, expected] of cases) {
			await expect(verifyCertification(cert, a.masterPublic, expected), reason).rejects.toThrow(
				new RegExp(reason)
			);
			await expect(
				verifyCertification(cert, a.masterPublic, expected),
				reason
			).rejects.toBeInstanceOf(CertificationError);
		}
	});

	// The attack this exists for: the server makes its own key and its own "certification".
	it('refuses a certification signed by another Master key', async () => {
		const expected: ExpectedKey = {
			owner: OWNER,
			purpose: CERT_PURPOSE.contentKey,
			ref: '',
			publicKeyArmor: server.content.publicKeyArmor
		};
		const forged = await certifyKey(server.masterPrivate, expected);
		await expect(verifyCertification(forged, a.masterPublic, expected)).rejects.toThrow(
			/not signed by this Master key/
		);
	});

	it('refuses bytes that are not a signed statement', async () => {
		const expected: ExpectedKey = {
			owner: OWNER,
			purpose: CERT_PURPOSE.contentKey,
			ref: '',
			publicKeyArmor: a.content.publicKeyArmor
		};
		await expect(
			verifyCertification(new Uint8Array([1, 2, 3]), a.masterPublic, expected)
		).rejects.toBeInstanceOf(CertificationError);

		const sign = async (text: string) =>
			(await openpgp.sign({
				message: await openpgp.createMessage({ text }),
				signingKeys: a.masterPrivate,
				format: 'binary'
			})) as Uint8Array;
		await expect(
			verifyCertification(await sign('not json'), a.masterPublic, expected)
		).rejects.toThrow(/not a statement/);
		await expect(verifyCertification(await sign('null'), a.masterPublic, expected)).rejects.toThrow(
			/unknown type or version/
		);
		await expect(
			verifyCertification(
				await sign(JSON.stringify({ type: 'faral-key-certification', v: 2 })),
				a.masterPublic,
				expected
			)
		).rejects.toThrow(/unknown type or version/);
	});

	it('refuses when the served key cannot be read', async () => {
		const good: ExpectedKey = {
			owner: OWNER,
			purpose: CERT_PURPOSE.contentKey,
			ref: '',
			publicKeyArmor: a.content.publicKeyArmor
		};
		const cert = await certifyKey(a.masterPrivate, good);
		await expect(
			verifyCertification(cert, a.masterPublic, { ...good, publicKeyArmor: 'garbage' })
		).rejects.toThrow(/cannot be read/);
	});

	// A key that signs for other keys is post-quantum, and so is its signature.
	describe('the kind of key that signs', () => {
		const about = (publicKeyArmor: string): ExpectedKey => ({
			owner: OWNER,
			purpose: CERT_PURPOSE.mailKey,
			ref: OWNER,
			publicKeyArmor
		});

		it('accepts a statement of a version 6 ML-DSA-65 with Ed25519 key, whose signature is of that kind', async () => {
			expect(a.masterPublic.keyPacket.version).toBe(6);
			expect(a.masterPublic.keyPacket.algorithm).toBe(ML_DSA_65_ED25519);
			expect(isPostQuantumSigningKey(a.masterPublic)).toBe(true);
			const cert = await certifyKey(a.masterPrivate, about(a.mail.publicKeyArmor));
			const signature = await (
				await openpgp.verify({
					message: await openpgp.readMessage({ binaryMessage: cert }),
					verificationKeys: a.masterPublic
				})
			).signatures[0].signature;
			expect(signature.packets.map((p) => p.publicKeyAlgorithm)).toEqual([ML_DSA_65_ED25519]);

			// No signer kind is passed: this is the default.
			await expect(
				verifyCertification(cert, a.masterPublic, about(a.mail.publicKeyArmor))
			).resolves.toMatchObject({ owner: OWNER, purpose: 'mail-key' });
			await expect(openCertification(cert, a.masterPublic)).resolves.toMatchObject({
				type: 'faral-key-certification',
				v: 1
			});
		});

		it('refuses a statement of a version 4 Ed25519 key although its signature verifies, and accepts it from a Mail key signer', async () => {
			const old = await classicalKeyPair('Anna', OWNER);
			const oldPrivate = await openpgp.readPrivateKey({ armoredKey: old.privateKeyArmor });
			const oldPublic = await openpgp.readKey({ armoredKey: old.publicKeyArmor });
			expect(oldPublic.keyPacket.version).toBe(4);
			expect(isPostQuantumSigningKey(oldPublic)).toBe(false);
			const cert = await certifyKey(oldPrivate, about(a.mail.publicKeyArmor));

			// The signature itself is good: the refusal is about the kind of key.
			const plain = await openpgp.verify({
				message: await openpgp.readMessage({ binaryMessage: cert }),
				verificationKeys: oldPublic,
				expectSigned: true
			});
			await expect(plain.signatures[0].verified).resolves.toBe(true);

			for (const refused of [
				verifyCertification(cert, oldPublic, about(a.mail.publicKeyArmor)),
				openCertification(cert, oldPublic),
				openCertification(cert, oldPublic, {}),
				openCertification(cert, oldPublic, { mailKeySigner: false })
			]) {
				await expect(refused).rejects.toBeInstanceOf(CertificationError);
				await expect(refused).rejects.toThrow(/a kind that Faral does not accept/);
			}

			// The one exception: a Mail key or a mailbox key that signs for the key that replaces it.
			await expect(
				verifyCertification(cert, oldPublic, about(a.mail.publicKeyArmor), { mailKeySigner: true })
			).resolves.toMatchObject({
				owner: OWNER,
				fingerprint: await fingerprintOf(a.mail.publicKeyArmor)
			});
			await expect(
				openCertification(cert, oldPublic, { mailKeySigner: true })
			).resolves.toMatchObject({ purpose: 'mail-key' });
		});

		it('refuses a statement of a Mail key by default, and accepts it as a Mail key signer', async () => {
			const mailPrivate = await openpgp.readPrivateKey({ armoredKey: a.mail.privateKeyArmor });
			const mailPublic = await openpgp.readKey({ armoredKey: a.mail.publicKeyArmor });
			const next = await generateMailKeyPair('Anna', OWNER);
			const cert = await certifyKey(mailPrivate, about(next.publicKeyArmor));
			await expect(
				verifyCertification(cert, mailPublic, about(next.publicKeyArmor))
			).rejects.toBeInstanceOf(CertificationError);
			await expect(
				verifyCertification(cert, mailPublic, about(next.publicKeyArmor), { mailKeySigner: true })
			).resolves.toBeDefined();
		});

		it('refuses a version 6 key that does not sign with ML-DSA', async () => {
			const v6 = await openpgp.generateKey({
				type: 'curve25519',
				userIDs: [{ name: 'Anna', email: OWNER }],
				format: 'object',
				config: { v6Keys: true }
			});
			expect(v6.publicKey.keyPacket.version).toBe(6);
			expect(isPostQuantumSigningKey(v6.publicKey)).toBe(false);
			const cert = await certifyKey(v6.privateKey, about(a.mail.publicKeyArmor));
			await expect(
				verifyCertification(cert, v6.publicKey, about(a.mail.publicKeyArmor))
			).rejects.toBeInstanceOf(CertificationError);
		});

		// Being a Mail key signer lifts the rule about the kind of key and nothing else.
		it('still checks the signature and the statement of a Mail key signer', async () => {
			const mailPrivate = await openpgp.readPrivateKey({ armoredKey: a.mail.privateKeyArmor });
			const otherMail = await generateMailKeyPair('Eve', 'eve@example.test');
			const next = await generateMailKeyPair('Anna', OWNER);
			const cert = await certifyKey(mailPrivate, about(next.publicKeyArmor));
			await expect(
				verifyCertification(
					cert,
					await openpgp.readKey({ armoredKey: otherMail.publicKeyArmor }),
					about(next.publicKeyArmor),
					{ mailKeySigner: true }
				)
			).rejects.toThrow(/not signed by this Master key/);
			await expect(
				verifyCertification(
					cert,
					await openpgp.readKey({ armoredKey: a.mail.publicKeyArmor }),
					about(otherMail.publicKeyArmor),
					{ mailKeySigner: true }
				)
			).rejects.toThrow(/another key/);
		});
	});

	// The same certification must verify in Go (internal/kms). Regenerate with
	// WRITE_CERT_FIXTURE=<path> npx vitest run src/certify.test.ts
	it.skipIf(!process.env.WRITE_CERT_FIXTURE)('writes a fixture for the server tests', async () => {
		const other = await account('Eve', 'eve@example.test');
		const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
		const ORG_ID = '7b0e8c2e-0c3a-4a52-9a11-2f3b6a1d9c10';
		// An organization key as the apps make it: its only encryption subkey is ML-KEM. The
		// server must read such a key, and verify what it signs.
		const org = await generateOrgKeyPair('Acme', 'org@example.test');
		const orgPrivate = await openpgp.readPrivateKey({ armoredKey: org.privateKeyArmor });
		// A mailbox key is a Mail key: version 4, Ed25519, a classical and an ML-KEM subkey.
		const resource = await generateMailKeyPair('Support', 'support@example.test');
		// The mailbox's owner replaces its key twice. Each new key is signed for with the key
		// before it, in the organization's words (docs/designs/mail-key-rollover.md). Those
		// statements carry an Ed25519 signature: a mailbox key is what signs them.
		const second = await generateMailKeyPair('Support', 'support@example.test');
		const third = await generateMailKeyPair('Support', 'support@example.test');
		// A calendar key is read only by Faral's apps: version 6, ML-DSA with Ed25519, ML-KEM only.
		const CALENDAR_ID = '0a6e1f4c-52d1-4c1b-9d0e-6f3b1a2c4d5e';
		const calendar = await generatePostQuantumKeyPair('Team', 'resource+calendar@faral.local');
		const succeed = async (
			signerArmor: string,
			publicKeyArmor: string,
			ref = 'support@example.test'
		) =>
			b64(
				await certifyKey(await openpgp.readPrivateKey({ armoredKey: signerArmor }), {
					owner: ORG_ID,
					purpose: CERT_PURPOSE.resourceKey,
					ref,
					publicKeyArmor
				})
			);
		const mail: ExpectedKey = {
			owner: OWNER,
			purpose: CERT_PURPOSE.mailKey,
			ref: OWNER,
			publicKeyArmor: a.mail.publicKeyArmor
		};
		const content: ExpectedKey = {
			owner: OWNER,
			purpose: CERT_PURPOSE.contentKey,
			ref: '',
			publicKeyArmor: a.content.publicKeyArmor
		};
		writeFileSync(
			process.env.WRITE_CERT_FIXTURE!,
			JSON.stringify(
				{
					owner: OWNER,
					master_public_key: a.masterPublicArmor,
					other_master_public_key: other.masterPublicArmor,
					mail_public_key: a.mail.publicKeyArmor,
					content_public_key: a.content.publicKeyArmor,
					mail_certification: b64(
						await certifyKey(a.masterPrivate, mail, new Date('2026-11-17T00:00:00Z'))
					),
					content_certification: b64(
						await certifyKey(a.masterPrivate, content, new Date('2026-11-17T00:00:00Z'))
					),
					// Signed by another account's Master key, claiming to be this account's Content key.
					forged_content_certification: b64(
						await certifyKey(other.masterPrivate, content, new Date('2026-11-17T00:00:00Z'))
					),
					// An organization key, certified by this account as one of its administrators.
					org_id: ORG_ID,
					org_public_key: org.publicKeyArmor,
					org_certification: b64(
						await certifyKey(a.masterPrivate, {
							owner: OWNER,
							purpose: CERT_PURPOSE.orgKey,
							ref: ORG_ID,
							publicKeyArmor: org.publicKeyArmor
						})
					),
					// The same administrator's statement about a key the organization does not have.
					// A mailbox key, vouched for by the organization key: signed with the organization
					// PRIVATE key, owner the organization id, ref the mailbox address.
					resource_address: 'support@example.test',
					resource_public_key: resource.publicKeyArmor,
					resource_certification: b64(
						await certifyKey(orgPrivate, {
							owner: ORG_ID,
							purpose: CERT_PURPOSE.resourceKey,
							ref: 'support@example.test',
							publicKeyArmor: resource.publicKeyArmor
						})
					),
					// The same statement signed by something that is not the organization key.
					resource_certification_forged: b64(
						await certifyKey(a.masterPrivate, {
							owner: ORG_ID,
							purpose: CERT_PURPOSE.resourceKey,
							ref: 'support@example.test',
							publicKeyArmor: resource.publicKeyArmor
						})
					),
					resource_second_public_key: second.publicKeyArmor,
					resource_third_public_key: third.publicKeyArmor,
					resource_succession_second: await succeed(
						resource.privateKeyArmor,
						second.publicKeyArmor
					),
					resource_succession_third: await succeed(second.privateKeyArmor, third.publicKeyArmor),
					// Each of these must be refused for the second key: signed by a key that is not
					// the one before it, and a statement for another address.
					resource_succession_forged: await succeed(third.privateKeyArmor, second.publicKeyArmor),
					resource_succession_other_address: await succeed(
						resource.privateKeyArmor,
						second.publicKeyArmor,
						'sales@example.test'
					),
					// A shared calendar's key, vouched for by the organization key. A calendar has no
					// address: the statement is about its resource id, under its own purpose.
					calendar_resource_id: CALENDAR_ID,
					calendar_public_key: calendar.publicKeyArmor,
					calendar_certification: b64(
						await certifyKey(orgPrivate, {
							owner: ORG_ID,
							purpose: CERT_PURPOSE.calendarKey,
							ref: CALENDAR_ID,
							publicKeyArmor: calendar.publicKeyArmor
						})
					),
					// Each of these must be refused for that calendar: a statement about another
					// calendar, and a mailbox statement that names the calendar's id as its address.
					calendar_certification_other_id: b64(
						await certifyKey(orgPrivate, {
							owner: ORG_ID,
							purpose: CERT_PURPOSE.calendarKey,
							ref: '11111111-1111-4111-8111-111111111111',
							publicKeyArmor: calendar.publicKeyArmor
						})
					),
					calendar_certification_as_mailbox: b64(
						await certifyKey(orgPrivate, {
							owner: ORG_ID,
							purpose: CERT_PURPOSE.resourceKey,
							ref: CALENDAR_ID,
							publicKeyArmor: calendar.publicKeyArmor
						})
					),
					org_certification_other_key: b64(
						await certifyKey(a.masterPrivate, {
							owner: OWNER,
							purpose: CERT_PURPOSE.orgKey,
							ref: ORG_ID,
							publicKeyArmor: a.content.publicKeyArmor
						})
					)
				},
				null,
				1
			) + '\n'
		);
	});
});

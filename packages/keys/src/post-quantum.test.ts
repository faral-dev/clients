import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as openpgp from 'openpgp';
import { CERT_PURPOSE, certifyKey, ML_DSA_65_ED25519, verifyCertification } from './certify.js';
import { encryptChildKey, generateOrgKeyPair, isPostQuantumKey } from './keygen.js';
import {
	addPostQuantumSubkeyToMailKey,
	generateMailKeyPair,
	generatePostQuantumKeyPair,
	postQuantumEncryptionKeyIDs,
	authorizeRewrap,
	encryptedDataOffset,
	REWRAP_KIND,
	hasPostQuantumSubkey,
	isEncryptedTo,
	isFaralOnlyKey,
	isPostQuantumMessage,
	postQuantumPublicKey,
	recipientAlgorithms as recipientAlgorithmsOf,
	rewrapToKey
} from './post-quantum.js';

// Post-quantum encryption for what is wrapped to the organization key (stage 4 of
// docs/research/encryption-design-review.md). The OpenPGP library is Proton's fork of
// OpenPGP.js, which implements RFC 9980; upstream 6.x does not, and encrypts to the classical
// subkey without an error.

const vector = (name: string) =>
	readFileSync(new URL(`./testdata/rfc9980/${name}.asc`, import.meta.url), 'utf8');
const recipientAlgorithms = (message: Awaited<ReturnType<typeof openpgp.readMessage>>) =>
	message.packets
		.filterByTag(openpgp.enums.packet.publicKeyEncryptedSessionKey)
		.map((p) => (p as unknown as { publicKeyAlgorithm: number }).publicKeyAlgorithm);
const ML_KEM = openpgp.enums.publicKey.pqc_mlkem_x25519;

/**
 * A key of the kind Faral made before, and that outside PGP software still makes: version 4,
 * Ed25519, one classical X25519 subkey. No Faral key is of this kind any more; the tests use it
 * for an outside correspondent's key and for what must be refused.
 */
async function classicalKeyPair(name: string, email: string) {
	const { privateKey, publicKey } = await openpgp.generateKey({
		type: 'ecc',
		curve: 'curve25519Legacy',
		userIDs: [{ name, email }],
		format: 'armored'
	});
	const fingerprint = (await openpgp.readKey({ armoredKey: publicKey }))
		.getFingerprint()
		.toUpperCase();
	return { privateKeyArmor: privateKey, publicKeyArmor: publicKey, fingerprint };
}

// RFC 9980 appendix A.2: a v4 key with an ML-KEM-768+X25519 subkey, and two messages to it.
// These are the published vectors; a library that reads them agrees with the standard.
describe('RFC 9980 test vectors', () => {
	it.each([
		['A.2.3', 'SEIPD v1'],
		['A.2.4', 'SEIPD v2']
	])('decrypts %s (%s) with the key of A.2.1', async (name) => {
		const key = await openpgp.readPrivateKey({ armoredKey: vector('A.2.1') });
		const message = await openpgp.readMessage({ armoredMessage: vector(name) });
		expect(recipientAlgorithms(message)).toEqual([ML_KEM]);
		const { data } = await openpgp.decrypt({ message, decryptionKeys: key });
		expect(data).toBe('Testing\n');
	});

	it('reads the public key of A.2.2 as a key with an ML-KEM subkey', async () => {
		const key = await openpgp.readKey({ armoredKey: vector('A.2.2') });
		expect(key.keyPacket.version).toBe(4);
		expect(key.subkeys.map((s) => s.keyPacket.algorithm)).toContain(ML_KEM);
	});
});

describe('an organization key', () => {
	it('is a version 6 key that signs with ML-DSA-65 with Ed25519 and whose only encryption subkey is ML-KEM-768 with X25519', async () => {
		const org = await generateOrgKeyPair('Acme', 'org@acme.test');
		const key = await openpgp.readKey({ armoredKey: org.publicKeyArmor });
		expect(key.keyPacket.version).toBe(6);
		expect(key.keyPacket.algorithm).toBe(30);
		expect(key.subkeys.map((s) => s.keyPacket.algorithm)).toEqual([ML_KEM]);
		expect(org.fingerprint).toBe(key.getFingerprint().toUpperCase());
		expect(await isPostQuantumKey(org.publicKeyArmor)).toBe(true);
	});

	// What is escrowed to it has exactly one recipient packet, for the ML-KEM subkey. A second,
	// classical packet would leave the ciphertext only as strong as that one.
	it('takes one ML-KEM recipient packet per message, and opens it', async () => {
		const org = await generateOrgKeyPair('Acme', 'org@acme.test');
		const armored = new TextDecoder().decode(
			await encryptChildKey(org.publicKeyArmor, 'a member master key')
		);
		const message = await openpgp.readMessage({ armoredMessage: armored });
		expect(recipientAlgorithms(message)).toEqual([ML_KEM]);
		const { data } = await openpgp.decrypt({
			message: await openpgp.readMessage({ armoredMessage: armored }),
			decryptionKeys: await openpgp.readPrivateKey({ armoredKey: org.privateKeyArmor })
		});
		expect(data).toBe('a member master key');
	});

	// The organization key also signs: it vouches for mailbox keys.
	it('still signs statements that verify against its public key', async () => {
		const org = await generateOrgKeyPair('Acme', 'org@acme.test');
		const mailbox = await generateMailKeyPair('Team', 'team@acme.test');
		const statement = await certifyKey(
			await openpgp.readPrivateKey({ armoredKey: org.privateKeyArmor }),
			{
				owner: 'org-1',
				purpose: CERT_PURPOSE.resourceKey,
				ref: 'team@acme.test',
				publicKeyArmor: mailbox.publicKeyArmor
			}
		);
		await expect(
			verifyCertification(statement, await openpgp.readKey({ armoredKey: org.publicKeyArmor }), {
				owner: 'org-1',
				purpose: CERT_PURPOSE.resourceKey,
				ref: 'team@acme.test',
				publicKeyArmor: mailbox.publicKeyArmor
			})
		).resolves.toBeDefined();
	});

	it('is told apart from a classical key', async () => {
		const classical = await classicalKeyPair('Anna', 'anna@acme.test');
		expect(await isPostQuantumKey(classical.publicKeyArmor)).toBe(false);
	});
});

// A Master key, a Content key, an organization key and a shared calendar key are of one kind,
// and a key of another kind in their place is refused (trust.ts).
describe('a key that only Faral reads', () => {
	it('is what generatePostQuantumKeyPair makes', async () => {
		const made = await generatePostQuantumKeyPair('Anna', 'content+anna@acme.test');
		expect(await isFaralOnlyKey(made.publicKeyArmor)).toBe(true);
		// The private key is the same key.
		expect(await isFaralOnlyKey(made.privateKeyArmor)).toBe(true);
		const key = await openpgp.readKey({ armoredKey: made.publicKeyArmor });
		expect(key.keyPacket.version).toBe(6);
		expect(key.keyPacket.algorithm).toBe(ML_DSA_65_ED25519);
		expect(key.subkeys.map((sub) => sub.keyPacket.algorithm)).toEqual([ML_KEM]);
	});

	it('is not a Mail key: version 4, Ed25519, and a classical subkey next to the ML-KEM one', async () => {
		const mail = await generateMailKeyPair('Anna', 'anna@acme.test');
		expect(await isFaralOnlyKey(mail.publicKeyArmor)).toBe(false);
		// Not with the classical subkey taken away either: the primary key is still Ed25519.
		expect(await isPostQuantumKey(await postQuantumPublicKey(mail.publicKeyArmor))).toBe(true);
		expect(await isFaralOnlyKey(await postQuantumPublicKey(mail.publicKeyArmor))).toBe(false);
	});

	it('is not a plain version 4 key', async () => {
		const classical = await classicalKeyPair('Anna', 'content+anna@acme.test');
		expect(await isFaralOnlyKey(classical.publicKeyArmor)).toBe(false);
	});

	it('is not a version 6 key of another algorithm, or a post-quantum primary key without an encryption subkey', async () => {
		const v6 = await openpgp.generateKey({
			type: 'curve25519',
			userIDs: [{ name: 'Anna', email: 'anna@acme.test' }],
			format: 'armored',
			config: { v6Keys: true }
		});
		expect((await openpgp.readKey({ armoredKey: v6.publicKey })).keyPacket.version).toBe(6);
		expect(await isFaralOnlyKey(v6.publicKey)).toBe(false);

		const made = await generatePostQuantumKeyPair('Anna', 'content+anna@acme.test');
		const bare = await openpgp.readKey({ armoredKey: made.publicKeyArmor });
		bare.subkeys = [];
		expect(await isFaralOnlyKey(bare.armor())).toBe(false);
	});

	it('is not something that cannot be read as a key', async () => {
		expect(await isFaralOnlyKey('garbage')).toBe(false);
		expect(await isFaralOnlyKey('')).toBe(false);
		expect(
			await isFaralOnlyKey(
				'-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nAAAA\n-----END PGP PUBLIC KEY BLOCK-----'
			)
		).toBe(false);
	});
});

// A Mail key that was made without the ML-KEM subkey gets it added. Nothing that names the key
// changes.
describe('the public key to hand out', () => {
	it('has only the ML-KEM subkey, and there is none for a key without the subkey', async () => {
		const mail = await generateMailKeyPair('Anna', 'anna@acme.test');
		const pq = await openpgp.readKey({
			armoredKey: await postQuantumPublicKey(mail.privateKeyArmor)
		});
		expect(pq.isPrivate()).toBe(false);
		expect(pq.getFingerprint().toUpperCase()).toBe(mail.fingerprint);
		expect(pq.subkeys.map((sub) => sub.keyPacket.algorithm)).toEqual([ML_KEM]);

		const old = await classicalKeyPair('Anna', 'anna@acme.test');
		await expect(postQuantumPublicKey(old.publicKeyArmor)).rejects.toThrow(
			'no post-quantum subkey'
		);
	});

	it('a statement about a Mail key still verifies after the subkey was added', async () => {
		const master = await generatePostQuantumKeyPair('Anna', 'master+anna@acme.test');
		const old = await classicalKeyPair('Anna', 'anna@acme.test');
		const about = { owner: 'anna@acme.test', purpose: CERT_PURPOSE.mailKey, ref: 'anna@acme.test' };
		const statement = await certifyKey(
			await openpgp.readPrivateKey({ armoredKey: master.privateKeyArmor }),
			{ ...about, publicKeyArmor: old.publicKeyArmor }
		);
		const upgraded = await addPostQuantumSubkeyToMailKey(old.privateKeyArmor);
		expect(upgraded.added).toBe(true);
		const masterPublic = await openpgp.readKey({ armoredKey: master.publicKeyArmor });
		await expect(
			verifyCertification(statement, masterPublic, {
				...about,
				publicKeyArmor: upgraded.publicKeyArmor
			})
		).resolves.toBeDefined();
		// It is a statement about that key and no other.
		const another = await generateMailKeyPair('Anna', 'anna@acme.test');
		await expect(
			verifyCertification(statement, masterPublic, {
				...about,
				publicKeyArmor: another.publicKeyArmor
			})
		).rejects.toThrow(/another key/);
	});
});

// A stored copy that was encrypted to one key of the account is handed to another: the same
// encrypted data behind one new recipient packet, for the ML-KEM subkey.
describe('moving a stored copy to another key', () => {
	async function parties() {
		// Whoever shares signs with their Master key.
		const sharer = await generatePostQuantumKeyPair('Sharer', 'master+sharer@acme.test');
		const old = await generateMailKeyPair('Me', 'me@acme.test');
		const next = await generateMailKeyPair('Me', 'me@acme.test');
		return { sharer, old, next };
	}

	it('keeps a signed row signed by its sender, and gives it one ML-KEM recipient', async () => {
		const { sharer, old, next } = await parties();
		const payload = crypto.getRandomValues(new Uint8Array(68));
		const row = (await openpgp.encrypt({
			message: await openpgp.createMessage({ binary: payload }),
			encryptionKeys: await openpgp.readKey({ armoredKey: old.publicKeyArmor }),
			signingKeys: await openpgp.readPrivateKey({ armoredKey: sharer.privateKeyArmor }),
			format: 'binary'
		})) as Uint8Array;
		expect(await isEncryptedTo(row, old.publicKeyArmor)).toBe(true);
		expect(await isEncryptedTo(row, next.publicKeyArmor)).toBe(false);

		const again = await rewrapToKey(row, [old.privateKeyArmor], next.privateKeyArmor);
		expect(await recipientAlgorithmsOf(again)).toEqual([ML_KEM]);
		expect(await isEncryptedTo(again, next.publicKeyArmor)).toBe(true);
		expect(await isEncryptedTo(again, old.publicKeyArmor)).toBe(false);
		// The encrypted data is the same bytes: only the recipient packet is new.
		expect(
			Buffer.from(again.subarray(encryptedDataOffset(again))).equals(
				Buffer.from(row.subarray(encryptedDataOffset(row)))
			)
		).toBe(true);

		const opened = await openpgp.decrypt({
			message: await openpgp.readMessage({ binaryMessage: again }),
			decryptionKeys: await openpgp.readPrivateKey({ armoredKey: next.privateKeyArmor }),
			verificationKeys: await openpgp.readKey({ armoredKey: sharer.publicKeyArmor }),
			expectSigned: true,
			format: 'binary'
		});
		expect(new Uint8Array(opened.data as Uint8Array)).toEqual(payload);

		// It is still the sharer's signature and nobody else's.
		await expect(
			openpgp.decrypt({
				message: await openpgp.readMessage({ binaryMessage: again }),
				decryptionKeys: await openpgp.readPrivateKey({ armoredKey: next.privateKeyArmor }),
				verificationKeys: await openpgp.readKey({ armoredKey: next.publicKeyArmor }),
				expectSigned: true,
				format: 'binary'
			})
		).rejects.toThrow();
	});

	it('takes a copy that went to the classical subkey, and one too large for a short length', async () => {
		const { old, next } = await parties();
		const text = 'a mailbox private key\n'.repeat(400);
		const oldPublic = await openpgp.readKey({ armoredKey: old.publicKeyArmor });
		// What outside software, or an older app, encrypted: to the classical subkey.
		const classical = (await openpgp.encrypt({
			message: await openpgp.createMessage({ text }),
			encryptionKeys: oldPublic,
			encryptionKeyIDs: [oldPublic.subkeys[0].getKeyID()],
			format: 'binary'
		})) as Uint8Array;
		expect(await isPostQuantumMessage(classical)).toBe(false);
		const again = await rewrapToKey(classical, [old.privateKeyArmor], next.privateKeyArmor);
		expect(await isPostQuantumMessage(again)).toBe(true);
		const opened = await openpgp.decrypt({
			message: await openpgp.readMessage({ binaryMessage: again }),
			decryptionKeys: await openpgp.readPrivateKey({ armoredKey: next.privateKeyArmor })
		});
		expect(opened.data).toBe(text);
	});

	it('moves a copy to a Content key, which only Faral reads', async () => {
		const { old } = await parties();
		const content = await generatePostQuantumKeyPair('Me', 'content+me@acme.test');
		const row = (await openpgp.encrypt({
			message: await openpgp.createMessage({ text: 'a key someone shared' }),
			encryptionKeys: await openpgp.readKey({ armoredKey: old.publicKeyArmor }),
			format: 'binary'
		})) as Uint8Array;
		const again = await rewrapToKey(row, [old.privateKeyArmor], content.privateKeyArmor);
		expect(await isPostQuantumMessage(again)).toBe(true);
		expect(await isEncryptedTo(again, content.publicKeyArmor)).toBe(true);
		const opened = await openpgp.decrypt({
			message: await openpgp.readMessage({ binaryMessage: again }),
			decryptionKeys: await openpgp.readPrivateKey({ armoredKey: content.privateKeyArmor })
		});
		expect(opened.data).toBe('a key someone shared');
	});

	it('refuses a key without the subkey, a message for someone else, and what is not a message', async () => {
		const { sharer, old, next } = await parties();
		const row = (await openpgp.encrypt({
			message: await openpgp.createMessage({ text: 'x' }),
			encryptionKeys: await openpgp.readKey({ armoredKey: old.publicKeyArmor }),
			format: 'binary'
		})) as Uint8Array;
		const classical = await classicalKeyPair('Me', 'me@acme.test');
		await expect(
			rewrapToKey(row, [old.privateKeyArmor], classical.privateKeyArmor)
		).rejects.toThrow('no post-quantum subkey');
		const others = (await openpgp.encrypt({
			message: await openpgp.createMessage({ text: 'x' }),
			encryptionKeys: await openpgp.readKey({ armoredKey: sharer.publicKeyArmor }),
			format: 'binary'
		})) as Uint8Array;
		await expect(
			rewrapToKey(others, [old.privateKeyArmor], next.privateKeyArmor)
		).rejects.toThrow();
		await expect(
			rewrapToKey(new Uint8Array([1, 2, 3]), [old.privateKeyArmor], next.privateKeyArmor)
		).rejects.toThrow();
		await expect(isEncryptedTo(new Uint8Array([1, 2, 3]), next.publicKeyArmor)).rejects.toThrow();
	});
});

// A re-wrapped row is checked by the server, in Go. Regenerate its fixture with
// WRITE_REWRAP_FIXTURE=<path> npx vitest run src/post-quantum.test.ts
describe('the re-wrap request', () => {
	it.skipIf(!process.env.WRITE_REWRAP_FIXTURE)(
		'writes a fixture for the server tests',
		async () => {
			const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
			const OWNER = 'rewrap-owner@example.test';
			const RESOURCE = '5d2f6a0e-3c1b-4c7d-9a55-0b6f2e8d4a11';
			const ORG = '7b0e8c2e-0c3a-4a52-9a11-2f3b6a1d9c10';
			const NODE = '0f4d2c1a-7b6e-4f3a-8c2d-1e5a9b7c3d20';
			// The account's Content key, and another account's: version 6, ML-DSA-65 with Ed25519,
			// one ML-KEM subkey.
			const content = await generatePostQuantumKeyPair('Owner', `content+${OWNER}`);
			const other = await generatePostQuantumKeyPair('Eve', 'content+eve@example.test');
			// A key of the kind that is no longer accepted in the place of a Content key or a Mail
			// key: version 4, one classical subkey. It is another key than `content`.
			const old = await classicalKeyPair('Owner', `content+${OWNER}`);
			const seal = async (publicKeyArmor: string, text: string, classicalSubkey = false) => {
				const key = await openpgp.readKey({ armoredKey: publicKeyArmor });
				return (await openpgp.encrypt({
					message: await openpgp.createMessage({ text }),
					encryptionKeys: key,
					...(classicalSubkey ? { encryptionKeyIDs: [key.subkeys[0].getKeyID()] } : {}),
					format: 'binary'
				})) as Uint8Array;
			};

			// A row for a classical key, and the same encrypted data for the Content key.
			const classical = await seal(old.publicKeyArmor, 'a key someone shared');
			const rewrapped = await rewrapToKey(
				classical,
				[old.privateKeyArmor],
				content.privateKeyArmor
			);
			const forOther = await seal(other.publicKeyArmor, 'a key for someone else');
			// Two recipients: the ML-KEM one first, a classical one after it.
			const classicalAgain = await seal(old.publicKeyArmor, 'x');
			const twoRecipients = new Uint8Array([
				...rewrapped.subarray(0, encryptedDataOffset(rewrapped)),
				...classicalAgain
			]);
			const sign = (
				kind: (typeof REWRAP_KIND)[keyof typeof REWRAP_KIND],
				ref: string,
				blob: Uint8Array,
				key = content.privateKeyArmor,
				owner = OWNER
			) => authorizeRewrap({ contentPrivateKeyArmor: key, owner, kind, ref, blob });
			const CHAT = 'chat-conv_fixture';
			// A mailbox key copy is encrypted to the member's Mail key, which has both subkeys: a
			// copy that went to the classical subkey, and the same data for the ML-KEM subkey.
			const MAILBOX = '9a3c5e7f-2b4d-4e6f-8a1c-3d5f7b9e1c22';
			const mail = await generateMailKeyPair('Owner', OWNER);
			const mailClassical = await seal(mail.publicKeyArmor, 'a mailbox key', true);
			const mailRewrapped = await rewrapToKey(
				mailClassical,
				[mail.privateKeyArmor],
				mail.privateKeyArmor
			);
			expect(await recipientAlgorithmsOf(classical)).toEqual([openpgp.enums.publicKey.ecdh]);
			expect(await recipientAlgorithmsOf(mailClassical)).toEqual([openpgp.enums.publicKey.ecdh]);
			expect(await recipientAlgorithmsOf(twoRecipients)).toEqual([
				ML_KEM,
				openpgp.enums.publicKey.ecdh
			]);
			for (const [row, key] of [
				[rewrapped, content],
				[forOther, other],
				[mailRewrapped, mail]
			] as const) {
				expect(await isPostQuantumMessage(row)).toBe(true);
				expect(await isEncryptedTo(row, key.publicKeyArmor)).toBe(true);
				await openpgp.decrypt({
					message: await openpgp.readMessage({ binaryMessage: row }),
					decryptionKeys: await openpgp.readPrivateKey({ armoredKey: key.privateKeyArmor })
				});
			}
			writeFileSync(
				process.env.WRITE_REWRAP_FIXTURE!,
				JSON.stringify(
					{
						owner: OWNER,
						old_public_key: old.publicKeyArmor,
						public_key: content.publicKeyArmor,
						resource_id: RESOURCE,
						org_id: ORG,
						node_id: NODE,
						chat_ref: CHAT,
						classical_row: b64(classical),
						row: b64(rewrapped),
						row_for_other_key: b64(forOther),
						row_two_recipients: b64(twoRecipients),
						auth_chat: b64(await sign(REWRAP_KIND.contentKey, CHAT, rewrapped)),
						auth_resource_v2: b64(
							await sign(REWRAP_KIND.resourceMemberKey, `${RESOURCE}:2`, rewrapped)
						),
						auth_org: b64(await sign(REWRAP_KIND.orgAdminKey, ORG, rewrapped)),
						auth_drive_v3: b64(await sign(REWRAP_KIND.driveMemberRow, `${NODE}:3`, rewrapped)),
						mailbox_id: MAILBOX,
						mail_public_key: mail.publicKeyArmor,
						mail_classical_row: b64(mailClassical),
						mail_row: b64(mailRewrapped),
						auth_mailbox_v1: b64(
							await sign(REWRAP_KIND.resourceMemberKey, `${MAILBOX}:1`, mailRewrapped)
						),
						// A copy for the Content key, offered for the mailbox row: must be refused.
						auth_mailbox_v1_content_row: b64(
							await sign(REWRAP_KIND.resourceMemberKey, `${MAILBOX}:1`, rewrapped)
						),
						// Each of these must be refused.
						auth_chat_classical_row: b64(await sign(REWRAP_KIND.contentKey, CHAT, classical)),
						auth_chat_row_for_other_key: b64(await sign(REWRAP_KIND.contentKey, CHAT, forOther)),
						auth_chat_two_recipients: b64(await sign(REWRAP_KIND.contentKey, CHAT, twoRecipients)),
						auth_chat_other_signer: b64(
							await sign(REWRAP_KIND.contentKey, CHAT, rewrapped, other.privateKeyArmor)
						),
						auth_chat_other_owner: b64(
							await sign(
								REWRAP_KIND.contentKey,
								CHAT,
								rewrapped,
								content.privateKeyArmor,
								'someone-else@example.test'
							)
						)
					},
					null,
					1
				) + '\n'
			);
		}
	);

	it('names the account, the row and the blob, and is signed by the Content key', async () => {
		const content = await generatePostQuantumKeyPair('Anna', 'content+anna@acme.test');
		const signed = await authorizeRewrap({
			contentPrivateKeyArmor: content.privateKeyArmor,
			owner: ' Anna@Acme.test ',
			kind: REWRAP_KIND.resourceMemberKey,
			ref: 'r-1:2',
			blob: new Uint8Array([1, 2, 3])
		});
		const result = await openpgp.verify({
			message: await openpgp.readMessage({ binaryMessage: signed }),
			verificationKeys: await openpgp.readKey({ armoredKey: content.publicKeyArmor })
		});
		await expect(result.signatures[0].verified).resolves.toBe(true);
		// The Content key signs with ML-DSA-65 with Ed25519.
		expect((await result.signatures[0].signature).packets.map((p) => p.publicKeyAlgorithm)).toEqual(
			[ML_DSA_65_ED25519]
		);
		expect(JSON.parse(result.data as string)).toEqual({
			type: 'faral-rewrap',
			v: 1,
			owner: 'anna@acme.test',
			kind: 'resource-member-key',
			ref: 'r-1:2',
			sha256: '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81'
		});
	});
});

// A Mail key is published to the outside, so it keeps its classical subkey next to the new
// one. Faral's apps choose the ML-KEM subkey explicitly.
describe('a Mail key with both subkeys', () => {
	const CLASSICAL = openpgp.enums.publicKey.ecdh;
	const packets = async (keys: openpgp.Key[]) =>
		recipientAlgorithms(
			await openpgp.readMessage({
				binaryMessage: (await openpgp.encrypt({
					message: await openpgp.createMessage({ text: 'hello' }),
					encryptionKeys: keys,
					encryptionKeyIDs: postQuantumEncryptionKeyIDs(keys),
					format: 'binary'
				})) as Uint8Array
			})
		);

	it('keeps the fingerprint and both subkeys, in the private and the published key', async () => {
		const old = await classicalKeyPair('Anna', 'anna@acme.test');
		const upgraded = await addPostQuantumSubkeyToMailKey(old.privateKeyArmor);
		expect(upgraded.added).toBe(true);
		const pub = await openpgp.readKey({ armoredKey: upgraded.publicKeyArmor });
		expect(pub.isPrivate()).toBe(false);
		expect(pub.getFingerprint().toUpperCase()).toBe(old.fingerprint);
		expect(pub.subkeys.map((s) => s.keyPacket.algorithm)).toEqual([CLASSICAL, ML_KEM]);
		expect(await hasPostQuantumSubkey(upgraded.publicKeyArmor)).toBe(true);
		expect(await isPostQuantumKey(upgraded.publicKeyArmor)).toBe(false);
		// Once is enough.
		const again = await addPostQuantumSubkeyToMailKey(upgraded.privateKeyArmor);
		expect(again.added).toBe(false);
		expect(again.privateKeyArmor).toBe(upgraded.privateKeyArmor);
	});

	it('a new Mail key has both subkeys from the start', async () => {
		const mail = await generateMailKeyPair('Anna', 'anna@acme.test');
		const pub = await openpgp.readKey({ armoredKey: mail.publicKeyArmor });
		// Outside PGP software must read it: version 4, Ed25519.
		expect(pub.keyPacket.version).toBe(4);
		expect(pub.keyPacket.algorithm).toBe(openpgp.enums.publicKey.eddsaLegacy);
		expect(pub.subkeys.map((s) => s.keyPacket.algorithm)).toEqual([CLASSICAL, ML_KEM]);
		expect(pub.getUserIDs()[0]).toContain('anna@acme.test');
		expect(mail.fingerprint).toBe(pub.getFingerprint().toUpperCase());
	});

	// One ML-KEM packet for a recipient whose key has the subkey, a classical one for a
	// recipient without it: a message to mixed recipients carries both kinds.
	it('gets one ML-KEM packet from a Faral app, and outside keys get what they have', async () => {
		const faral = await openpgp.readKey({
			armoredKey: (await generateMailKeyPair('Anna', 'anna@acme.test')).publicKeyArmor
		});
		const outside = await openpgp.readKey({
			armoredKey: (await classicalKeyPair('Bob', 'bob@elsewhere.test')).publicKeyArmor
		});
		expect(await packets([faral])).toEqual([ML_KEM]);
		expect(await packets([outside])).toEqual([CLASSICAL]);
		expect(await packets([faral, outside])).toEqual([ML_KEM, CLASSICAL]);
	});

	it('still opens what an outside sender encrypts to the classical subkey', async () => {
		const mail = await generateMailKeyPair('Anna', 'anna@acme.test');
		const pub = await openpgp.readKey({ armoredKey: mail.publicKeyArmor });
		// An outside sender's software that does not know ML-KEM picks the classical subkey.
		const fromOutside = (await openpgp.encrypt({
			message: await openpgp.createMessage({ text: 'from outside' }),
			encryptionKeys: pub,
			encryptionKeyIDs: [pub.subkeys[0].getKeyID()],
			format: 'binary'
		})) as Uint8Array;
		expect(recipientAlgorithms(await openpgp.readMessage({ binaryMessage: fromOutside }))).toEqual([
			CLASSICAL
		]);
		const opened = await openpgp.decrypt({
			message: await openpgp.readMessage({ binaryMessage: fromOutside }),
			decryptionKeys: await openpgp.readPrivateKey({ armoredKey: mail.privateKeyArmor })
		});
		expect(opened.data).toBe('from outside');
	});

	// The library prefers the newest subkey, which is the ML-KEM one. An app that encrypts
	// to the key without choosing still gets one ML-KEM recipient.
	it('takes the ML-KEM subkey when the sender does not choose', async () => {
		const mail = await generateMailKeyPair('Anna', 'anna@acme.test');
		const message = (await openpgp.encrypt({
			message: await openpgp.createMessage({ text: 'x' }),
			encryptionKeys: await openpgp.readKey({ armoredKey: mail.publicKeyArmor }),
			format: 'binary'
		})) as Uint8Array;
		expect(await isPostQuantumKey(mail.publicKeyArmor)).toBe(false);
		expect(await recipientAlgorithmsOf(message)).toEqual([ML_KEM]);
	});
});

// A mail goes to several people and to the sender's own copy: it is post-quantum when every
// one of those recipient packets is.
describe('a message for several recipients', () => {
	it('is post-quantum only when every recipient packet is ML-KEM', async () => {
		const { everyRecipientPostQuantum } = await import('./post-quantum.js');
		const anna = await generateMailKeyPair('Anna', 'anna@acme.test');
		const bob = await generateMailKeyPair('Bob', 'bob@acme.test');
		const carol = await classicalKeyPair('Carol', 'carol@elsewhere.test');
		const seal = async (armors: string[]) => {
			const encryptionKeys = await Promise.all(
				armors.map((armoredKey) => openpgp.readKey({ armoredKey }))
			);
			return (await openpgp.encrypt({
				message: await openpgp.createMessage({ text: 'hello' }),
				encryptionKeys,
				encryptionKeyIDs: postQuantumEncryptionKeyIDs(encryptionKeys),
				format: 'armored'
			})) as string;
		};

		const both = await seal([anna.publicKeyArmor, bob.publicKeyArmor]);
		expect(await everyRecipientPostQuantum(both)).toBe(true);
		// Two recipients: the rule for a wrap (exactly one) does not fit a mail.
		expect(await isPostQuantumMessage(both)).toBe(false);
		expect(
			await everyRecipientPostQuantum(await seal([anna.publicKeyArmor, carol.publicKeyArmor]))
		).toBe(false);
		expect(await everyRecipientPostQuantum(await seal([carol.publicKeyArmor]))).toBe(false);
	});
});

// WRITE_ROLLOVER_FIXTURE=<path> npx vitest run src/post-quantum.test.ts
describe('replacing a Mail key by a new one', () => {
	// A copy of a mailbox key that was encrypted to the old Mail key goes to the new one.
	it('hands what the old key opens to the new key, with one ML-KEM recipient', async () => {
		const old = await generateMailKeyPair('Anna', 'anna@acme.test');
		const next = await generateMailKeyPair('Anna', 'anna@acme.test');
		const seal = async (publicKeyArmor: string) =>
			(await openpgp.encrypt({
				message: await openpgp.createMessage({ text: 'mailbox private key' }),
				encryptionKeys: await openpgp.readKey({ armoredKey: publicKeyArmor }),
				format: 'binary'
			})) as Uint8Array;
		const open = async (blob: Uint8Array, armoredKey: string) =>
			(
				await openpgp.decrypt({
					message: await openpgp.readMessage({ binaryMessage: blob }),
					decryptionKeys: await openpgp.readPrivateKey({ armoredKey })
				})
			).data;

		// The copy is post-quantum already, for the OLD key: it still has to move.
		const copy = await seal(old.publicKeyArmor);
		const moved = await rewrapToKey(
			copy,
			[next.privateKeyArmor, old.privateKeyArmor],
			next.privateKeyArmor
		);
		expect(await isPostQuantumMessage(moved)).toBe(true);
		expect(await open(moved, next.privateKeyArmor)).toBe('mailbox private key');
		await expect(open(moved, old.privateKeyArmor)).rejects.toThrow();

		// Without a key that opens it, and to a key without the subkey, nothing is made.
		await expect(rewrapToKey(copy, [next.privateKeyArmor], next.privateKeyArmor)).rejects.toThrow();
		const classical = await classicalKeyPair('Anna', 'anna@acme.test');
		await expect(
			rewrapToKey(copy, [old.privateKeyArmor], classical.privateKeyArmor)
		).rejects.toThrow('no post-quantum subkey');
	});

	it.skipIf(!process.env.WRITE_ROLLOVER_FIXTURE)(
		'writes a fixture for the server tests',
		async () => {
			const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
			const OWNER = 'rollover-owner@example.test';
			const ALIAS = 'rollover-alias@example.test';
			// Master keys are version 6 and sign with ML-DSA-65 with Ed25519. Mail keys are version 4.
			const master = await generatePostQuantumKeyPair('Owner', `master+${OWNER}`);
			const masterKey = await openpgp.readPrivateKey({ armoredKey: master.privateKeyArmor });
			const otherMaster = await openpgp.readPrivateKey({
				armoredKey: (await generatePostQuantumKeyPair('Eve', 'master+eve@example.test'))
					.privateKeyArmor
			});
			const old = await generateMailKeyPair('Owner', OWNER);
			const next = await generateMailKeyPair('Owner', OWNER);
			// A Mail key without the ML-KEM subkey: the server refuses it as a new Mail key.
			const classical = await classicalKeyPair('Owner', OWNER);
			const statement = (
				key: openpgp.PrivateKey,
				publicKeyArmor: string,
				ref = OWNER,
				owner = OWNER
			) => certifyKey(key, { owner, purpose: CERT_PURPOSE.mailKey, ref, publicKeyArmor });
			writeFileSync(
				process.env.WRITE_ROLLOVER_FIXTURE!,
				JSON.stringify(
					{
						owner: OWNER,
						alias: ALIAS,
						master_public_key: master.publicKeyArmor,
						old_public_key: old.publicKeyArmor,
						new_public_key: next.publicKeyArmor,
						certification: b64(await statement(masterKey, next.publicKeyArmor)),
						// Each of these must be refused.
						certification_old_key: b64(await statement(masterKey, old.publicKeyArmor)),
						// The statement the owner's app makes for a key after it was replaced.
						certification_old_key_retired: b64(
							await certifyKey(masterKey, {
								owner: OWNER,
								purpose: CERT_PURPOSE.retiredMailKey,
								ref: OWNER,
								publicKeyArmor: old.publicKeyArmor
							})
						),
						classical_public_key: classical.publicKeyArmor,
						certification_classical: b64(await statement(masterKey, classical.publicKeyArmor)),
						certification_other_signer: b64(await statement(otherMaster, next.publicKeyArmor)),
						certification_other_address: b64(
							await statement(masterKey, next.publicKeyArmor, ALIAS)
						),
						certification_other_owner: b64(
							await statement(masterKey, next.publicKeyArmor, OWNER, 'someone-else@example.test')
						)
					},
					null,
					1
				) + '\n'
			);
		}
	);
});

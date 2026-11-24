import { beforeAll, describe, expect, it } from 'vitest';
import * as openpgp from 'openpgp';
import { generateOrgKeyPair } from './keygen.js';
import { generatePostQuantumKeyPair, isPostQuantumMessage } from './post-quantum.js';
import {
	openOrgAdminKey,
	OrgAdminKeyError,
	sealOrgAdminKey,
	sealOwnOrgAdminKey
} from './org-admin-key.js';

// An administrator's copy of the organization key: signed by its maker, bound to the
// organization and the recipient. The case this exists for is a copy the server made.

const ORG = '7b0e8c2e-0c3a-4a52-9a11-2f3b6a1d9c10';
const OWNER = 'owner@acme.test';
const ADMIN = 'admin@acme.test';

interface Person {
	master: openpgp.PrivateKey;
	masterPublic: openpgp.Key;
	content: openpgp.PrivateKey;
	contentArmor: string;
	masterArmor: string;
}
async function person(email: string): Promise<Person> {
	// A Master key and a Content key as an account has them: version 6, ML-DSA-65 with Ed25519,
	// an ML-KEM subkey.
	const [m, c] = await Promise.all([
		generatePostQuantumKeyPair('P', `master+${email}`),
		generatePostQuantumKeyPair('P', `content+${email}`)
	]);
	const master = await openpgp.readPrivateKey({ armoredKey: m.privateKeyArmor });
	return {
		master,
		masterPublic: master.toPublic(),
		masterArmor: m.publicKeyArmor,
		content: await openpgp.readPrivateKey({ armoredKey: c.privateKeyArmor }),
		contentArmor: c.publicKeyArmor
	};
}

let owner: Person;
let admin: Person;
let server: Person;
let orgArmor: string;
let serversOrgArmor: string;

beforeAll(async () => {
	[owner, admin, server] = await Promise.all([person(OWNER), person(ADMIN), person(OWNER)]);
	orgArmor = (await generateOrgKeyPair('Acme', 'org@acme.test')).privateKeyArmor;
	serversOrgArmor = (await generateOrgKeyPair('Acme', 'org@acme.test')).privateKeyArmor;
});

const identities = (known: Record<string, openpgp.Key>) => async (email: string) =>
	known[email] ?? null;

describe('an administrator copy of the organization key', () => {
	it('refuses a copy whose maker signed it with a key of the kind mail uses', async () => {
		// The signature verifies. It is an Ed25519 signature, which a Master key never makes.
		const classical = await openpgp.generateKey({
			type: 'ecc',
			curve: 'ed25519Legacy',
			userIDs: [{ email: OWNER }],
			format: 'object'
		});
		const blob = await sealOrgAdminKey({
			orgId: ORG,
			orgPrivateKeyArmor: orgArmor,
			recipientEmail: ADMIN,
			recipientPublicKeyArmor: admin.contentArmor,
			makerEmail: OWNER,
			makerMasterKey: classical.privateKey
		});
		const open = (identity: openpgp.Key) =>
			openOrgAdminKey({
				blob,
				decryptionKey: admin.content,
				orgId: ORG,
				me: ADMIN,
				ownMasterPublicKey: admin.masterPublic,
				makerIdentity: identities({ [OWNER]: identity })
			});
		await expect(open(classical.publicKey)).rejects.toThrow(OrgAdminKeyError);
		await expect(open(classical.publicKey)).rejects.toThrow(/of a kind that Faral does not accept/);
		// And a post-quantum identity does not make that signature its own.
		await expect(open(owner.masterPublic)).rejects.toThrow(/is not signed by/);
	});

	it('opens as signed when the administrator made it for themselves', async () => {
		const blob = await sealOrgAdminKey({
			orgId: ORG.toUpperCase(),
			orgPrivateKeyArmor: orgArmor,
			recipientEmail: ' Owner@Acme.Test',
			recipientPublicKeyArmor: owner.masterArmor,
			makerEmail: OWNER,
			makerMasterKey: owner.master
		});
		const opened = await openOrgAdminKey({
			blob,
			decryptionKey: owner.master,
			orgId: ORG,
			me: OWNER,
			ownMasterPublicKey: owner.masterPublic,
			makerIdentity: async () => {
				throw new Error('own copies need no lookup');
			}
		});
		expect(opened).toEqual({ privateKeyArmor: orgArmor, maker: OWNER });
	});

	it('opens as signed when another administrator made it and their identity checks out', async () => {
		const blob = await sealOrgAdminKey({
			orgId: ORG,
			orgPrivateKeyArmor: orgArmor,
			recipientEmail: ADMIN,
			recipientPublicKeyArmor: admin.contentArmor,
			makerEmail: OWNER,
			makerMasterKey: owner.master
		});
		const opened = await openOrgAdminKey({
			blob,
			decryptionKey: admin.content,
			orgId: ORG,
			me: ADMIN,
			ownMasterPublicKey: admin.masterPublic,
			makerIdentity: identities({ [OWNER]: owner.masterPublic })
		});
		expect(opened.maker).toBe(OWNER);
		expect(opened.privateKeyArmor).toBe(orgArmor);
	});

	it('a first owner seals their own copy at registration, and it opens as signed', async () => {
		const m = await generatePostQuantumKeyPair('Owner', `master+${OWNER}`);
		const b64 = await sealOwnOrgAdminKey({
			orgId: ORG,
			orgPrivateKeyArmor: orgArmor,
			email: OWNER,
			master: m
		});
		const master = await openpgp.readPrivateKey({ armoredKey: m.privateKeyArmor });
		const opened = await openOrgAdminKey({
			blob: new Uint8Array(Buffer.from(b64, 'base64')),
			decryptionKey: master,
			orgId: ORG,
			me: OWNER,
			ownMasterPublicKey: master.toPublic(),
			makerIdentity: identities({})
		});
		expect(opened).toEqual({ privateKeyArmor: orgArmor, maker: OWNER });
	});

	// An owner encrypts the copy to their Content key; the Master key signs it.
	it('a first owner can seal their copy to their Content key', async () => {
		const m = await generatePostQuantumKeyPair('Owner', `master+${OWNER}`);
		const content = await generatePostQuantumKeyPair('Owner', `content+${OWNER}`);
		const b64 = await sealOwnOrgAdminKey({
			orgId: ORG,
			orgPrivateKeyArmor: orgArmor,
			email: OWNER,
			master: m,
			contentPublicKeyArmor: content.publicKeyArmor
		});
		const blob = new Uint8Array(Buffer.from(b64, 'base64'));
		expect(await isPostQuantumMessage(blob)).toBe(true);
		const master = await openpgp.readPrivateKey({ armoredKey: m.privateKeyArmor });
		const opened = await openOrgAdminKey({
			blob,
			decryptionKey: await openpgp.readPrivateKey({ armoredKey: content.privateKeyArmor }),
			orgId: ORG,
			me: OWNER,
			ownMasterPublicKey: master.toPublic(),
			makerIdentity: identities({})
		});
		expect(opened).toEqual({ privateKeyArmor: orgArmor, maker: OWNER });
		// The Master key does not open it any more.
		await expect(
			openOrgAdminKey({
				blob,
				decryptionKey: master,
				orgId: ORG,
				me: OWNER,
				ownMasterPublicKey: master.toPublic(),
				makerIdentity: identities({})
			})
		).rejects.toThrow();
	});

	// The server knows the administrator's public key and makes a copy holding a key of its own.
	it('refuses a copy that claims a maker who did not sign it', async () => {
		const forged = await sealOrgAdminKey({
			orgId: ORG,
			orgPrivateKeyArmor: serversOrgArmor,
			recipientEmail: ADMIN,
			recipientPublicKeyArmor: admin.contentArmor,
			makerEmail: OWNER,
			makerMasterKey: server.master
		});
		await expect(
			openOrgAdminKey({
				blob: forged,
				decryptionKey: admin.content,
				orgId: ORG,
				me: ADMIN,
				ownMasterPublicKey: admin.masterPublic,
				makerIdentity: identities({ [OWNER]: owner.masterPublic })
			})
		).rejects.toThrow(/not signed by owner@acme.test/);

		// The same trick with the reader named as the maker.
		const selfForged = await sealOrgAdminKey({
			orgId: ORG,
			orgPrivateKeyArmor: serversOrgArmor,
			recipientEmail: OWNER,
			recipientPublicKeyArmor: owner.masterArmor,
			makerEmail: OWNER,
			makerMasterKey: server.master
		});
		await expect(
			openOrgAdminKey({
				blob: selfForged,
				decryptionKey: owner.master,
				orgId: ORG,
				me: OWNER,
				ownMasterPublicKey: owner.masterPublic,
				makerIdentity: identities({})
			})
		).rejects.toBeInstanceOf(OrgAdminKeyError);
	});

	it('refuses a copy made for another organization or another administrator', async () => {
		const base = {
			orgPrivateKeyArmor: orgArmor,
			recipientPublicKeyArmor: owner.masterArmor,
			makerEmail: OWNER,
			makerMasterKey: owner.master
		};
		const open = (blob: Uint8Array) =>
			openOrgAdminKey({
				blob,
				decryptionKey: owner.master,
				orgId: ORG,
				me: OWNER,
				ownMasterPublicKey: owner.masterPublic,
				makerIdentity: identities({})
			});

		await expect(
			open(await sealOrgAdminKey({ ...base, orgId: 'another-org', recipientEmail: OWNER }))
		).rejects.toThrow(/another organization/);
		await expect(
			open(await sealOrgAdminKey({ ...base, orgId: ORG, recipientEmail: ADMIN }))
		).rejects.toThrow(/another administrator/);
	});

	// A signature proves something only when the reader can check whose it is.
	it('refuses a copy whose maker has no identity to check against, and opens it once the maker has one', async () => {
		const blob = await sealOrgAdminKey({
			orgId: ORG,
			orgPrivateKeyArmor: orgArmor,
			recipientEmail: ADMIN,
			recipientPublicKeyArmor: admin.contentArmor,
			makerEmail: OWNER,
			makerMasterKey: owner.master
		});
		const base = {
			blob,
			decryptionKey: admin.content,
			orgId: ORG,
			me: ADMIN,
			ownMasterPublicKey: admin.masterPublic
		};
		const refused = openOrgAdminKey({ ...base, makerIdentity: identities({}) });
		await expect(refused).rejects.toBeInstanceOf(OrgAdminKeyError);
		await expect(refused).rejects.toThrow(/Couldn't confirm that owner@acme\.test made this copy/);
		// The maker's identity under another address does not count.
		await expect(
			openOrgAdminKey({
				...base,
				makerIdentity: identities({ 'someone@acme.test': owner.masterPublic })
			})
		).rejects.toBeInstanceOf(OrgAdminKeyError);

		const opened = await openOrgAdminKey({
			...base,
			makerIdentity: identities({ [OWNER]: owner.masterPublic })
		});
		expect(opened).toEqual({ privateKeyArmor: orgArmor, maker: OWNER });
	});

	// The form from before copies were signed: the bare armored key, encrypted to the
	// administrator. Anyone who has the administrator's public key can make one.
	it('refuses a bare copy with no statement and no signature, binary or armored', async () => {
		const message = await openpgp.createMessage({ text: orgArmor });
		const binary = (await openpgp.encrypt({
			message,
			encryptionKeys: owner.masterPublic,
			format: 'binary'
		})) as Uint8Array;
		const armored = new TextEncoder().encode(
			(await openpgp.encrypt({
				message,
				encryptionKeys: owner.masterPublic,
				format: 'armored'
			})) as string
		);
		const base = {
			decryptionKey: owner.master,
			orgId: ORG,
			me: OWNER,
			ownMasterPublicKey: owner.masterPublic,
			makerIdentity: identities({})
		};
		for (const blob of [binary, armored]) {
			// It decrypts: the refusal is not a failed decryption.
			const plain = await openpgp.decrypt({
				message:
					blob === armored
						? await openpgp.readMessage({ armoredMessage: new TextDecoder().decode(blob) })
						: await openpgp.readMessage({ binaryMessage: blob }),
				decryptionKeys: owner.master
			});
			expect(plain.data).toBe(orgArmor);
			const refused = openOrgAdminKey({ ...base, blob });
			await expect(refused).rejects.toBeInstanceOf(OrgAdminKeyError);
			await expect(refused).rejects.toThrow(/is not signed/);
		}
		// A bare key that is also signed by the right Master key is still not a copy: it does
		// not say which organization and which administrator it is for.
		const signedBare = (await openpgp.encrypt({
			message,
			encryptionKeys: owner.masterPublic,
			signingKeys: owner.master,
			format: 'binary'
		})) as Uint8Array;
		await expect(openOrgAdminKey({ ...base, blob: signedBare })).rejects.toThrow(/is not signed/);
		// JSON of another type is not a copy either.
		const otherType = (await openpgp.encrypt({
			message: await openpgp.createMessage({
				text: JSON.stringify({ type: 'something-else', v: 1, key: orgArmor })
			}),
			encryptionKeys: owner.masterPublic,
			signingKeys: owner.master,
			format: 'binary'
		})) as Uint8Array;
		await expect(openOrgAdminKey({ ...base, blob: otherType })).rejects.toBeInstanceOf(
			OrgAdminKeyError
		);

		// The same key in a signed copy, armored or binary, opens.
		const signed = await sealOrgAdminKey({
			orgId: ORG,
			orgPrivateKeyArmor: orgArmor,
			recipientEmail: OWNER,
			recipientPublicKeyArmor: owner.masterArmor,
			makerEmail: OWNER,
			makerMasterKey: owner.master
		});
		expect(await isPostQuantumMessage(signed)).toBe(true);
		expect((await openOrgAdminKey({ ...base, blob: signed })).privateKeyArmor).toBe(orgArmor);
	});

	it('refuses an envelope of a version it does not know, and a blob it cannot decrypt', async () => {
		const odd = (await openpgp.encrypt({
			message: await openpgp.createMessage({
				text: JSON.stringify({
					type: 'faral-org-admin-key',
					v: 2,
					org: ORG,
					recipient: OWNER,
					maker: OWNER,
					key: orgArmor
				})
			}),
			encryptionKeys: owner.masterPublic,
			signingKeys: owner.master,
			format: 'binary'
		})) as Uint8Array;
		const base = {
			decryptionKey: owner.master,
			orgId: ORG,
			me: OWNER,
			ownMasterPublicKey: owner.masterPublic,
			makerIdentity: identities({})
		};
		await expect(openOrgAdminKey({ ...base, blob: odd })).rejects.toThrow(/does not know/);
		await expect(
			openOrgAdminKey({ ...base, blob: odd, decryptionKey: admin.master })
		).rejects.toThrow();
	});
});

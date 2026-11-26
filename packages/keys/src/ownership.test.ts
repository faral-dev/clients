import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as nodeCrypto from 'node:crypto';

// argon2-browser loads its WASM over fetch, which Node cannot do; Node's own Argon2 stands in.
vi.mock('argon2-browser/dist/argon2-bundled.min.js', () => ({
	default: {
		hash: async (o: {
			pass: string;
			salt: Uint8Array;
			time: number;
			mem: number;
			parallelism: number;
			hashLen: number;
			type: number;
		}) => ({
			hash: new Uint8Array(
				(nodeCrypto as any).argon2Sync((['argon2d', 'argon2i', 'argon2id'] as const)[o.type], {
					message: o.pass,
					nonce: o.salt,
					parallelism: o.parallelism,
					tagLength: o.hashLen,
					memory: o.mem,
					passes: o.time
				})
			)
		})
	}
}));
// A Node without Argon2 must fail here, by name: a skipped suite would report success.
if (typeof (nodeCrypto as any).argon2Sync !== 'function')
	throw new Error('These tests need a Node.js that has crypto.argon2Sync (see .nvmrc).');

import * as openpgp from 'openpgp';
import { deriveRecoveryKeys } from './account.js';
import { CERT_PURPOSE, certifyKey } from './certify.js';
import {
	openOrgAdminKey,
	OrgAdminKeyError,
	ownershipKeyRecipient,
	sealOrgAdminKey
} from './org-admin-key.js';
import {
	deriveOwnershipProof,
	isOwnershipPhrase,
	makeOwnershipKit,
	normalizeOwnershipPhrase,
	openOrgKeyWithPhrase,
	OwnershipOpenError,
	ownershipWrapContext,
	sealRecoveryCopy,
	type OwnershipKit
} from './ownership.js';
import { generatePostQuantumKeyPair } from './post-quantum.js';
import { KeyWriteError, proveOwnershipKit, proveRecoveryCopyRecipient } from './prove.js';
import { generateRecoveryPhrase } from './recovery.js';
import { fromBase64, toBase64 } from './utils.js';
import { deriveWrapKey, generateRootSecret, unwrap, WRAP_PURPOSE } from './wrap.js';

// The organization recovery phrase: the kit a browser makes, and the proof before it is sent.

const ORG = '0b6d2c1e-4c1a-4b1e-9f1a-1c2d3e4f5a6b';
const OWNER = 'owner@acme.test';

let master: openpgp.PrivateKey;
let otherMaster: openpgp.PrivateKey;
let orgKeyArmor: string;
let otherOrgKeyArmor: string;
let kit: OwnershipKit;

const sha256 = async (base64: string) =>
	toBase64(
		new Uint8Array(await crypto.subtle.digest('SHA-256', fromBase64(base64) as BufferSource))
	);

const prove = (
	over: Partial<Parameters<typeof proveOwnershipKit>[0]> = {},
	upload: Partial<OwnershipKit['upload']> = {}
) =>
	proveOwnershipKit({
		phrase: kit.phrase,
		upload: { ...kit.upload, ...upload },
		orgId: ORG,
		ownerEmail: OWNER,
		ownerMasterPublicKey: master.toPublic(),
		orgPrivateKeyArmor: orgKeyArmor,
		...over
	});

/** The ownership private key, opened with the phrase as a person with the paper will. */
async function openOwnershipKey(k: OwnershipKit): Promise<string> {
	const { time, mem, parallelism } = k.upload.params;
	const { wrapKey } = await deriveRecoveryKeys(k.phrase, fromBase64(k.upload.salt), {
		time,
		mem,
		parallelism
	});
	return new TextDecoder().decode(
		await unwrap(
			wrapKey,
			fromBase64(k.upload.wrapped_private_key),
			ownershipWrapContext(OWNER, ORG)
		)
	);
}

beforeAll(async () => {
	const read = async (armor: string) => openpgp.readPrivateKey({ armoredKey: armor });
	master = await read(
		(await generatePostQuantumKeyPair('Owner', `master+${OWNER}`)).privateKeyArmor
	);
	otherMaster = await read(
		(await generatePostQuantumKeyPair('Other', 'master+other@acme.test')).privateKeyArmor
	);
	orgKeyArmor = (await generatePostQuantumKeyPair('Acme', `org+${ORG}@faral.local`))
		.privateKeyArmor;
	otherOrgKeyArmor = (await generatePostQuantumKeyPair('Acme', `org+${ORG}@faral.local`))
		.privateKeyArmor;
	kit = await makeOwnershipKit({
		orgId: ORG,
		orgName: 'Acme',
		ownerEmail: ` ${OWNER.toUpperCase()} `,
		ownerMasterKey: master,
		orgPrivateKeyArmor: orgKeyArmor,
		orgKeyVersion: 3
	});
}, 120_000);

describe('makeOwnershipKit', () => {
	it('makes a phrase of 24 words and a kit that the proof accepts', async () => {
		expect(kit.phrase.split(' ')).toHaveLength(24);
		expect(isOwnershipPhrase(kit.phrase)).toBe(true);
		expect(kit.upload.org_key_version).toBe(3);
		await expect(prove()).resolves.toBeUndefined();
	});

	it('makes an ownership key of the same kind as the organization key', async () => {
		const key = await openpgp.readKey({ armoredKey: kit.upload.public_key });
		expect(key.keyPacket.version).toBe(6);
		expect(key.keyPacket.algorithm).toBe(30);
		expect(key.subkeys.map((s) => s.keyPacket.algorithm as unknown)).toEqual([35]);
		expect(key.getUserIDs()[0]).toContain(`ownership+${ORG}@faral.local`);
	});

	it('gives the organization key to a person who has only the phrase', async () => {
		const ownershipKey = await openpgp.readPrivateKey({ armoredKey: await openOwnershipKey(kit) });
		const opened = await openOrgAdminKey({
			blob: fromBase64(kit.upload.recovery_copy),
			decryptionKey: ownershipKey,
			orgId: ORG,
			me: ownershipKeyRecipient(ownershipKey.getFingerprint()),
			ownMasterPublicKey: master.toPublic(),
			makerIdentity: async (email) => (email === OWNER ? master.toPublic() : null)
		});
		expect(opened.privateKeyArmor).toBe(orgKeyArmor);
		expect(opened.maker).toBe(OWNER);
	});

	it('uploads the hash of the proof that the typed phrase gives', async () => {
		const typed = `  ${kit.phrase.toUpperCase().replaceAll(' ', '\n  ')} `;
		const proof = await deriveOwnershipProof(typed, kit.upload.salt, kit.upload.params);
		expect(fromBase64(proof)).toHaveLength(32);
		expect(await sha256(proof)).toBe(kit.upload.params.auth_hash);
	});

	it('never puts the phrase or a private key in what it uploads', async () => {
		const sent = JSON.stringify(kit.upload);
		expect(sent).not.toContain(kit.phrase);
		expect(sent).not.toContain('PRIVATE KEY');
		const privateArmor = await openOwnershipKey(kit);
		const body = privateArmor.split('\n').filter((line) => line.length > 40);
		expect(body.length).toBeGreaterThan(3);
		// The armor starts with the public part, which is sent. Its end is secret key material.
		for (const line of body.slice(-5)) expect(sent).not.toContain(line);
		const orgBody = orgKeyArmor.split('\n').filter((line) => line.length > 40);
		for (const line of orgBody.slice(-5)) expect(sent).not.toContain(line);
		expect(Object.keys(kit.upload).sort()).toEqual([
			'org_key_version',
			'params',
			'public_key',
			'recovery_copy',
			'salt',
			'statement',
			'wrapped_private_key'
		]);
	});

	it('makes another phrase and another key each time', async () => {
		const second = await makeOwnershipKit({
			orgId: ORG,
			orgName: 'Acme',
			ownerEmail: OWNER,
			ownerMasterKey: master,
			orgPrivateKeyArmor: orgKeyArmor,
			orgKeyVersion: 3
		});
		expect(second.phrase).not.toBe(kit.phrase);
		expect(second.upload.public_key).not.toBe(kit.upload.public_key);
		expect(second.upload.params.auth_hash).not.toBe(kit.upload.params.auth_hash);
		// The copy of one kit does not open with the key of the other.
		await expect(prove({}, { recovery_copy: second.upload.recovery_copy })).rejects.toBeInstanceOf(
			KeyWriteError
		);
		await expect(
			prove({}, { wrapped_private_key: second.upload.wrapped_private_key })
		).rejects.toBeInstanceOf(KeyWriteError);
	});

	it('needs an organization and an owner', async () => {
		const base = {
			orgName: 'Acme',
			ownerMasterKey: master,
			orgPrivateKeyArmor: orgKeyArmor,
			orgKeyVersion: 0
		};
		await expect(makeOwnershipKit({ ...base, orgId: ' ', ownerEmail: OWNER })).rejects.toThrow();
		await expect(makeOwnershipKit({ ...base, orgId: ORG, ownerEmail: '' })).rejects.toThrow();
	});
});

describe('proveOwnershipKit', () => {
	it('refuses a wrong phrase', async () => {
		const wrong = generateRecoveryPhrase();
		await expect(prove({ phrase: wrong })).rejects.toBeInstanceOf(KeyWriteError);
		const proof = await deriveOwnershipProof(wrong, kit.upload.salt, kit.upload.params);
		expect(await sha256(proof)).not.toBe(kit.upload.params.auth_hash);
	});

	it('refuses a salt or a hash of the proof that is not the one of the phrase', async () => {
		await expect(prove({}, { salt: toBase64(new Uint8Array(16)) })).rejects.toBeInstanceOf(
			KeyWriteError
		);
		await expect(
			prove({}, { params: { ...kit.upload.params, auth_hash: toBase64(new Uint8Array(32)) } })
		).rejects.toBeInstanceOf(KeyWriteError);
	});

	it('refuses a recovery copy that holds another key', async () => {
		const fingerprint = (
			await openpgp.readKey({ armoredKey: kit.upload.public_key })
		).getFingerprint();
		const copy = await sealOrgAdminKey({
			orgId: ORG,
			orgPrivateKeyArmor: otherOrgKeyArmor,
			recipientEmail: ownershipKeyRecipient(fingerprint),
			recipientPublicKeyArmor: kit.upload.public_key,
			makerEmail: OWNER,
			makerMasterKey: master
		});
		await expect(prove({}, { recovery_copy: toBase64(copy) })).rejects.toBeInstanceOf(
			KeyWriteError
		);
		// And when the key in hand is not the one in the copy.
		await expect(prove({ orgPrivateKeyArmor: otherOrgKeyArmor })).rejects.toBeInstanceOf(
			KeyWriteError
		);
	});

	it('refuses a recovery copy that names a person, another organization, or that nobody signed', async () => {
		const seal = (over: Partial<Parameters<typeof sealOrgAdminKey>[0]>) =>
			sealOrgAdminKey({
				orgId: ORG,
				orgPrivateKeyArmor: orgKeyArmor,
				recipientEmail: OWNER,
				recipientPublicKeyArmor: kit.upload.public_key,
				makerEmail: OWNER,
				makerMasterKey: master,
				...over
			});
		const fingerprint = (
			await openpgp.readKey({ armoredKey: kit.upload.public_key })
		).getFingerprint();
		const recipient = ownershipKeyRecipient(fingerprint);
		for (const copy of [
			await seal({}),
			await seal({ recipientEmail: recipient, orgId: 'another-organization' }),
			await seal({ recipientEmail: recipient, makerMasterKey: otherMaster }),
			await seal({
				recipientEmail: recipient,
				makerEmail: 'other@acme.test',
				makerMasterKey: otherMaster
			})
		]) {
			await expect(prove({}, { recovery_copy: toBase64(copy) })).rejects.toBeInstanceOf(
				KeyWriteError
			);
		}
		const bare = (await openpgp.encrypt({
			message: await openpgp.createMessage({ text: orgKeyArmor }),
			encryptionKeys: await openpgp.readKey({ armoredKey: kit.upload.public_key }),
			format: 'binary'
		})) as Uint8Array;
		await expect(prove({}, { recovery_copy: toBase64(bare) })).rejects.toBeInstanceOf(
			KeyWriteError
		);
	});

	it('refuses a statement by another Master key, for another organization, or for another key', async () => {
		const about = {
			owner: OWNER,
			purpose: CERT_PURPOSE.orgOwnershipKey,
			ref: ORG,
			publicKeyArmor: kit.upload.public_key
		};
		const other = await generatePostQuantumKeyPair('Acme', `ownership+${ORG}@faral.local`);
		for (const statement of [
			await certifyKey(otherMaster, about),
			await certifyKey(master, { ...about, ref: 'another-organization' }),
			await certifyKey(master, { ...about, owner: 'other@acme.test' }),
			await certifyKey(master, { ...about, purpose: CERT_PURPOSE.orgKey }),
			await certifyKey(master, { ...about, publicKeyArmor: other.publicKeyArmor })
		]) {
			await expect(prove({}, { statement: toBase64(statement) })).rejects.toBeInstanceOf(
				KeyWriteError
			);
		}
		// The statement is checked against the Master key that is given, not one it names.
		await expect(prove({ ownerMasterPublicKey: otherMaster.toPublic() })).rejects.toBeInstanceOf(
			KeyWriteError
		);
		// A public key that is not the wrapped one.
		await expect(prove({}, { public_key: other.publicKeyArmor })).rejects.toBeInstanceOf(
			KeyWriteError
		);
	});

	it('refuses a kit that is bound to another owner or organization', async () => {
		await expect(prove({ ownerEmail: 'other@acme.test' })).rejects.toBeInstanceOf(KeyWriteError);
		await expect(prove({ orgId: 'another-organization' })).rejects.toBeInstanceOf(KeyWriteError);
	});
});

describe('the recovery copy recipient', () => {
	it('is a name that no address is equal to', () => {
		const name = ownershipKeyRecipient('AB'.repeat(32));
		expect(name).toBe('ownership-key:' + 'ab'.repeat(32));
		expect(name).not.toContain('@');
		expect(() => ownershipKeyRecipient('owner@acme.test')).toThrow('Not a key fingerprint');
		expect(() => ownershipKeyRecipient('')).toThrow('Not a key fingerprint');
	});

	it('is refused by a reader who is a person, and by another ownership key', async () => {
		const ownershipKey = await openpgp.readPrivateKey({ armoredKey: await openOwnershipKey(kit) });
		const open = (me: string) =>
			openOrgAdminKey({
				blob: fromBase64(kit.upload.recovery_copy),
				decryptionKey: ownershipKey,
				orgId: ORG,
				me,
				ownMasterPublicKey: master.toPublic(),
				makerIdentity: async () => master.toPublic()
			});
		await expect(open(OWNER)).rejects.toBeInstanceOf(OrgAdminKeyError);
		await expect(open(ownershipKeyRecipient('cd'.repeat(32)))).rejects.toBeInstanceOf(
			OrgAdminKeyError
		);
	});
});

describe('the phrase as typed', () => {
	it('is normalized before the phrase key is derived', () => {
		expect(normalizeOwnershipPhrase('  Abandon\tABILITY \n able ')).toBe('abandon ability able');
	});

	it('is a phrase only with 24 words from the list and a correct checksum', () => {
		expect(isOwnershipPhrase(generateRecoveryPhrase().toUpperCase())).toBe(true);
		expect(isOwnershipPhrase('')).toBe(false);
		expect(isOwnershipPhrase('abandon ability able')).toBe(false);
		expect(isOwnershipPhrase(Array(24).fill('abandon').join(' '))).toBe(false);
		expect(isOwnershipPhrase(Array(24).fill('notaword').join(' '))).toBe(false);
	});
});

describe('the ownership key wrap purpose', () => {
	it('is its own purpose and is never derived from an account root', async () => {
		const codes = Object.values(WRAP_PURPOSE).map((p) => p.code);
		expect(new Set(codes).size).toBe(codes.length);
		expect(WRAP_PURPOSE.ownershipKey).toEqual({ code: 8, name: 'ownership-key' });
		await expect(deriveWrapKey(generateRootSecret(), WRAP_PURPOSE.ownershipKey)).rejects.toThrow(
			'not under an account root'
		);
	});
});

// Step 2: the phrase stays valid when the organization key is replaced. Whoever replaces the
// key makes a new recovery copy for the same ownership key.
describe('openOrgKeyWithPhrase', () => {
	const ADMIN = 'admin@acme.test';

	const open = (over: Partial<Parameters<typeof openOrgKeyWithPhrase>[0]> = {}) =>
		openOrgKeyWithPhrase({
			typedPhrase: kit.phrase,
			orgId: ORG,
			ownerEmail: OWNER,
			salt: kit.upload.salt,
			params: kit.upload.params,
			wrappedPrivateKey: kit.upload.wrapped_private_key,
			recoveryCopy: kit.upload.recovery_copy,
			maker: { email: OWNER, masterPublicKey: master.toPublic() },
			...over
		});

	/** The copy that a replacement makes: the new organization key, for the same ownership key. */
	const copyAfterReplacement = async (makerEmail: string, makerMasterKey: openpgp.PrivateKey) =>
		toBase64(
			await sealRecoveryCopy({
				orgId: ORG,
				orgPrivateKeyArmor: otherOrgKeyArmor,
				ownershipPublicKeyArmor: kit.upload.public_key,
				makerEmail,
				makerMasterKey
			})
		);

	it('gives the organization key from the phrase and the stored values', async () => {
		const typed = `  ${kit.phrase.toUpperCase().replaceAll(' ', '\n ')} `;
		expect(await open({ typedPhrase: typed, ownerEmail: ` ${OWNER.toUpperCase()} ` })).toEqual({
			orgPrivateKeyArmor: orgKeyArmor,
			maker: OWNER
		});
	});

	// Design test 5.
	it('gives the NEW organization key, with the same phrase, after a replacement', async () => {
		const copy = await copyAfterReplacement(ADMIN, otherMaster);
		await expect(
			proveRecoveryCopyRecipient(fromBase64(copy), kit.upload.public_key)
		).resolves.toBeUndefined();

		const opened = await open({
			recoveryCopy: copy,
			maker: { email: ADMIN, masterPublicKey: otherMaster.toPublic() }
		});
		expect(opened.orgPrivateKeyArmor).toBe(otherOrgKeyArmor);
		expect(opened.orgPrivateKeyArmor).not.toBe(orgKeyArmor);
		expect(opened.maker).toBe(ADMIN);
	});

	it('refuses a wrong phrase, another owner address and another organization', async () => {
		await expect(open({ typedPhrase: generateRecoveryPhrase() })).rejects.toBeInstanceOf(
			OwnershipOpenError
		);
		await expect(open({ ownerEmail: 'other@acme.test' })).rejects.toThrow(
			'does not open the ownership key'
		);
		await expect(open({ orgId: '11111111-1111-4111-8111-111111111111' })).rejects.toThrow(
			'does not open the ownership key'
		);
		await expect(open({ salt: toBase64(new Uint8Array(16)) })).rejects.toBeInstanceOf(
			OwnershipOpenError
		);
	});

	it('refuses a copy that the named maker did not sign', async () => {
		// The copy is signed by another Master key than the one of the person it names.
		const forged = await copyAfterReplacement(ADMIN, master);
		await expect(
			open({
				recoveryCopy: forged,
				maker: { email: ADMIN, masterPublicKey: otherMaster.toPublic() }
			})
		).rejects.toThrow(`not signed by ${ADMIN}`);
		// The copy names another person than the one the caller knows as its maker.
		const byOther = await copyAfterReplacement('third@acme.test', otherMaster);
		await expect(
			open({
				recoveryCopy: byOther,
				maker: { email: ADMIN, masterPublicKey: otherMaster.toPublic() }
			})
		).rejects.toThrow("Couldn't confirm that third@acme.test made this copy");
		// The owner made the first copy; a caller who names somebody else gets nothing.
		await expect(
			open({ maker: { email: ADMIN, masterPublicKey: otherMaster.toPublic() } })
		).rejects.toBeInstanceOf(OwnershipOpenError);
	});

	it('refuses a copy for another recipient or another organization', async () => {
		const ownershipPublic = kit.upload.public_key;
		const seal = (recipientEmail: string, orgId = ORG) =>
			sealOrgAdminKey({
				orgId,
				orgPrivateKeyArmor: otherOrgKeyArmor,
				recipientEmail,
				recipientPublicKeyArmor: ownershipPublic,
				makerEmail: OWNER,
				makerMasterKey: master
			}).then(toBase64);

		// Encrypted to the ownership key, and named for a person.
		await expect(open({ recoveryCopy: await seal(OWNER) })).rejects.toThrow(
			'made for another administrator'
		);
		// Named for another ownership key.
		await expect(
			open({ recoveryCopy: await seal(ownershipKeyRecipient('ab'.repeat(32))) })
		).rejects.toThrow('made for another administrator');
		await expect(
			open({
				recoveryCopy: await seal(
					ownershipKeyRecipient(
						(await openpgp.readKey({ armoredKey: ownershipPublic })).getFingerprint()
					),
					'11111111-1111-4111-8111-111111111111'
				)
			})
		).rejects.toThrow('made for another organization');

		// Encrypted to another key: the ownership key does not open it.
		const other = await generatePostQuantumKeyPair('Acme', `ownership+${ORG}@faral.local`);
		const elsewhere = toBase64(
			await sealRecoveryCopy({
				orgId: ORG,
				orgPrivateKeyArmor: otherOrgKeyArmor,
				ownershipPublicKeyArmor: other.publicKeyArmor,
				makerEmail: OWNER,
				makerMasterKey: master
			})
		);
		await expect(open({ recoveryCopy: elsewhere })).rejects.toThrow(
			'does not open with the ownership key'
		);
	});

	it('refuses an ownership key of another kind', async () => {
		// A wrap that holds a classical key, under the right phrase key and context.
		const { privateKey } = await openpgp.generateKey({
			type: 'ecc',
			curve: 'curve25519Legacy',
			userIDs: [{ name: 'Acme', email: `ownership+${ORG}@faral.local` }],
			format: 'armored'
		});
		const { time, mem, parallelism } = kit.upload.params;
		const { wrapKey } = await deriveRecoveryKeys(kit.phrase, fromBase64(kit.upload.salt), {
			time,
			mem,
			parallelism
		});
		const { wrap } = await import('./wrap.js');
		const wrapped = await wrap(
			wrapKey,
			new TextEncoder().encode(privateKey),
			ownershipWrapContext(OWNER, ORG)
		);
		await expect(open({ wrappedPrivateKey: toBase64(wrapped) })).rejects.toThrow(
			'of a kind that Faral does not accept'
		);
	});
});

describe('proveRecoveryCopyRecipient', () => {
	it('accepts a copy whose only recipient is the ownership key', async () => {
		await expect(
			proveRecoveryCopyRecipient(fromBase64(kit.upload.recovery_copy), kit.upload.public_key)
		).resolves.toBeUndefined();
	});

	it('refuses a copy for another key, for two keys, and what is not a message', async () => {
		const other = await generatePostQuantumKeyPair('Acme', `ownership+${ORG}@faral.local`);
		await expect(
			proveRecoveryCopyRecipient(fromBase64(kit.upload.recovery_copy), other.publicKeyArmor)
		).rejects.toBeInstanceOf(KeyWriteError);

		const two = (await openpgp.encrypt({
			message: await openpgp.createMessage({ text: 'x' }),
			encryptionKeys: [
				await openpgp.readKey({ armoredKey: kit.upload.public_key }),
				await openpgp.readKey({ armoredKey: other.publicKeyArmor })
			],
			format: 'binary'
		})) as Uint8Array;
		await expect(proveRecoveryCopyRecipient(two, kit.upload.public_key)).rejects.toBeInstanceOf(
			KeyWriteError
		);

		await expect(
			proveRecoveryCopyRecipient(new Uint8Array([1, 2, 3]), kit.upload.public_key)
		).rejects.toBeInstanceOf(KeyWriteError);
		// The ownership key itself must be of the accepted kind.
		await expect(
			proveRecoveryCopyRecipient(
				fromBase64(kit.upload.recovery_copy),
				master.toPublic().armor().replace('PUBLIC', 'PUBLIK')
			)
		).rejects.toBeInstanceOf(KeyWriteError);
	});
});

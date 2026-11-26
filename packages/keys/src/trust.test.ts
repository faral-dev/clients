import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import * as openpgp from 'openpgp';
import { CERT_PURPOSE, certifyKey } from './certify.js';
import { generateOrgKeyPair } from './keygen.js';
import {
	addPostQuantumSubkeyToMailKey,
	generateMailKeyPair,
	generatePostQuantumKeyPair,
	isFaralOnlyKey
} from './post-quantum.js';
import {
	createKeyTrust,
	explainKeyTrust,
	KeyTrustError,
	MAIL_POST_QUANTUM_PREFIX,
	MAILBOX_CERTIFIED_PREFIX,
	nothingPublished,
	ORG_CERTIFIED_PREFIX,
	ORG_OWNER_PREFIX,
	ownerChangeAccepted,
	OwnershipKeyError,
	PIN_PREFIX,
	type MailboxKeyStatement,
	type OrgKeyCertification,
	type PublishedKeys,
	type ServedOwnershipKey
} from './trust.js';

// The rules of key trust, with real keys. Each app's own tests cover its wiring; these cover
// the check for "a key something is wrapped to", which only knows it should be the person's.

const BOB = 'bob@example.test';
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');

interface Person {
	master: openpgp.PrivateKey;
	masterArmor: string;
	content: string;
	mail: string;
}

/**
 * A key of the kind accounts had before: version 4, Ed25519, one classical X25519 subkey. No
 * Faral key is made this way any more; the tests use it for what must be refused, and for a
 * Mail key that has not got its ML-KEM subkey yet.
 */
async function classicalKeyPair(name: string, email: string) {
	const { privateKey, publicKey } = await openpgp.generateKey({
		type: 'ecc',
		curve: 'curve25519Legacy',
		userIDs: [{ name, email }],
		format: 'armored'
	});
	return { privateKeyArmor: privateKey, publicKeyArmor: publicKey };
}

// A person as an account is made: a version 6 Master key and Content key that sign with
// ML-DSA-65 with Ed25519, and a version 4 Mail key with a classical and an ML-KEM subkey.
async function person(email: string): Promise<Person> {
	const [master, content, mail] = await Promise.all([
		generatePostQuantumKeyPair('P', `master+${email}`),
		generatePostQuantumKeyPair('P', `content+${email}`),
		generateMailKeyPair('P', email)
	]);
	return {
		master: await openpgp.readPrivateKey({ armoredKey: master.privateKeyArmor }),
		masterArmor: master.publicKeyArmor,
		content: content.publicKeyArmor,
		mail: mail.publicKeyArmor
	};
}

async function publishedBy(p: Person, owner = BOB): Promise<PublishedKeys> {
	return {
		user_id: owner,
		master_public_key: p.masterArmor,
		certifications: [
			{
				purpose: 'content-key',
				ref: '',
				certification: b64(
					await certifyKey(p.master, {
						owner,
						purpose: CERT_PURPOSE.contentKey,
						ref: '',
						publicKeyArmor: p.content
					})
				)
			},
			{
				purpose: 'mail-key',
				ref: owner,
				certification: b64(
					await certifyKey(p.master, {
						owner,
						purpose: CERT_PURPOSE.mailKey,
						ref: owner,
						publicKeyArmor: p.mail
					})
				)
			}
		]
	};
}

let bob: Person;
let server: Person;
const published = new Map<string, PublishedKeys>();
const pins = new Map<string, string>();
let storageBlocked = false;

const trust = createKeyTrust({
	fetchPublished: async (email) => published.get(email) ?? null,
	storage: () => {
		if (storageBlocked) throw new Error('blocked');
		return { getItem: (k) => pins.get(k) ?? null, setItem: (k, v) => void pins.set(k, v) };
	}
});

beforeAll(async () => {
	[bob, server] = await Promise.all([person(BOB), person(BOB)]);
});
beforeEach(() => {
	published.clear();
	pins.clear();
	storageBlocked = false;
});

describe('a key something is wrapped to', () => {
	it('is accepted when it is the person’s certified Content key or Mail key', async () => {
		published.set(BOB, await publishedBy(bob));
		await trust.checkPeerWrappingKey(BOB, bob.content);
		await trust.checkPeerWrappingKey(' Bob@Example.Test', bob.mail);
		expect(trust.pinnedIdentity(BOB)).toBe(bob.master.getFingerprint().toLowerCase());
		expect(pins.has(PIN_PREFIX + BOB)).toBe(true);
	});

	it('is refused when the person certified neither kind for it', async () => {
		published.set(BOB, await publishedBy(bob));
		const err = await trust.checkPeerWrappingKey(BOB, server.content).catch((e) => e);
		expect(err).toBeInstanceOf(KeyTrustError);
		expect(err.detail).toMatch(/not the one they certified/);
		expect(trust.pinnedIdentity(BOB)).toBeNull();
	});

	// Every account publishes its identity when it is made. A key with nothing published
	// behind it is one that only the server vouches for.
	it('is refused for a person who published nothing, whatever kind of key it is', async () => {
		for (const refused of [
			trust.checkPeerWrappingKey(BOB, bob.content),
			trust.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content),
			trust.checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, bob.mail)
		]) {
			const err: KeyTrustError = await refused.catch((e) => e);
			expect(err).toBeInstanceOf(KeyTrustError);
			expect(err.code).toBe('unverifiable');
			expect(err.detail).toContain('has not certified this key');
		}
		expect(trust.pinnedIdentity(BOB)).toBeNull();

		// The same keys are accepted once the person's identity and statements are published.
		published.set(BOB, await publishedBy(bob));
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content)
		).resolves.toBeUndefined();
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, bob.mail)
		).resolves.toBeUndefined();
	});

	// When the statements stop being served for a person who was seen with them.
	it('is refused when what the person published is gone', async () => {
		published.set(BOB, await publishedBy(bob));
		await trust.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content);
		published.clear();
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content)
		).rejects.toMatchObject({
			code: 'unverifiable',
			detail: expect.stringContaining('certification is missing')
		});
	});

	it('is refused when the person published an identity but no certifications', async () => {
		published.set(BOB, { ...(await publishedBy(bob)), certifications: [] });
		await expect(trust.checkPeerWrappingKey(BOB, bob.content)).rejects.toMatchObject({
			detail: expect.stringContaining('has not certified this key')
		});
	});

	// The Mail statement of an alias names the account behind it; the Content key does not
	// belong to the alias, so only the Mail key of that address passes.
	it('accepts the Mail key of an alias, not the Content key of the account behind it', async () => {
		const alias = 'sales@example.test';
		const set = await publishedBy(bob);
		set.certifications.push({
			purpose: 'mail-key',
			ref: alias,
			certification: b64(
				await certifyKey(bob.master, {
					owner: BOB,
					purpose: CERT_PURPOSE.mailKey,
					ref: alias,
					publicKeyArmor: bob.mail
				})
			)
		});
		published.set(alias, set);
		await trust.checkPeerWrappingKey(alias, bob.mail);
		await expect(trust.checkPeerWrappingKey(alias, bob.content)).rejects.toBeInstanceOf(
			KeyTrustError
		);
	});

	it('refuses a set that belongs to another account when only a Content key is asked for', async () => {
		const theirs = await publishedBy(server, 'eve@example.test');
		theirs.certifications = theirs.certifications.filter((c) => c.purpose === 'content-key');
		published.set(BOB, theirs);
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', server.content)
		).rejects.toMatchObject({ detail: expect.stringContaining('another account') });
	});

	it('still checks when pins cannot be stored', async () => {
		storageBlocked = true;
		published.set(BOB, await publishedBy(bob));
		await expect(trust.checkPeerWrappingKey(BOB, bob.content)).resolves.toBeUndefined();
		await expect(trust.checkPeerWrappingKey(BOB, server.content)).rejects.toBeInstanceOf(
			KeyTrustError
		);
		expect(trust.pinnedIdentity(BOB)).toBeNull();
	});
});

// A Content key is a version 6 key that signs with ML-DSA-65 with Ed25519 and has an ML-KEM
// subkey only. A Mail key is a version 4 key, on purpose. The Master key that vouches for
// either is of the first kind.
describe('the kind of key a person may have', () => {
	const publishedWith = async (
		master: openpgp.PrivateKey,
		masterArmor: string,
		keys: { content?: string; mail?: string }
	): Promise<PublishedKeys> => ({
		user_id: BOB,
		master_public_key: masterArmor,
		certifications: [
			...(keys.content
				? [
						{
							purpose: 'content-key',
							ref: '',
							certification: b64(
								await certifyKey(master, {
									owner: BOB,
									purpose: CERT_PURPOSE.contentKey,
									ref: '',
									publicKeyArmor: keys.content
								})
							)
						}
					]
				: []),
			...(keys.mail
				? [
						{
							purpose: 'mail-key',
							ref: BOB,
							certification: b64(
								await certifyKey(master, {
									owner: BOB,
									purpose: CERT_PURPOSE.mailKey,
									ref: BOB,
									publicKeyArmor: keys.mail
								})
							)
						}
					]
				: [])
		]
	});

	it('accepts a version 6 Content key that a version 6 Master key certified', async () => {
		expect(await isFaralOnlyKey(bob.content)).toBe(true);
		expect(await isFaralOnlyKey(bob.masterArmor)).toBe(true);
		published.set(BOB, await publishedBy(bob));
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content)
		).resolves.toBeUndefined();
		await expect(trust.checkPeerWrappingKey(BOB, bob.content)).resolves.toBeUndefined();
		expect(trust.pinnedIdentity(BOB)).toBe(bob.master.getFingerprint().toLowerCase());
	});

	it('refuses a version 4 Content key although the version 6 Master key certified it', async () => {
		const old = await classicalKeyPair('P', `content+${BOB}`);
		// The statement itself is good: it is the person's Master key, and it names this key.
		published.set(
			BOB,
			await publishedWith(bob.master, bob.masterArmor, { content: old.publicKeyArmor })
		);
		const err: KeyTrustError = await trust
			.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', old.publicKeyArmor)
			.catch((e) => e);
		expect(err).toBeInstanceOf(KeyTrustError);
		expect(err.code).toBe('unverifiable');
		expect(err.detail).toContain('of a kind that Faral does not accept');
		await expect(trust.checkPeerWrappingKey(BOB, old.publicKeyArmor)).rejects.toMatchObject({
			detail: expect.stringContaining('of a kind that Faral does not accept')
		});
		// A refused key does not make the person known.
		expect(trust.pinnedIdentity(BOB)).toBeNull();

		// The same statement about a version 6 key passes: the kind of key is what was refused.
		published.set(BOB, await publishedWith(bob.master, bob.masterArmor, { content: bob.content }));
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content)
		).resolves.toBeUndefined();
	});

	// A Mail key with an ML-KEM subkey added is still a version 4 key: not a Content key.
	it('refuses a Mail key in the place of a Content key', async () => {
		published.set(BOB, await publishedWith(bob.master, bob.masterArmor, { content: bob.mail }));
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.mail)
		).rejects.toMatchObject({
			detail: expect.stringContaining('of a kind that Faral does not accept')
		});
	});

	it('accepts a version 4 Mail key that a version 6 Master key certified', async () => {
		const mail = await openpgp.readKey({ armoredKey: bob.mail });
		expect(mail.keyPacket.version).toBe(4);
		expect(await isFaralOnlyKey(bob.mail)).toBe(false);
		published.set(BOB, await publishedBy(bob));
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.mailKey, ' Bob@Example.Test ', bob.mail)
		).resolves.toBeUndefined();
		expect(trust.pinnedIdentity(BOB)).toBe(bob.master.getFingerprint().toLowerCase());
	});

	// A statement with an Ed25519 signature alone is one a quantum computer could have made.
	it('refuses a key, of either kind, that a version 4 Master key certified', async () => {
		const oldMaster = await classicalKeyPair('P', `master+${BOB}`);
		const oldMasterKey = await openpgp.readPrivateKey({ armoredKey: oldMaster.privateKeyArmor });
		published.set(
			BOB,
			await publishedWith(oldMasterKey, oldMaster.publicKeyArmor, {
				content: bob.content,
				mail: bob.mail
			})
		);
		for (const refused of [
			trust.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content),
			trust.checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, bob.mail)
		]) {
			const err: KeyTrustError = await refused.catch((e) => e);
			expect(err).toBeInstanceOf(KeyTrustError);
			expect(err.detail).toContain('not the one they certified');
			expect(err.detail).toContain('a kind that Faral does not accept');
		}
		expect(trust.pinnedIdentity(BOB)).toBeNull();
	});

	// The Mail key signs for the key that replaces it in a mailbox's chain, and nowhere else:
	// a person's Mail key cannot stand in for their Master key.
	it('refuses a Mail key certified by the Mail key it replaces instead of by the Master key', async () => {
		const mail = await generateMailKeyPair('P', BOB);
		const next = await generateMailKeyPair('P', BOB);
		const mailKey = await openpgp.readPrivateKey({ armoredKey: mail.privateKeyArmor });
		published.set(
			BOB,
			await publishedWith(mailKey, mail.publicKeyArmor, { mail: next.publicKeyArmor })
		);
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, next.publicKeyArmor)
		).rejects.toMatchObject({
			detail: expect.stringContaining('a kind that Faral does not accept')
		});
	});
});

describe('an organization key', () => {
	const ORG = '7b0e8c2e-0c3a-4a52-9a11-2f3b6a1d9c10';
	const ADMIN = 'admin@example.test';
	let admin: Person;
	let otherAdmin: Person;
	let orgKey: string;
	let serversOrgKey: string;

	const certBy = async (
		p: Person,
		who: string,
		key: string,
		org = ORG
	): Promise<OrgKeyCertification> => ({
		certified_by: who,
		master_public_key: p.masterArmor,
		certification: b64(
			await certifyKey(p.master, {
				owner: who,
				purpose: CERT_PURPOSE.orgKey,
				ref: org,
				publicKeyArmor: key
			})
		)
	});

	beforeAll(async () => {
		[admin, otherAdmin] = await Promise.all([person(ADMIN), person('second@example.test')]);
		orgKey = (await generateOrgKeyPair('Acme', 'org@example.test')).publicKeyArmor;
		serversOrgKey = (await generateOrgKeyPair('Acme', 'org@example.test')).publicKeyArmor;
	});

	it('can be the only thing an app checks', async () => {
		expect(await nothingPublished()).toBeNull();
		const orgOnly = createKeyTrust({ fetchPublished: nothingPublished, storage: () => null });
		await expect(orgOnly.checkOrgKey(ORG, orgKey, [])).rejects.toBeInstanceOf(KeyTrustError);
		expect(await orgOnly.checkOrgKey(ORG, orgKey, [await certBy(admin, ADMIN, orgKey)])).toEqual({
			status: 'certified',
			by: [ADMIN]
		});
	});

	it('is refused while nobody has certified it: the server could have made it', async () => {
		const refused = await trust.checkOrgKey(ORG, orgKey, []).catch((e) => e);
		expect(refused).toBeInstanceOf(KeyTrustError);
		expect(refused.message).toContain('it was not used');
		// The same for the key a server would substitute.
		await expect(trust.checkOrgKey(ORG, serversOrgKey, [])).rejects.toBeInstanceOf(KeyTrustError);
	});

	it('is accepted when an administrator certified it, and that administrator is pinned', async () => {
		const result = await trust.checkOrgKey(ORG.toUpperCase(), orgKey, [
			await certBy(admin, ADMIN, orgKey)
		]);
		expect(result).toEqual({ status: 'certified', by: [ADMIN] });
		expect(trust.pinnedIdentity(ADMIN)).toBe(admin.master.getFingerprint().toLowerCase());
		expect(pins.get(ORG_CERTIFIED_PREFIX + ORG)).toBe('1');
	});

	// After a rotation the key is new, and an administrator the member already knows vouches for it.
	it('accepts a new key certified by a known administrator, and refuses one certified by a replaced identity', async () => {
		await trust.checkOrgKey(ORG, orgKey, [await certBy(admin, ADMIN, orgKey)]);
		const rotated = (await generateOrgKeyPair('Acme', 'org@example.test')).publicKeyArmor;
		expect(await trust.checkOrgKey(ORG, rotated, [await certBy(admin, ADMIN, rotated)])).toEqual({
			status: 'certified',
			by: [ADMIN]
		});

		// The server makes a key and an "administrator" of its own, under the same address.
		await expect(
			trust.checkOrgKey(ORG, serversOrgKey, [await certBy(server, ADMIN, serversOrgKey)])
		).rejects.toBeInstanceOf(KeyTrustError);
	});

	it('refuses a key that comes without certifications once the organization was seen certified', async () => {
		await trust.checkOrgKey(ORG, orgKey, [await certBy(admin, ADMIN, orgKey)]);
		await expect(trust.checkOrgKey(ORG, serversOrgKey, [])).rejects.toMatchObject({
			detail: expect.stringContaining('certification is missing')
		});
	});

	it('refuses certifications for another key or another organization, and unreadable ones', async () => {
		const forOtherKey = await certBy(admin, ADMIN, orgKey);
		await expect(trust.checkOrgKey(ORG, serversOrgKey, [forOtherKey])).rejects.toMatchObject({
			detail: expect.stringContaining('not one an administrator you know has certified')
		});

		const forOtherOrg = await certBy(admin, ADMIN, orgKey, '00000000-0000-4000-8000-000000000000');
		await expect(trust.checkOrgKey(ORG, orgKey, [forOtherOrg])).rejects.toBeInstanceOf(
			KeyTrustError
		);

		await expect(
			trust.checkOrgKey(ORG, orgKey, [
				{ certified_by: ADMIN, master_public_key: 'garbage', certification: 'AAAA' }
			])
		).rejects.toBeInstanceOf(KeyTrustError);
		// A statement attributed to an administrator who did not sign it.
		const misattributed = {
			...(await certBy(admin, ADMIN, orgKey)),
			certified_by: 'second@example.test'
		};
		await expect(trust.checkOrgKey(ORG, orgKey, [misattributed])).rejects.toBeInstanceOf(
			KeyTrustError
		);
	});

	it('needs one valid certification among several, and names only those', async () => {
		const result = await trust.checkOrgKey(ORG, orgKey, [
			await certBy(admin, ADMIN, serversOrgKey),
			await certBy(otherAdmin, 'second@example.test', orgKey)
		]);
		expect(result).toEqual({ status: 'certified', by: ['second@example.test'] });
		expect(trust.pinnedIdentity(ADMIN)).toBeNull();
	});

	it('still checks when nothing can be stored', async () => {
		storageBlocked = true;
		expect(await trust.checkOrgKey(ORG, orgKey, [await certBy(admin, ADMIN, orgKey)])).toEqual({
			status: 'certified',
			by: [ADMIN]
		});
		await expect(trust.checkOrgKey(ORG, orgKey, [])).rejects.toBeInstanceOf(KeyTrustError);
	});

	// A member's Master key is encrypted to this key and stored for years: it is a version 6
	// key with an ML-KEM subkey only, whoever vouches for another kind.
	it('is refused when it is a version 4 key, also when an administrator certified it', async () => {
		const old = (await classicalKeyPair('Acme', 'org@example.test')).publicKeyArmor;
		expect(await isFaralOnlyKey(old)).toBe(false);
		// The administrator's statement about it is good in itself.
		const certification = await certBy(admin, ADMIN, old);
		for (const served of [[certification], []]) {
			const err: KeyTrustError = await trust.checkOrgKey(ORG, old, served).catch((e) => e);
			expect(err).toBeInstanceOf(KeyTrustError);
			expect(err.code).toBe('org-unverifiable');
			expect(err.detail).toContain('of a kind that Faral does not accept');
		}
		// Nothing was remembered from the refused key: not the administrator, not the organization.
		expect(trust.pinnedIdentity(ADMIN)).toBeNull();
		expect(pins.has(ORG_CERTIFIED_PREFIX + ORG)).toBe(false);

		// A Mail key (version 4 with an ML-KEM subkey) is not an organization key either.
		const mailKind = (await generateMailKeyPair('Acme', 'org@example.test')).publicKeyArmor;
		await expect(
			trust.checkOrgKey(ORG, mailKind, [await certBy(admin, ADMIN, mailKind)])
		).rejects.toMatchObject({ code: 'org-unverifiable' });

		// The version 6 key with the same administrator's statement is accepted.
		expect(await isFaralOnlyKey(orgKey)).toBe(true);
		expect(await trust.checkOrgKey(ORG, orgKey, [await certBy(admin, ADMIN, orgKey)])).toEqual({
			status: 'certified',
			by: [ADMIN]
		});
	});

	it('is refused when the administrator who certified it has a version 4 Master key', async () => {
		const oldMaster = await classicalKeyPair('P', `master+${ADMIN}`);
		const oldAdmin = {
			master: await openpgp.readPrivateKey({ armoredKey: oldMaster.privateKeyArmor }),
			masterArmor: oldMaster.publicKeyArmor,
			content: '',
			mail: ''
		};
		await expect(
			trust.checkOrgKey(ORG, orgKey, [await certBy(oldAdmin, ADMIN, orgKey)])
		).rejects.toMatchObject({
			code: 'org-unverifiable',
			detail: expect.stringContaining('not one an administrator you know has certified')
		});
		expect(trust.pinnedIdentity(ADMIN)).toBeNull();
	});
});

describe('the identity of a person, to verify what they signed', () => {
	// Showing a safety code only looks: it must not make the app trust anyone.
	it('can be looked at without being remembered', async () => {
		expect(await trust.peekIdentity(BOB)).toBeNull();
		published.set(BOB, await publishedBy(bob));
		const fingerprint = bob.master.getFingerprint().toLowerCase();
		expect(await trust.peekIdentity(' Bob@Example.Test ')).toEqual({
			fingerprint,
			remembered: null,
			checked: false
		});
		expect(trust.pinnedIdentity(BOB)).toBeNull();

		await trust.identityOf(BOB);
		expect(await trust.peekIdentity(BOB)).toEqual({
			fingerprint,
			remembered: fingerprint,
			checked: false
		});
		published.set(BOB, await publishedBy(server));
		expect(await trust.peekIdentity(BOB)).toEqual({
			fingerprint: server.master.getFingerprint().toLowerCase(),
			remembered: fingerprint,
			checked: false
		});
	});

	// Two people compared their safety code. That is remembered for the identity they
	// compared, and only for that one: another identity served later is not "checked".
	it('remembers a compared safety code for that identity only', async () => {
		published.set(BOB, await publishedBy(bob));
		const fingerprint = bob.master.getFingerprint().toLowerCase();
		trust.markChecked(' Bob@Example.Test ', fingerprint.toUpperCase());
		expect(trust.pinnedIdentity(BOB)).toBe(fingerprint);
		expect(await trust.peekIdentity(BOB)).toEqual({
			fingerprint,
			remembered: fingerprint,
			checked: true
		});

		published.set(BOB, await publishedBy(server));
		expect(await trust.peekIdentity(BOB)).toEqual({
			fingerprint: server.master.getFingerprint().toLowerCase(),
			remembered: fingerprint,
			checked: false
		});
	});

	it('still shows a code when the comparison cannot be remembered', async () => {
		published.set(BOB, await publishedBy(bob));
		storageBlocked = true;
		expect(() => trust.markChecked(BOB, bob.master.getFingerprint())).not.toThrow();
		expect((await trust.peekIdentity(BOB))!.checked).toBe(false);
	});

	it('is null for someone who never published, and their Master key once they have', async () => {
		expect(await trust.identityOf(BOB)).toBeNull();
		published.set(BOB, await publishedBy(bob));
		const key = await trust.identityOf(' Bob@Example.Test ');
		expect(key!.getFingerprint()).toBe(bob.master.getFingerprint());
		expect(trust.pinnedIdentity(BOB)).toBe(bob.master.getFingerprint().toLowerCase());
	});

	it('is refused when it changed, disappeared or cannot be read', async () => {
		published.set(BOB, await publishedBy(bob));
		await trust.identityOf(BOB);

		published.set(BOB, await publishedBy(server));
		await expect(trust.identityOf(BOB)).rejects.toMatchObject({
			detail: expect.stringContaining('has changed')
		});
		published.clear();
		await expect(trust.identityOf(BOB)).rejects.toMatchObject({
			detail: expect.stringContaining('can no longer be found')
		});

		pins.clear();
		published.set(BOB, { user_id: BOB, master_public_key: 'garbage', certifications: [] });
		await expect(trust.identityOf(BOB)).rejects.toMatchObject({
			detail: expect.stringContaining('cannot be read')
		});
	});
});

// The ownership key of an organization: the next organization key is encrypted to it, so a
// server that could name one of its own would get that key.
describe('the ownership key of an organization', () => {
	const ORG_ID = '0b6d2c1e-4c1a-4b1e-9f1a-1c2d3e4f5a6b';
	const OTHER_ORG = '11111111-1111-4111-8111-111111111111';
	const EVE = 'eve@example.test';
	let ownershipArmor: string;
	let otherOwnershipArmor: string;

	beforeAll(async () => {
		[ownershipArmor, otherOwnershipArmor] = (
			await Promise.all([
				generatePostQuantumKeyPair('Acme', `ownership+${ORG_ID}@faral.local`),
				generatePostQuantumKeyPair('Acme', `ownership+${ORG_ID}@faral.local`)
			])
		).map((k) => k.publicKeyArmor);
	});

	async function served(
		signer: Person,
		over: { owner?: string; ref?: string; about?: string; public_key?: string } = {}
	): Promise<ServedOwnershipKey> {
		const owner = over.owner ?? BOB;
		return {
			public_key: over.public_key ?? ownershipArmor,
			statement: b64(
				await certifyKey(signer.master, {
					owner,
					purpose: CERT_PURPOSE.orgOwnershipKey,
					ref: over.ref ?? ORG_ID,
					publicKeyArmor: over.about ?? ownershipArmor
				})
			),
			created_by: owner,
			version: 1
		};
	}
	const refused = (p: Promise<unknown>, detail: string) =>
		expect(p).rejects.toSatisfy(
			(err) => err instanceof OwnershipKeyError && err.detail.includes(detail)
		);
	const remembered = () => pins.get(ORG_OWNER_PREFIX + ORG_ID);

	it('is accepted when the owner signed for it, and the owner is remembered', async () => {
		published.set(BOB, await publishedBy(bob));
		expect(trust.rememberedOrgOwner(ORG_ID)).toBeNull();

		const key = await served(bob);
		const checked = await trust.checkOwnershipKey(` ${ORG_ID.toUpperCase()} `, {
			...key,
			created_by: ' Bob@Example.Test '
		});
		expect(checked.fingerprint).toBe(
			(await openpgp.readKey({ armoredKey: ownershipArmor })).getFingerprint().toLowerCase()
		);
		expect(trust.rememberedOrgOwner(ORG_ID)).toEqual({
			address: BOB,
			fingerprint: bob.master.getFingerprint().toLowerCase()
		});
		// The owner's identity is pinned as any other person's is.
		expect(trust.pinnedIdentity(BOB)).toBe(bob.master.getFingerprint().toLowerCase());

		// A later check with the same owner passes and leaves the memory as it is.
		const before = remembered();
		await trust.checkOwnershipKey(ORG_ID, await served(bob));
		expect(remembered()).toBe(before);
	});

	it('uses the key in hand for the account that is signed in, without a lookup', async () => {
		const self = { address: ' Bob@Example.Test ', masterPublicKey: bob.master.toPublic() };
		// Nothing is published: a lookup would find no identity.
		await trust.checkOwnershipKey(ORG_ID, await served(bob), self);
		expect(trust.rememberedOrgOwner(ORG_ID)?.fingerprint).toBe(
			bob.master.getFingerprint().toLowerCase()
		);
		// A statement that another Master key made in the name of this account is refused.
		pins.clear();
		await refused(
			trust.checkOwnershipKey(ORG_ID, await served(server), self),
			'not signed by this Master key'
		);
		expect(remembered()).toBeUndefined();
	});

	it('is refused when another Master key signed the statement', async () => {
		published.set(BOB, await publishedBy(bob));
		await refused(
			trust.checkOwnershipKey(ORG_ID, await served(server)),
			'not signed by this Master key'
		);
		expect(remembered()).toBeUndefined();
	});

	it('is refused when the statement is for another organization, another key or another purpose', async () => {
		published.set(BOB, await publishedBy(bob));
		await refused(
			trust.checkOwnershipKey(ORG_ID, await served(bob, { ref: OTHER_ORG })),
			'another organization'
		);
		await refused(
			trust.checkOwnershipKey(ORG_ID, await served(bob, { about: otherOwnershipArmor })),
			'another key'
		);
		// The server shows a key of its own with the owner's statement about the real key.
		await refused(
			trust.checkOwnershipKey(ORG_ID, await served(bob, { public_key: otherOwnershipArmor })),
			'another key'
		);
		const orgKeyStatement = b64(
			await certifyKey(bob.master, {
				owner: BOB,
				purpose: CERT_PURPOSE.orgKey,
				ref: ORG_ID,
				publicKeyArmor: ownershipArmor
			})
		);
		await refused(
			trust.checkOwnershipKey(ORG_ID, { ...(await served(bob)), statement: orgKeyStatement }),
			'another kind of key'
		);
		await refused(
			trust.checkOwnershipKey(ORG_ID, {
				...(await served(bob)),
				statement: b64(new Uint8Array(8))
			}),
			'not signed by this Master key'
		);
		expect(remembered()).toBeUndefined();
	});

	it('is refused when it is of another kind, or comes without its owner or statement', async () => {
		published.set(BOB, await publishedBy(bob));
		const classical = await classicalKeyPair('Acme', `ownership+${ORG_ID}@faral.local`);
		await refused(
			trust.checkOwnershipKey(
				ORG_ID,
				await served(bob, { public_key: classical.publicKeyArmor, about: classical.publicKeyArmor })
			),
			'of a kind'
		);
		await refused(
			trust.checkOwnershipKey(ORG_ID, { ...(await served(bob)), public_key: 'garbage' }),
			'of a kind'
		);
		for (const missing of ['created_by', 'statement', 'public_key'] as const) {
			await refused(
				trust.checkOwnershipKey(ORG_ID, { ...(await served(bob)), [missing]: '' }),
				'without its owner or statement'
			);
		}
		await refused(trust.checkOwnershipKey('', await served(bob)), 'without its owner');
	});

	it('is refused when the owner has published no identity', async () => {
		await refused(trust.checkOwnershipKey(ORG_ID, await served(bob)), 'published no identity');
		expect(remembered()).toBeUndefined();
	});

	it('is refused when the pinned identity of the owner differs', async () => {
		published.set(BOB, await publishedBy(bob));
		await trust.identityOf(BOB);
		published.set(BOB, await publishedBy(server));
		await refused(
			trust.checkOwnershipKey(ORG_ID, await served(server)),
			'identity of the owner was refused'
		);
		expect(remembered()).toBeUndefined();
	});

	it('passes on a failed read of the identity of the owner', async () => {
		const failing = createKeyTrust({
			fetchPublished: async () => {
				throw new Error('network');
			},
			storage: () => null
		});
		await expect(failing.checkOwnershipKey(ORG_ID, await served(bob))).rejects.toThrow('network');
	});

	// Design test 7: an owner change without the transfer statements.
	it('refuses another owner address than the one it remembers', async () => {
		published.set(BOB, await publishedBy(bob));
		await trust.checkOwnershipKey(ORG_ID, await served(bob));
		const before = remembered();

		// The server names another person as the owner, with a statement that verifies.
		const eve = await person(EVE);
		published.set(EVE, await publishedBy(eve, EVE));
		await refused(
			trust.checkOwnershipKey(ORG_ID, await served(eve, { owner: EVE })),
			'without a statement of the transfer'
		);
		expect(remembered()).toBe(before);
	});

	it('refuses another Master key for the owner it remembers', async () => {
		published.set(BOB, await publishedBy(bob));
		await trust.checkOwnershipKey(ORG_ID, await served(bob));
		const before = remembered();

		// The server serves another identity for the same address. The pin refuses it.
		published.set(BOB, await publishedBy(server));
		await refused(
			trust.checkOwnershipKey(ORG_ID, await served(server)),
			'identity of the owner was refused'
		);
		// Also when the user accepted the new identity of that person: the owner of the
		// organization is remembered separately, and no transfer statement leads to it.
		trust.acceptIdentity(BOB, server.master.getFingerprint());
		await refused(
			trust.checkOwnershipKey(ORG_ID, await served(server)),
			'without a statement of the transfer'
		);
		expect(remembered()).toBe(before);
	});

	it('still checks when the owner cannot be remembered, and reads a damaged entry as none', async () => {
		published.set(BOB, await publishedBy(bob));
		storageBlocked = true;
		await expect(trust.checkOwnershipKey(ORG_ID, await served(bob))).resolves.toBeTruthy();
		await refused(
			trust.checkOwnershipKey(ORG_ID, await served(bob, { ref: OTHER_ORG })),
			'another organization'
		);
		expect(trust.rememberedOrgOwner(ORG_ID)).toBeNull();
		storageBlocked = false;

		for (const damaged of ['not json', '{}', JSON.stringify({ address: BOB, fingerprint: 7 })]) {
			pins.set(ORG_OWNER_PREFIX + ORG_ID, damaged);
			expect(trust.rememberedOrgOwner(ORG_ID)).toBeNull();
		}
	});

	it('accepts no change of owner while transfer statements do not exist', () => {
		const a = { address: BOB, fingerprint: 'aa' };
		expect(ownerChangeAccepted(a, { address: EVE, fingerprint: 'bb' })).toBe(false);
		expect(ownerChangeAccepted(a, a, [])).toBe(false);
	});

	it('says in the language of the user that nothing was changed', () => {
		const err = new OwnershipKeyError('why');
		expect(err.name).toBe('OwnershipKeyError');
		expect(err.message).toContain('could not be verified');
		expect(err.message).toContain('Nothing was changed');
		expect(err.detail).toBe('why');
	});
});

// What the user sees. One calm sentence where they were working; a longer explanation, in
// plain words, for whoever asks; and for a changed identity only, a way to trust again.
describe('what a refusal says to the user', () => {
	const plain = (text: string) =>
		expect(text).not.toMatch(/fingerprint|certif|Master|public key|PGP|pinned|identity key/i);

	it('says an account looks different, and lets the user trust it again after asking', async () => {
		published.set(BOB, await publishedBy(bob));
		await trust.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content);
		published.set(BOB, await publishedBy(server));
		const err: KeyTrustError = await trust
			.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', server.content)
			.catch((e) => e);

		expect(err.code).toBe('identity-changed');
		expect(err.message).toBe(
			"Couldn't use bob@example.test's account. It looks different from last time."
		);
		expect(err.newFingerprint).toBe(server.master.getFingerprint().toLowerCase());
		const explanation = explainKeyTrust(err);
		expect(explanation.title).toBe('Check with bob@example.test before you continue');
		expect(explanation.trustAgainLabel).toBe('They confirmed it');
		expect(explanation.paragraphs.join(' ')).toContain('Nothing was sent or shared');
		[err.message, explanation.title, ...explanation.paragraphs].forEach(plain);

		// The user asked Bob and chooses to trust the account again: the same key now passes,
		// and the old identity is the one that would be refused.
		trust.acceptIdentity(' Bob@Example.Test ', err.newFingerprint!.toUpperCase());
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', server.content)
		).resolves.toBeUndefined();
		published.set(BOB, await publishedBy(bob));
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content)
		).rejects.toMatchObject({ code: 'identity-changed' });
	});

	it('says a person could not be confirmed, with nothing to accept', async () => {
		published.set(BOB, await publishedBy(bob));
		const err: KeyTrustError = await trust
			.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', server.content)
			.catch((e) => e);
		expect(err.code).toBe('unverifiable');
		expect(err.message).toBe(
			"Couldn't confirm bob@example.test's account right now, so it was not used."
		);
		const explanation = explainKeyTrust(err);
		expect(explanation.trustAgainLabel).toBeUndefined();
		// The check also runs when a message is read: the text must hold there too.
		expect(explanation.paragraphs.join(' ')).toContain('If you were reading');
		expect(explanation.paragraphs.join(' ')).toContain('Try again later');
		[err.message, explanation.title, ...explanation.paragraphs].forEach(plain);
	});

	it('says the organization key could not be confirmed, and to tell an administrator', async () => {
		const err: KeyTrustError = await trust
			.checkOrgKey('org-1', bob.content, [
				{ certified_by: BOB, master_public_key: 'garbage', certification: 'AAAA' }
			])
			.catch((e) => e);
		expect(err.code).toBe('org-unverifiable');
		expect(err.message).toBe("Couldn't confirm your organization's key, so it was not used.");
		const explanation = explainKeyTrust(err);
		expect(explanation.trustAgainLabel).toBeUndefined();
		expect(explanation.paragraphs.join(' ')).toContain('Tell your administrator');
		[err.message, explanation.title].forEach(plain);
	});
});

// A shared mailbox has no person behind its address. Its organization vouches for its key,
// and administrators vouch for the organization key.
describe('a mailbox key', () => {
	const ORG = '7b0e8c2e-0c3a-4a52-9a11-2f3b6a1d9c10';
	const ADDRESS = 'support@example.test';
	const ADMIN = 'admin@example.test';
	let admin: Person;
	let orgPrivate: openpgp.PrivateKey;
	let orgArmor: string;
	let mailboxKey: string;
	let serversKey: string;

	const chain = async (
		key: string,
		opts: {
			signer?: openpgp.PrivateKey;
			org?: string;
			address?: string;
			adminCertified?: boolean;
		} = {}
	): Promise<MailboxKeyStatement> => ({
		org_id: opts.org ?? ORG,
		certification: b64(
			await certifyKey(opts.signer ?? orgPrivate, {
				owner: opts.org ?? ORG,
				purpose: CERT_PURPOSE.resourceKey,
				ref: opts.address ?? ADDRESS,
				publicKeyArmor: key
			})
		),
		org_public_key: orgArmor,
		org_key_certifications:
			opts.adminCertified === false
				? []
				: [
						{
							certified_by: ADMIN,
							master_public_key: admin.masterArmor,
							certification: b64(
								await certifyKey(admin.master, {
									owner: ADMIN,
									purpose: CERT_PURPOSE.orgKey,
									ref: opts.org ?? ORG,
									publicKeyArmor: orgArmor
								})
							)
						}
					]
	});

	beforeAll(async () => {
		admin = await person(ADMIN);
		const org = await generateOrgKeyPair('Acme', 'org@example.test');
		orgPrivate = await openpgp.readPrivateKey({ armoredKey: org.privateKeyArmor });
		orgArmor = org.publicKeyArmor;
		// A mailbox key is a Mail key: version 4, Ed25519, a classical and an ML-KEM subkey.
		mailboxKey = (await generateMailKeyPair('Support', ADDRESS)).publicKeyArmor;
		serversKey = (await generateMailKeyPair('Support', ADDRESS)).publicKeyArmor;
	});

	it('is accepted when the whole chain verifies, and the address is remembered', async () => {
		expect(
			await trust.checkMailboxKey(' Support@Example.Test ', mailboxKey, await chain(mailboxKey))
		).toBe('certified');
		expect(pins.get(MAILBOX_CERTIFIED_PREFIX + ADDRESS)).toBe(ORG);
		expect(trust.knownMailbox(' Support@Example.Test ')).toBe(true);
		expect(trust.knownMailbox('other@example.test')).toBe(false);
		expect(trust.pinnedIdentity(ADMIN)).toBe(admin.master.getFingerprint().toLowerCase());
	});

	it('is used as served while nobody has vouched for it', async () => {
		expect(await trust.checkMailboxKey(ADDRESS, mailboxKey, { org_id: ORG })).toBe('uncertified');
		expect(
			await trust.checkMailboxKey(ADDRESS, mailboxKey, { org_id: ORG, certification: null })
		).toBe('uncertified');
		expect(pins.has(MAILBOX_CERTIFIED_PREFIX + ADDRESS)).toBe(false);
	});

	// The server swaps the mailbox key. It cannot make the organization's statement for it.
	it('is refused when the served key is not the one the organization certified', async () => {
		const err: KeyTrustError = await trust
			.checkMailboxKey(ADDRESS, serversKey, await chain(mailboxKey))
			.catch((e) => e);
		expect(err).toBeInstanceOf(KeyTrustError);
		expect(err.code).toBe('unverifiable');
		expect(err.detail).toContain('not the one its organization certified');
		expect(err.message).toBe(
			"Couldn't confirm support@example.test's account right now, so it was not used."
		);
	});

	it('is refused when the statement is signed by something other than the organization key, or is for another address', async () => {
		await expect(
			trust.checkMailboxKey(ADDRESS, serversKey, await chain(serversKey, { signer: admin.master }))
		).rejects.toMatchObject({ code: 'unverifiable' });
		await expect(
			trust.checkMailboxKey(
				ADDRESS,
				mailboxKey,
				await chain(mailboxKey, { address: 'sales@example.test' })
			)
		).rejects.toMatchObject({ code: 'unverifiable' });
	});

	it('is refused when it was vouched for before and is not now, or another organization claims it', async () => {
		await trust.checkMailboxKey(ADDRESS, mailboxKey, await chain(mailboxKey));
		await expect(trust.checkMailboxKey(ADDRESS, serversKey, { org_id: ORG })).rejects.toMatchObject(
			{ detail: expect.stringContaining('certification is missing') }
		);
		await expect(
			trust.checkMailboxKey(ADDRESS, mailboxKey, { org_id: 'another-org' })
		).rejects.toMatchObject({ detail: expect.stringContaining('another organization') });
	});

	// A statement by an organization key that no administrator vouches for is not worth
	// remembering: the server could have made both.
	it('does not remember a chain that ends at an organization key nobody vouches for', async () => {
		expect(
			await trust.checkMailboxKey(
				ADDRESS,
				mailboxKey,
				await chain(mailboxKey, { adminCertified: false })
			)
		).toBe('uncertified');
		expect(pins.has(MAILBOX_CERTIFIED_PREFIX + ADDRESS)).toBe(false);
	});

	it('is refused when the organization key itself fails its check', async () => {
		const bad = await chain(mailboxKey);
		bad.org_key_certifications = [
			{ certified_by: ADMIN, master_public_key: 'garbage', certification: 'AAAA' }
		];
		await expect(trust.checkMailboxKey(ADDRESS, mailboxKey, bad)).rejects.toMatchObject({
			detail: expect.stringContaining('organization key behind the mailbox')
		});
	});

	it('still checks when nothing can be stored', async () => {
		storageBlocked = true;
		expect(await trust.checkMailboxKey(ADDRESS, mailboxKey, await chain(mailboxKey))).toBe(
			'certified'
		);
		await expect(
			trust.checkMailboxKey(ADDRESS, serversKey, await chain(mailboxKey))
		).rejects.toBeInstanceOf(KeyTrustError);
	});

	// The chain starts at the organization key, which is post-quantum, and so is what it signs.
	// A member received the private key of a shared resource from the server. Before anything
	// is encrypted to it, it must be the key the organization signed for. There is no
	// "uncertified" here: what cannot be confirmed is refused.
	describe('held by a member', () => {
		const CALENDAR = '0a6e1f4c-52d1-4c1b-9d0e-6f3b1a2c4d5e';
		const mailbox = { kind: 'mailbox', address: ADDRESS } as const;
		const calendar = { kind: 'calendar', resourceId: CALENDAR } as const;
		const forCalendar = async (
			key: string,
			resourceId = CALENDAR
		): Promise<MailboxKeyStatement> => ({
			...(await chain(key)),
			certification: b64(
				await certifyKey(orgPrivate, {
					owner: ORG,
					purpose: CERT_PURPOSE.calendarKey,
					ref: resourceId,
					publicKeyArmor: key
				})
			)
		});

		it('is accepted when the organization signed for it', async () => {
			await expect(
				trust.checkResourceKey(mailbox, mailboxKey, await chain(mailboxKey))
			).resolves.toBeUndefined();
			await expect(
				trust.checkResourceKey(calendar, mailboxKey, await forCalendar(mailboxKey))
			).resolves.toBeUndefined();
		});

		// The attack this exists for: the server makes a key pair and wraps it to the member.
		it('is refused when it is a key the server made', async () => {
			const err: KeyTrustError = await trust
				.checkResourceKey(mailbox, serversKey, await chain(mailboxKey))
				.catch((e) => e);
			expect(err).toBeInstanceOf(KeyTrustError);
			expect(err.detail).toContain('not the one your organization certified');
			expect(err.detail).toContain('An administrator must replace the key');
			await expect(
				trust.checkResourceKey(calendar, serversKey, await forCalendar(mailboxKey))
			).rejects.toBeInstanceOf(KeyTrustError);
		});

		it('is refused when it has no statement at all', async () => {
			for (const statement of [
				{ org_id: ORG },
				{ org_id: ORG, certification: null },
				{ ...(await chain(mailboxKey)), certification: '' }
			]) {
				const err: KeyTrustError = await trust
					.checkResourceKey(mailbox, mailboxKey, statement)
					.catch((e) => e);
				expect(err).toBeInstanceOf(KeyTrustError);
				expect(err.detail).toContain('is not signed by your organization');
			}
		});

		it('is refused when no administrator certified the organization key', async () => {
			const err: KeyTrustError = await trust
				.checkResourceKey(mailbox, mailboxKey, await chain(mailboxKey, { adminCertified: false }))
				.catch((e) => e);
			expect(err).toBeInstanceOf(KeyTrustError);
			expect(err.detail).toContain('organization key');
		});

		it('is refused when the statement is about another resource, another kind or another organization', async () => {
			// Another mailbox of the same organization.
			await expect(
				trust.checkResourceKey(
					mailbox,
					mailboxKey,
					await chain(mailboxKey, { address: 'sales@example.test' })
				)
			).rejects.toBeInstanceOf(KeyTrustError);
			// Another calendar.
			await expect(
				trust.checkResourceKey(
					calendar,
					mailboxKey,
					await forCalendar(mailboxKey, '11111111-1111-4111-8111-111111111111')
				)
			).rejects.toBeInstanceOf(KeyTrustError);
			// A mailbox statement for a calendar, and a calendar statement for a mailbox.
			await expect(
				trust.checkResourceKey(calendar, mailboxKey, await chain(mailboxKey, { address: CALENDAR }))
			).rejects.toBeInstanceOf(KeyTrustError);
			await expect(
				trust.checkResourceKey(
					{ kind: 'mailbox', address: CALENDAR },
					mailboxKey,
					await forCalendar(mailboxKey)
				)
			).rejects.toBeInstanceOf(KeyTrustError);
			// A statement of another organization's key.
			const other = await openpgp.readPrivateKey({
				armoredKey: (await generateOrgKeyPair('Other', 'org@other.test')).privateKeyArmor
			});
			await expect(
				trust.checkResourceKey(mailbox, mailboxKey, await chain(mailboxKey, { signer: other }))
			).rejects.toBeInstanceOf(KeyTrustError);
		});

		// The server serves the key that was replaced as if it were the current one.
		it('is refused when it is older than the newest key seen for the resource', async () => {
			const signedAt = async (key: string, when: string): Promise<MailboxKeyStatement> => ({
				...(await chain(key)),
				certification: b64(
					await certifyKey(
						orgPrivate,
						{ owner: ORG, purpose: CERT_PURPOSE.calendarKey, ref: CALENDAR, publicKeyArmor: key },
						new Date(when)
					)
				)
			});
			const first = await signedAt(mailboxKey, '2026-11-01T10:00:00Z');
			const second = await signedAt(serversKey, '2026-11-10T10:00:00Z');
			await trust.checkResourceKey(calendar, mailboxKey, first);
			await trust.checkResourceKey(calendar, serversKey, second);
			await expect(trust.checkResourceKey(calendar, mailboxKey, first)).rejects.toMatchObject({
				detail: expect.stringContaining('an older key')
			});
			await expect(trust.checkResourceKey(calendar, serversKey, second)).resolves.toBeUndefined();
		});

		it('is refused when the resource cannot be named', async () => {
			await expect(
				trust.checkResourceKey(
					{ kind: 'mailbox', address: ' ' },
					mailboxKey,
					await chain(mailboxKey)
				)
			).rejects.toBeInstanceOf(KeyTrustError);
			await expect(
				trust.checkResourceKey(mailbox, mailboxKey, { ...(await chain(mailboxKey)), org_id: '' })
			).rejects.toBeInstanceOf(KeyTrustError);
		});
	});

	describe('and the kind of key behind it', () => {
		it('is a version 4 key that a version 6 organization key signed for with ML-DSA', async () => {
			expect((await openpgp.readKey({ armoredKey: mailboxKey })).keyPacket.version).toBe(4);
			const statement = await chain(mailboxKey);
			const message = await openpgp.readMessage({
				binaryMessage: Buffer.from(statement.certification!, 'base64')
			});
			const verified = await openpgp.verify({
				message,
				verificationKeys: await openpgp.readKey({ armoredKey: orgArmor })
			});
			expect(
				(await verified.signatures[0].signature).packets.map((p) => p.publicKeyAlgorithm)
			).toEqual([30]);
			expect(await trust.checkMailboxKey(ADDRESS, mailboxKey, statement)).toBe('certified');
		});

		it('is refused when the organization key is a version 4 key, although every statement verifies', async () => {
			const oldOrg = await classicalKeyPair('Acme', 'org@example.test');
			const statement: MailboxKeyStatement = {
				org_id: ORG,
				certification: b64(
					await certifyKey(await openpgp.readPrivateKey({ armoredKey: oldOrg.privateKeyArmor }), {
						owner: ORG,
						purpose: CERT_PURPOSE.resourceKey,
						ref: ADDRESS,
						publicKeyArmor: mailboxKey
					})
				),
				org_public_key: oldOrg.publicKeyArmor,
				org_key_certifications: [
					{
						certified_by: ADMIN,
						master_public_key: admin.masterArmor,
						certification: b64(
							await certifyKey(admin.master, {
								owner: ADMIN,
								purpose: CERT_PURPOSE.orgKey,
								ref: ORG,
								publicKeyArmor: oldOrg.publicKeyArmor
							})
						)
					}
				]
			};
			const err: KeyTrustError = await trust
				.checkMailboxKey(ADDRESS, mailboxKey, statement)
				.catch((e) => e);
			expect(err).toBeInstanceOf(KeyTrustError);
			expect(err.code).toBe('unverifiable');
			expect(err.detail).toContain('organization key behind the mailbox');
			expect(err.detail).toContain('of a kind that Faral does not accept');
			// Without an administrator's statement it is not "nobody vouched yet" either.
			await expect(
				trust.checkMailboxKey(ADDRESS, mailboxKey, { ...statement, org_key_certifications: [] })
			).rejects.toBeInstanceOf(KeyTrustError);
			expect(pins.has(MAILBOX_CERTIFIED_PREFIX + ADDRESS)).toBe(false);
		});

		// A mailbox key may sign for the key that replaces it (a link of the chain). It may not
		// sign in the organization's place: that statement must carry the post-quantum signature.
		it('is refused when a mailbox key signed the statement in the place of the organization', async () => {
			const first = await generateMailKeyPair('Support', ADDRESS);
			const second = await generateMailKeyPair('Support', ADDRESS);
			const firstKey = await openpgp.readPrivateKey({ armoredKey: first.privateKeyArmor });
			// The Ed25519 statement where the organization's belongs, with the real organization key.
			const inPlace = await chain(second.publicKeyArmor, { signer: firstKey });
			await expect(
				trust.checkMailboxKey(ADDRESS, second.publicKeyArmor, inPlace)
			).rejects.toMatchObject({
				code: 'unverifiable',
				detail: expect.stringContaining('not the one its organization certified')
			});
			// The mailbox key served as if it were the organization key.
			const asOrg: MailboxKeyStatement = {
				...inPlace,
				org_public_key: first.publicKeyArmor,
				org_key_certifications: []
			};
			await expect(
				trust.checkMailboxKey(ADDRESS, second.publicKeyArmor, asOrg)
			).rejects.toMatchObject({
				detail: expect.stringContaining('of a kind that Faral does not accept')
			});

			// The same Ed25519 statement as a link, behind the organization's own statement for
			// the first key, is accepted.
			const good: MailboxKeyStatement = {
				...(await chain(first.publicKeyArmor)),
				chain: [{ public_key: first.publicKeyArmor, certification: inPlace.certification! }]
			};
			expect(await trust.checkMailboxKey(ADDRESS, second.publicKeyArmor, good)).toBe('certified');
		});
	});

	// Mail sent as a mailbox carries the signature of the key the mailbox had then. A reader
	// outside the mailbox gets the replaced keys from the server, and uses only those that the
	// organization vouches for, for checking signatures.
	describe('the keys it had before, for checking a signature', () => {
		const history = async (
			keys: string[],
			opts: Parameters<typeof chain>[1] = {}
		): Promise<import('./trust').MailboxKeyHistory> => {
			const statements = await Promise.all(keys.map((k) => chain(k, opts)));
			return {
				org_id: opts.org ?? ORG,
				org_public_key: orgArmor,
				org_key_certifications: statements[0]?.org_key_certifications ?? [],
				previous_keys: keys.map((public_key, i) => ({
					public_key,
					certification: statements[i].certification
				}))
			};
		};

		// The browser knows the address as a mailbox of this organization: the check of its
		// current key left the mark.
		beforeEach(() => void pins.set(MAILBOX_CERTIFIED_PREFIX + ADDRESS, ORG));

		it('are the ones the organization vouches for, and nothing new is remembered about them', async () => {
			const before = new Map(pins);
			expect(
				await trust.previousMailboxKeys(' Support@Example.Test ', await history([mailboxKey]))
			).toEqual([mailboxKey]);
			// No memory of a newest key, and no mark that the address was vouched for: these
			// keys are not encrypted to.
			const added = [...pins.keys()].filter((k) => !before.has(k));
			expect(added.filter((k) => k.includes(ADDRESS))).toEqual([]);
		});

		// The server makes an organization, an administrator and a "previous mailbox key" for
		// the address of a person. Every statement verifies; the address is the lie.
		it('are none for an address this browser knows as a person', async () => {
			const victim = await person(ADDRESS);
			trust.acceptIdentity(ADDRESS, victim.master.getFingerprint());
			expect(await trust.previousMailboxKeys(ADDRESS, await history([mailboxKey]))).toEqual([]);
		});

		it('are none for an address this browser never saw as a mailbox', async () => {
			pins.delete(MAILBOX_CERTIFIED_PREFIX + ADDRESS);
			expect(await trust.previousMailboxKeys(ADDRESS, await history([mailboxKey]))).toEqual([]);
		});

		it('leave out a key of the server, and a key with no statement', async () => {
			const h = await history([mailboxKey]);
			// The statement is about the mailbox key; the server puts its own key next to it.
			h.previous_keys!.push({
				public_key: serversKey,
				certification: h.previous_keys![0].certification
			});
			h.previous_keys!.push({ public_key: serversKey, certification: null });
			expect(await trust.previousMailboxKeys(ADDRESS, h)).toEqual([mailboxKey]);
		});

		it('are none when the statement is for another mailbox or by another signer', async () => {
			expect(
				await trust.previousMailboxKeys(
					ADDRESS,
					await history([mailboxKey], { address: 'other@example.test' })
				)
			).toEqual([]);
			const stranger = await generateOrgKeyPair('Other', 'org@other.test');
			expect(
				await trust.previousMailboxKeys(
					ADDRESS,
					await history([mailboxKey], {
						signer: await openpgp.readPrivateKey({ armoredKey: stranger.privateKeyArmor })
					})
				)
			).toEqual([]);
		});

		// The server could make an organization key and sign anything with it.
		it('are none when no administrator vouches for the organization key', async () => {
			expect(
				await trust.previousMailboxKeys(
					ADDRESS,
					await history([mailboxKey], { adminCertified: false })
				)
			).toEqual([]);
		});

		it('are none for a mailbox that another organization vouched for before', async () => {
			pins.set(MAILBOX_CERTIFIED_PREFIX + ADDRESS, 'another-organization');
			expect(await trust.previousMailboxKeys(ADDRESS, await history([mailboxKey]))).toEqual([]);
		});

		it('are none when the server gives no keys or no organization key', async () => {
			expect(await trust.previousMailboxKeys(ADDRESS, { org_id: ORG })).toEqual([]);
			const h = await history([mailboxKey]);
			expect(await trust.previousMailboxKeys(ADDRESS, { ...h, org_public_key: undefined })).toEqual(
				[]
			);
			expect(await trust.previousMailboxKeys(ADDRESS, { ...h, previous_keys: [] })).toEqual([]);
		});

		// The owner of an extra personal mailbox replaced its key: the organization's statement
		// is about the first key, and that key signed for the next.
		it('follow the statements that lead from a key the organization signed for', async () => {
			const first = await generateMailKeyPair('Support', ADDRESS);
			const second = await generateMailKeyPair('Support', ADDRESS);
			const link = b64(
				await certifyKey(await openpgp.readPrivateKey({ armoredKey: first.privateKeyArmor }), {
					owner: ORG,
					purpose: CERT_PURPOSE.resourceKey,
					ref: ADDRESS,
					publicKeyArmor: second.publicKeyArmor
				})
			);
			const h = await history([first.publicKeyArmor]);
			h.previous_keys!.unshift({
				public_key: second.publicKeyArmor,
				certification: h.previous_keys![0].certification,
				chain: [{ public_key: first.publicKeyArmor, certification: link }]
			});
			expect(await trust.previousMailboxKeys(ADDRESS, h)).toEqual([
				second.publicKeyArmor,
				first.publicKeyArmor
			]);
		});
	});

	// A mailbox key is replaced at a member change or a rotation. The statement for the old
	// key was true once: a server could serve the old key again with it.
	describe('that was replaced', () => {
		const at = (iso: string) => new Date(iso);
		const dated = async (key: string, when: Date): Promise<MailboxKeyStatement> => ({
			...(await chain(key)),
			certification: b64(
				await certifyKey(
					orgPrivate,
					{ owner: ORG, purpose: CERT_PURPOSE.resourceKey, ref: ADDRESS, publicKeyArmor: key },
					when
				)
			)
		});

		it('refuses the older key once the newer one was seen', async () => {
			const older = await dated(mailboxKey, at('2026-11-01T10:00:00Z'));
			const newer = await dated(serversKey, at('2026-11-10T10:00:00Z'));
			expect(await trust.checkMailboxKey(ADDRESS, mailboxKey, older)).toBe('certified');
			expect(await trust.checkMailboxKey(ADDRESS, serversKey, newer)).toBe('certified');
			await expect(trust.checkMailboxKey(ADDRESS, mailboxKey, older)).rejects.toMatchObject({
				detail: expect.stringContaining('an older key')
			});
			// The newer key keeps working, and so does a new statement for it (an organization
			// key rotation signs the same key again).
			expect(await trust.checkMailboxKey(ADDRESS, serversKey, newer)).toBe('certified');
			expect(
				await trust.checkMailboxKey(
					ADDRESS,
					serversKey,
					await dated(serversKey, at('2026-11-12T10:00:00Z'))
				)
			).toBe('certified');
			await expect(
				trust.checkMailboxKey(
					ADDRESS,
					mailboxKey,
					await dated(mailboxKey, at('2026-11-11T10:00:00Z'))
				)
			).rejects.toMatchObject({ detail: expect.stringContaining('an older key') });
		});

		// Two administrators' clocks differ a little: a key signed for "two minutes earlier"
		// is the next key, not an older one.
		it('allows for a small difference between clocks', async () => {
			expect(
				await trust.checkMailboxKey(
					ADDRESS,
					mailboxKey,
					await dated(mailboxKey, at('2026-11-10T10:00:00Z'))
				)
			).toBe('certified');
			expect(
				await trust.checkMailboxKey(
					ADDRESS,
					serversKey,
					await dated(serversKey, at('2026-11-10T09:58:00Z'))
				)
			).toBe('certified');
		});

		it('still checks the key when nothing can be remembered', async () => {
			storageBlocked = true;
			expect(
				await trust.checkMailboxKey(
					ADDRESS,
					serversKey,
					await dated(serversKey, at('2026-11-10T10:00:00Z'))
				)
			).toBe('certified');
			expect(
				await trust.checkMailboxKey(
					ADDRESS,
					mailboxKey,
					await dated(mailboxKey, at('2026-11-01T10:00:00Z'))
				)
			).toBe('certified');
		});
	});

	// The owner of a personal mailbox replaced its key. The owner does not hold the
	// organization key: each new key is signed for with the key before it.
	describe('that its owner replaced', () => {
		const sign = async (signerArmor: string, publicKeyArmor: string, ref = ADDRESS) =>
			b64(
				await certifyKey(await openpgp.readPrivateKey({ armoredKey: signerArmor }), {
					owner: ORG,
					purpose: CERT_PURPOSE.resourceKey,
					ref,
					publicKeyArmor
				})
			);
		const replaced = async () => {
			const first = await generateMailKeyPair('Private', ADDRESS);
			const second = await generateMailKeyPair('Private', ADDRESS);
			const third = await generateMailKeyPair('Private', ADDRESS);
			const statement = await chain(first.publicKeyArmor);
			const links = [
				{
					public_key: first.publicKeyArmor,
					certification: await sign(first.privateKeyArmor, second.publicKeyArmor)
				},
				{
					public_key: second.publicKeyArmor,
					certification: await sign(second.privateKeyArmor, third.publicKeyArmor)
				}
			];
			return { first, second, third, statement, links };
		};

		it('is accepted when every key signed for the next, back to the organization', async () => {
			const r = await replaced();
			// Each link is signed by a mailbox key: version 4, an Ed25519 signature.
			const link = await openpgp.verify({
				message: await openpgp.readMessage({
					binaryMessage: Buffer.from(r.links[0].certification, 'base64')
				}),
				verificationKeys: await openpgp.readKey({ armoredKey: r.first.publicKeyArmor })
			});
			await expect(link.signatures[0].verified).resolves.toBe(true);
			expect((await link.signatures[0].signature).packets.map((p) => p.publicKeyAlgorithm)).toEqual(
				[openpgp.enums.publicKey.eddsaLegacy]
			);
			expect(
				await trust.checkMailboxKey(ADDRESS, r.second.publicKeyArmor, {
					...r.statement,
					chain: r.links.slice(0, 1)
				})
			).toBe('certified');
			expect(
				await trust.checkMailboxKey(ADDRESS, r.third.publicKeyArmor, {
					...r.statement,
					chain: r.links
				})
			).toBe('certified');
		});

		// After the third key was seen, the second key with its (true) shorter chain is an
		// older key.
		it('is refused when an earlier key of the chain is served again', async () => {
			const first = await generateMailKeyPair('Private', ADDRESS);
			const second = await generateMailKeyPair('Private', ADDRESS);
			const third = await generateMailKeyPair('Private', ADDRESS);
			const signAt = async (signerArmor: string, publicKeyArmor: string, iso: string) =>
				b64(
					await certifyKey(
						await openpgp.readPrivateKey({ armoredKey: signerArmor }),
						{ owner: ORG, purpose: CERT_PURPOSE.resourceKey, ref: ADDRESS, publicKeyArmor },
						new Date(iso)
					)
				);
			const statement = await chain(first.publicKeyArmor);
			const toSecond = {
				public_key: first.publicKeyArmor,
				certification: await signAt(
					first.privateKeyArmor,
					second.publicKeyArmor,
					'2026-11-05T10:00:00Z'
				)
			};
			const toThird = {
				public_key: second.publicKeyArmor,
				certification: await signAt(
					second.privateKeyArmor,
					third.publicKeyArmor,
					'2026-11-09T10:00:00Z'
				)
			};

			expect(
				await trust.checkMailboxKey(ADDRESS, third.publicKeyArmor, {
					...statement,
					chain: [toSecond, toThird]
				})
			).toBe('certified');
			await expect(
				trust.checkMailboxKey(ADDRESS, second.publicKeyArmor, { ...statement, chain: [toSecond] })
			).rejects.toMatchObject({ detail: expect.stringContaining('an older key') });
		});

		it('is refused when a step is missing, signed by another key, or for another mailbox', async () => {
			const r = await replaced();
			const refused = (
				key: string,
				links: { public_key: string; certification: string }[],
				statement = r.statement
			) =>
				expect(
					trust.checkMailboxKey(ADDRESS, key, { ...statement, chain: links })
				).rejects.toMatchObject({ code: 'unverifiable' });

			// The server's own key at the end of a true chain.
			await refused(serversKey, r.links);
			// A step left out: the first key did not sign for the third.
			await refused(r.third.publicKeyArmor, r.links.slice(0, 1));
			// The steps in another order.
			await refused(r.third.publicKeyArmor, [r.links[1], r.links[0]]);
			// A step signed by a key that is not in the chain (the server's).
			const server = await generateMailKeyPair('Private', ADDRESS);
			await refused(r.third.publicKeyArmor, [
				r.links[0],
				{
					public_key: r.second.publicKeyArmor,
					certification: await sign(server.privateKeyArmor, r.third.publicKeyArmor)
				}
			]);
			// A chain that starts at a key the organization did not sign for.
			await refused(r.third.publicKeyArmor, [
				{
					public_key: server.publicKeyArmor,
					certification: await sign(server.privateKeyArmor, r.third.publicKeyArmor)
				}
			]);
			// A step that is a statement about another mailbox.
			await refused(r.second.publicKeyArmor, [
				{
					public_key: r.first.publicKeyArmor,
					certification: await sign(
						r.first.privateKeyArmor,
						r.second.publicKeyArmor,
						'other@acme.test'
					)
				}
			]);
			// Without the chain, the organization's statement is about another key.
			await refused(r.third.publicKeyArmor, []);
			// A chain longer than a client follows.
			await refused(
				r.third.publicKeyArmor,
				Array.from({ length: 65 }, () => r.links[0])
			);
		});
	});

	// The organization's statement covers the primary key. Once the mailbox key was seen with
	// its ML-KEM subkey, the same key without it is an older form.
	it('refuses the form without the ML-KEM subkey once the key was seen with it', async () => {
		const pair = await classicalKeyPair('Support', ADDRESS);
		const both = await addPostQuantumSubkeyToMailKey(pair.privateKeyArmor);
		const statement = await chain(pair.publicKeyArmor);

		expect(await trust.checkMailboxKey(ADDRESS, pair.publicKeyArmor, statement)).toBe('certified');
		expect(await trust.checkMailboxKey(ADDRESS, both.publicKeyArmor, statement)).toBe('certified');
		await expect(
			trust.checkMailboxKey(ADDRESS, pair.publicKeyArmor, statement)
		).rejects.toMatchObject({
			detail: expect.stringContaining('older, weaker form')
		});
		expect(await trust.checkMailboxKey(ADDRESS, both.publicKeyArmor, statement)).toBe('certified');
	});
});

// A Mail key keeps its classical subkey for outside senders. What must not come back is the
// form WITHOUT the ML-KEM subkey: a Faral sender would then encrypt classically only.
describe('a Mail key that got its ML-KEM subkey', () => {
	it('is used, and the form without the subkey is refused afterwards', async () => {
		// A Mail key from before it had the subkey.
		const mail = await classicalKeyPair('P', BOB);
		const master = await generatePostQuantumKeyPair('P', `master+${BOB}`);
		const masterKey = await openpgp.readPrivateKey({ armoredKey: master.privateKeyArmor });
		published.set(BOB, {
			user_id: BOB,
			master_public_key: master.publicKeyArmor,
			certifications: [
				{
					purpose: 'mail-key',
					ref: BOB,
					certification: b64(
						await certifyKey(masterKey, {
							owner: BOB,
							purpose: CERT_PURPOSE.mailKey,
							ref: BOB,
							publicKeyArmor: mail.publicKeyArmor
						})
					)
				}
			]
		});
		const both = await addPostQuantumSubkeyToMailKey(mail.privateKeyArmor);

		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, mail.publicKeyArmor)
		).resolves.toBeUndefined();
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, both.publicKeyArmor)
		).resolves.toBeUndefined();
		const err: KeyTrustError = await trust
			.checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, mail.publicKeyArmor)
			.catch((e) => e);
		expect(err).toBeInstanceOf(KeyTrustError);
		expect(err.detail).toContain('older, weaker form');
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, both.publicKeyArmor)
		).resolves.toBeUndefined();
	});

	// The owner replaced the Mail key (a rollover). The statement for the old key was true
	// once; the old key is not used again.
	it('refuses the key the address had before it was replaced', async () => {
		const before = await generateMailKeyPair('P', BOB);
		const after = await generateMailKeyPair('P', BOB);
		const master = await generatePostQuantumKeyPair('P', `master+${BOB}`);
		const masterKey = await openpgp.readPrivateKey({ armoredKey: master.privateKeyArmor });
		const serve = async (publicKeyArmor: string, iso: string) =>
			published.set(BOB, {
				user_id: BOB,
				master_public_key: master.publicKeyArmor,
				certifications: [
					{
						purpose: 'mail-key',
						ref: BOB,
						certification: b64(
							await certifyKey(
								masterKey,
								{ owner: BOB, purpose: CERT_PURPOSE.mailKey, ref: BOB, publicKeyArmor },
								new Date(iso)
							)
						)
					}
				]
			});

		await serve(before.publicKeyArmor, '2026-11-01T10:00:00Z');
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, before.publicKeyArmor)
		).resolves.toBeUndefined();
		await serve(after.publicKeyArmor, '2026-11-17T17:19:00Z');
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, after.publicKeyArmor)
		).resolves.toBeUndefined();

		// The server serves the old key with the old statement again.
		await serve(before.publicKeyArmor, '2026-11-01T10:00:00Z');
		const err: KeyTrustError = await trust
			.checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, before.publicKeyArmor)
			.catch((e) => e);
		expect(err).toBeInstanceOf(KeyTrustError);
		expect(err.detail).toContain('an older key');

		// Something unreadable in storage is treated as nothing remembered.
		pins.set('faral:key-newest:' + BOB, 'not json');
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, before.publicKeyArmor)
		).resolves.toBeUndefined();
	});

	// The mark is kept for the Mail key of an address. A person's Content key has no classical
	// subkey at all and is not held to it.
	it('does not hold the Content key to the Mail key rule', async () => {
		published.set(BOB, await publishedBy(bob));
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, bob.mail)
		).resolves.toBeUndefined();
		expect(pins.get(MAIL_POST_QUANTUM_PREFIX + BOB)).toBe('1');
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content)
		).resolves.toBeUndefined();
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, bob.mail)
		).resolves.toBeUndefined();
		// A Content key leaves no mark of its own.
		expect([...pins.keys()].filter((k) => k.startsWith('faral:key-pq:'))).toEqual([]);
	});
});

// Mail that a person signed with a key they have since replaced is still in the mailbox.
// The old public key checks that signature when the person's identity vouches for it.
describe('the Mail keys an address had before', () => {
	it('returns only the keys the pinned identity vouches for, for that address', async () => {
		const master = await generatePostQuantumKeyPair('P', `master+${BOB}`);
		const masterKey = await openpgp.readPrivateKey({ armoredKey: master.privateKeyArmor });
		const other = await openpgp.readPrivateKey({
			armoredKey: (await generatePostQuantumKeyPair('E', 'master+eve@example.org')).privateKeyArmor
		});
		const old = await generateMailKeyPair('P', BOB);
		const aliasOld = await generateMailKeyPair('P', 'alias@example.org');
		const forged = await generateMailKeyPair('P', BOB);
		const statement = async (key: openpgp.PrivateKey, publicKeyArmor: string, ref = BOB) =>
			b64(
				await certifyKey(key, { owner: BOB, purpose: CERT_PURPOSE.mailKey, ref, publicKeyArmor })
			);
		published.set(BOB, {
			user_id: BOB,
			master_public_key: master.publicKeyArmor,
			certifications: [],
			previous_mail_keys: [
				{
					ref: BOB,
					public_key_armor: old.publicKeyArmor,
					certification: await statement(masterKey, old.publicKeyArmor)
				},
				// Another address of the same account, a key someone else signed for, and a
				// statement about another key.
				{
					ref: 'alias@example.org',
					public_key_armor: aliasOld.publicKeyArmor,
					certification: await statement(masterKey, aliasOld.publicKeyArmor, 'alias@example.org')
				},
				{
					ref: BOB,
					public_key_armor: forged.publicKeyArmor,
					certification: await statement(other, forged.publicKeyArmor)
				},
				{
					ref: BOB,
					public_key_armor: forged.publicKeyArmor,
					certification: await statement(masterKey, old.publicKeyArmor)
				}
			]
		});

		expect(await trust.previousMailKeys(' ' + BOB.toUpperCase())).toEqual([old.publicKeyArmor]);

		// A statement made for the key after it was replaced has a purpose of its own. It is
		// accepted here, for the check of an old signature.
		const retired = await generateMailKeyPair('P', BOB);
		const before = published.get(BOB)!;
		published.set(BOB, {
			...before,
			previous_mail_keys: [
				{
					ref: BOB,
					public_key_armor: retired.publicKeyArmor,
					certification: b64(
						await certifyKey(masterKey, {
							owner: BOB,
							purpose: CERT_PURPOSE.retiredMailKey,
							ref: BOB,
							publicKeyArmor: retired.publicKeyArmor
						})
					)
				}
			]
		});
		expect(await trust.previousMailKeys(BOB)).toEqual([retired.publicKeyArmor]);

		// The server now serves that statement as the statement of the current Mail key. It
		// is refused: mail is never encrypted to a key that its owner replaced.
		published.set(BOB, {
			...before,
			certifications: [
				{
					purpose: CERT_PURPOSE.mailKey,
					ref: BOB,
					certification: published.get(BOB)!.previous_mail_keys![0].certification
				}
			],
			previous_mail_keys: []
		});
		await expect(
			trust.checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, retired.publicKeyArmor)
		).rejects.toBeInstanceOf(KeyTrustError);
		published.set(BOB, before);

		// An identity that is not the one remembered vouches for nothing.
		const stranger = await generatePostQuantumKeyPair('P', `master+${BOB}`);
		published.set(BOB, { ...published.get(BOB)!, master_public_key: stranger.publicKeyArmor });
		expect(await trust.previousMailKeys(BOB)).toEqual([]);
	});

	it('is empty for a person who published nothing or has no earlier key', async () => {
		expect(await trust.previousMailKeys('nobody@example.org')).toEqual([]);
		const master = await generatePostQuantumKeyPair('P', `master+${BOB}`);
		published.set(BOB, {
			user_id: BOB,
			master_public_key: master.publicKeyArmor,
			certifications: []
		});
		expect(await trust.previousMailKeys(BOB)).toEqual([]);
	});
});

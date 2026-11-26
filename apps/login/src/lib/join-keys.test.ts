import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';
import { CERT_PURPOSE, certifyKey, verifyCertification } from '@faral/keys/certify';
import {
	checkInviteOrgKey,
	firstOwnerOrgCopy,
	KeyTrustError,
	newAccountCertifications,
	inviteLinkFingerprint,
	InviteKeyMismatchError,
	InviteLinkIncompleteError
} from './join-keys.js';
import { openOrgAdminKey } from '@faral/keys/org-admin-key';
import {
	generateMailKeyPair,
	generatePostQuantumKeyPair,
	isFaralOnlyKey
} from '@faral/keys/post-quantum';
import type { PublicInvite } from './api/srp.js';

// The join page: the organization key is checked before a Master key is encrypted to it, and
// a new account sends statements about its own keys.

const ORG = '7b0e8c2e-0c3a-4a52-9a11-2f3b6a1d9c10';
const ADMIN = 'owner@acme.test';
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
const bytes = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));
const store = new Map<string, string>();

async function parsed(made: { privateKeyArmor: string; publicKeyArmor: string }) {
	return {
		priv: await openpgp.readPrivateKey({ armoredKey: made.privateKeyArmor }),
		privArmor: made.privateKeyArmor,
		pub: made.publicKeyArmor
	};
}
/** A key of the kind a Master, Content or organization key is: version 6, post-quantum. */
const pair = async (email: string) => parsed(await generatePostQuantumKeyPair('Test', email));
/** A key of the kind a Mail key is: a classical and an ML-KEM subkey. */
const mailPair = async (email: string) => parsed(await generateMailKeyPair('Test', email));

let admin: Awaited<ReturnType<typeof pair>>;
let org: Awaited<ReturnType<typeof pair>>;
let serversOrg: Awaited<ReturnType<typeof pair>>;

const invite = (extra: Partial<PublicInvite>): PublicInvite => ({
	tenant_name: 'Acme',
	tenant_type: 'organization',
	role: 'org_member',
	email: 'new@acme.test',
	inviter_name: 'Owner',
	expires_at: '',
	org_id: ORG,
	...extra
});
const certified = async (key: string) => [
	{
		certified_by: ADMIN,
		master_public_key: admin.pub,
		certification: b64(
			await certifyKey(admin.priv, {
				owner: ADMIN,
				purpose: CERT_PURPOSE.orgKey,
				ref: ORG,
				publicKeyArmor: key
			})
		)
	}
];

beforeAll(async () => {
	[admin, org, serversOrg] = await Promise.all([
		pair(ADMIN),
		pair('org@acme.test'),
		pair('org@acme.test')
	]);
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => void store.set(k, v)
	});
});
beforeEach(() => store.clear());

describe('the organization key of an invite', () => {
	// With the fingerprint that the link of the admin portal carries for this key.
	const check = async (inv: PublicInvite) => {
		const { fingerprintOf } = await import('@faral/keys/certify');
		return checkInviteOrgKey(
			inv,
			inv.org_public_key ? await fingerprintOf(inv.org_public_key) : null
		);
	};

	it('needs no check when the invite names none (personal tenant, or the first owner)', async () => {
		expect(await check(invite({}))).toEqual([]);
	});

	it('is refused while nobody has certified it: no Master key is encrypted to it', async () => {
		await expect(check(invite({ org_public_key: org.pub }))).rejects.toBeInstanceOf(KeyTrustError);
		await expect(
			check(invite({ org_public_key: org.pub, org_key_certifications: [] }))
		).rejects.toThrow(/organization.s key, so it was not used/);
	});

	it('names the administrators who vouch for it', async () => {
		expect(
			await check(
				invite({ org_public_key: org.pub, org_key_certifications: await certified(org.pub) })
			)
		).toEqual([ADMIN]);
	});

	it('is refused when the certifications are about another key', async () => {
		await expect(
			check(
				invite({ org_public_key: serversOrg.pub, org_key_certifications: await certified(org.pub) })
			)
		).rejects.toBeInstanceOf(KeyTrustError);
	});

	// An organization key is post-quantum and nothing else, whoever vouches for it.
	it('is refused when it is a key of an older kind', async () => {
		const old = await openpgp.generateKey({
			type: 'ecc',
			curve: 'curve25519Legacy',
			userIDs: [{ email: 'org@acme.test' }],
			format: 'armored'
		});
		expect(await isFaralOnlyKey(old.publicKey)).toBe(false);
		await expect(check(invite({ org_public_key: old.publicKey }))).rejects.toMatchObject({
			detail: expect.stringContaining('of a kind that Faral does not accept')
		});
	});

	it('is refused when it comes without the certification this browser saw before', async () => {
		await check(
			invite({ org_public_key: org.pub, org_key_certifications: await certified(org.pub) })
		);
		await expect(check(invite({ org_public_key: serversOrg.pub }))).rejects.toMatchObject({
			detail: expect.stringContaining('certification is missing')
		});
	});
});

// A new member has never seen the organization. The fingerprint in the invitation link is
// the one thing the server did not choose.
describe('the organization key that the invitation link names', () => {
	const certifiedInvite = async () =>
		invite({ org_public_key: org.pub, org_key_certifications: await certified(org.pub) });

	it('reads the fingerprint after the #, and nothing that is not one', () => {
		const print = 'AB'.repeat(32);
		expect(inviteLinkFingerprint(`#org=${print}`)).toBe(print.toLowerCase());
		expect(inviteLinkFingerprint(`#x=1&org=${print}`)).toBe(print.toLowerCase());
		expect(inviteLinkFingerprint('')).toBeNull();
		expect(inviteLinkFingerprint('#org=not-a-fingerprint')).toBeNull();
		expect(inviteLinkFingerprint('#org=')).toBeNull();
	});

	it('accepts the key that the link names', async () => {
		const { fingerprintOf } = await import('@faral/keys/certify');
		expect(await checkInviteOrgKey(await certifiedInvite(), await fingerprintOf(org.pub))).toEqual([
			ADMIN
		]);
	});

	// The server makes an organization key and an administrator to vouch for it. Without the
	// link that passes for a browser that never saw the organization.
	it('refuses a key of the server, also when its certifications are in order', async () => {
		const { fingerprintOf } = await import('@faral/keys/certify');
		const fromLink = await fingerprintOf(org.pub);
		const forged = invite({
			org_public_key: serversOrg.pub,
			org_key_certifications: await certified(serversOrg.pub)
		});
		await expect(checkInviteOrgKey(forged, fromLink)).rejects.toBeInstanceOf(
			InviteKeyMismatchError
		);
		// And an answer with no organization key at all, for a link that names one.
		await expect(checkInviteOrgKey(invite({}), fromLink)).rejects.toBeInstanceOf(
			InviteKeyMismatchError
		);
	});

	// The fingerprint is required: a link without it would leave the choice of the key to
	// the server again.
	it('makes no account from a link with no fingerprint, when the invite has a key', async () => {
		await expect(checkInviteOrgKey(await certifiedInvite())).rejects.toBeInstanceOf(
			InviteLinkIncompleteError
		);
		await expect(checkInviteOrgKey(await certifiedInvite(), null)).rejects.toBeInstanceOf(
			InviteLinkIncompleteError
		);
		// The first owner of an organization that has no key yet: there is no key to name.
		expect(await checkInviteOrgKey(invite({}))).toEqual([]);
	});

	it('still needs the certification when the link names the key', async () => {
		const { fingerprintOf } = await import('@faral/keys/certify');
		await expect(
			checkInviteOrgKey(invite({ org_public_key: org.pub }), await fingerprintOf(org.pub))
		).rejects.toBeInstanceOf(KeyTrustError);
	});
});

describe('the statements of a new account', () => {
	it('cover its Mail and Content keys, and the organization key only when it made one', async () => {
		const master = await pair('master+new@acme.test');
		const mail = await mailPair('new@acme.test');
		const content = await pair('content+new@acme.test');
		const base = {
			email: 'New@Acme.Test',
			master: { privateKeyArmor: master.privArmor, publicKeyArmor: master.pub },
			mailPublicKeyArmor: mail.pub,
			contentPublicKeyArmor: content.pub
		};

		const member = await newAccountCertifications(base);
		expect(member.master_public_key).toBe(master.pub);
		expect(member.key_certifications.map((c) => [c.purpose, c.ref])).toEqual([
			['mail-key', 'new@acme.test'],
			['content-key', '']
		]);

		const owner = await newAccountCertifications({
			...base,
			newOrgKey: { orgId: ORG, publicKeyArmor: org.pub }
		});
		expect(owner.key_certifications.map((c) => c.purpose)).toEqual([
			'mail-key',
			'content-key',
			'org-key'
		]);
		const masterPublic = await openpgp.readKey({ armoredKey: master.pub });
		await verifyCertification(bytes(owner.key_certifications[2].certification), masterPublic, {
			owner: 'new@acme.test',
			purpose: CERT_PURPOSE.orgKey,
			ref: ORG,
			publicKeyArmor: org.pub
		});
	});
});

// The admin portal uses only a signed copy of the organization key.
describe("the first owner's copy of the organization key", () => {
	it("is signed by the owner, names the organization, and opens with the owner's Content key", async () => {
		const content = await pair(`content+${ADMIN}`);
		const copy = await firstOwnerOrgCopy({
			orgId: ORG,
			orgPrivateKeyArmor: org.privArmor,
			email: ADMIN,
			master: { privateKeyArmor: admin.privArmor, publicKeyArmor: admin.pub },
			contentPublicKeyArmor: content.pub
		});
		const open = (decryptionKey: openpgp.PrivateKey) =>
			openOrgAdminKey({
				blob: bytes(copy),
				decryptionKey,
				orgId: ORG,
				me: ADMIN,
				ownMasterPublicKey: admin.priv.toPublic(),
				makerIdentity: async () => null
			});
		expect(await open(content.priv)).toEqual({ privateKeyArmor: org.privArmor, maker: ADMIN });
		// The Master key signs the copy; it does not open it.
		await expect(open(admin.priv)).rejects.toThrow();
	});

	it('is not made for an invite that names no organization', async () => {
		await expect(
			firstOwnerOrgCopy({
				orgId: undefined,
				orgPrivateKeyArmor: org.privArmor,
				email: ADMIN,
				master: { privateKeyArmor: admin.privArmor, publicKeyArmor: admin.pub },
				contentPublicKeyArmor: admin.pub
			})
		).rejects.toThrow('This invitation is incomplete');
	});
});

describe('registrationErrorKey', () => {
	it('names the sentence for a mailbox that could not be prepared', async () => {
		const { registrationErrorKey } = await import('./join-keys.js');
		expect(registrationErrorKey(new Error('mail service is not ready'))).toBe(
			'join.mailServiceNotReady'
		);
	});

	it('names nothing for another failure', async () => {
		const { registrationErrorKey } = await import('./join-keys.js');
		expect(registrationErrorKey(new Error('user already exists'))).toBeNull();
		expect(registrationErrorKey('mail service is not ready')).toBeNull();
	});
});

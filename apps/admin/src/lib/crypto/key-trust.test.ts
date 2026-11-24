import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';
import { CERT_PURPOSE, certifyKey } from '@faral/keys/certify';
import { generateMailKeyPair, generatePostQuantumKeyPair } from '@faral/keys/post-quantum';

// The admin portal's instance of key trust, and the three places that use it: creating or
// rotating a shared resource key, adding a member, and rotating the organization key. Real
// keys and real certifications; the server is a stand-in that can serve a key of its own.

const h = vi.hoisted(() => ({
	published: new Map<string, unknown>(),
	orgCerts: [] as unknown[],
	fail: 0,
	pins: new Map<string, string>(),
	loadOrgPrivateKey: vi.fn(),
	vault: { privateKey: null as openpgp.PrivateKey | null }
}));

// The trust store has its own tests; here pins and marks live in the stubbed localStorage.
vi.mock('./trust-store.js', () => ({
	trustStoreReady: async () => {},
	trustStorage: () => (globalThis as any).localStorage
}));
vi.mock('$lib/api.js', () => ({
	api: {
		async get(path: string) {
			if (h.fail) throw Object.assign(new Error('failed'), { status: h.fail });
			if (path.includes('/kms/keys/org/')) return { certifications: h.orgCerts };
			const set = h.published.get(decodeURIComponent(path.split('/').pop()!));
			if (!set) throw Object.assign(new Error('no certifications published'), { status: 404 });
			return set;
		}
	}
}));
vi.mock('./vault.svelte.js', () => ({
	vault: h.vault,
	kmsPaths: { orgAdminKey: (id: string) => id }
}));

import {
	checkOrgKey,
	checkPeerWrappingKey,
	checkResourceKey,
	checkWrappingTargets,
	identityOf,
	KeyTrustError,
	markSafetyCodeChecked,
	pinnedIdentity,
	safetyCodeFor
} from './key-trust.js';
import { createResourceKeyMaterial, wrapForMember } from './resource-crypto.js';
import { createPersonalMailboxKeyMaterial } from './personal-mailbox-crypto.js';

const ANNA = 'anna@acme.test';
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');

type Pair = { priv: openpgp.PrivateKey; privArmor: string; pub: string };

async function parsed(made: { privateKeyArmor: string; publicKeyArmor: string }): Promise<Pair> {
	return {
		priv: await openpgp.readPrivateKey({ armoredKey: made.privateKeyArmor }),
		privArmor: made.privateKeyArmor,
		pub: made.publicKeyArmor
	};
}
/** A key of the kind a Master, Content or organization key is. */
const pair = async (email: string) => parsed(await generatePostQuantumKeyPair('Test', email));
/** A key of the kind a Mail key or a mailbox key is. */
const mailPair = async (email: string) => parsed(await generateMailKeyPair('Test', email));

let master: Pair;
let content: Pair;
let mail: Pair;
let servers: Pair; // a Content key the server made, claiming to be Anna's
let serversMail: Pair; // and a Mail key
let org: Pair;

async function publish() {
	h.published.set(ANNA, {
		user_id: ANNA,
		master_public_key: master.pub,
		certifications: [
			{
				purpose: 'content-key',
				ref: '',
				certification: b64(
					await certifyKey(master.priv, {
						owner: ANNA,
						purpose: CERT_PURPOSE.contentKey,
						ref: '',
						publicKeyArmor: content.pub
					})
				)
			},
			{
				purpose: 'mail-key',
				ref: ANNA,
				certification: b64(
					await certifyKey(master.priv, {
						owner: ANNA,
						purpose: CERT_PURPOSE.mailKey,
						ref: ANNA,
						publicKeyArmor: mail.pub
					})
				)
			}
		]
	});
}

beforeAll(async () => {
	[master, content, mail, servers, serversMail, org] = await Promise.all([
		pair(`master+${ANNA}`),
		pair(`content+${ANNA}`),
		mailPair(ANNA),
		pair(`content+${ANNA}`),
		mailPair(ANNA),
		pair('org@acme.test')
	]);
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => h.pins.get(k) ?? null,
		setItem: (k: string, v: string) => void h.pins.set(k, v)
	});
});

beforeEach(() => {
	h.published.clear();
	h.pins.clear();
	h.fail = 0;
	h.orgCerts = [];
});

describe('the admin portal checks a member key before wrapping to it', () => {
	it('accepts a certified key and pins the member', async () => {
		await publish();
		await checkPeerWrappingKey(ANNA, content.pub);
		await checkPeerWrappingKey(ANNA, mail.pub);
		expect(pinnedIdentity(ANNA)).toBe(master.priv.getFingerprint().toLowerCase());
	});

	// To verify something another administrator signed, such as their copy of the
	// organization key for this administrator.
	it('gives another administrator identity, or null when they published none', async () => {
		expect(await identityOf(ANNA)).toBeNull();
		await publish();
		expect((await identityOf(ANNA))!.getFingerprint()).toBe(master.priv.getFingerprint());
		expect(pinnedIdentity(ANNA)).toBe(master.priv.getFingerprint().toLowerCase());
	});

	// Every account publishes its identity when it is made. A key with nothing published
	// behind it is one that only the server vouches for.
	it('refuses a member who has published nothing', async () => {
		await expect(
			checkWrappingTargets([{ email: ANNA, wrapping_public_key: content.pub }])
		).rejects.toBeInstanceOf(KeyTrustError);
		await expect(checkPeerWrappingKey(ANNA, mail.pub)).rejects.toMatchObject({
			detail: expect.stringContaining('has not certified this key')
		});
		expect(pinnedIdentity(ANNA)).toBeNull();
	});

	it('tells a failed read from nothing published', async () => {
		h.fail = 500;
		await expect(checkPeerWrappingKey(ANNA, content.pub)).rejects.toThrow('failed');
	});

	it('does not create a resource key when one member key was substituted', async () => {
		await publish();
		const members = [{ user_id: 'u1', email: ANNA, wrapping_public_key: servers.pub }];
		await expect(createResourceKeyMaterial('Support', org.pub, members)).rejects.toBeInstanceOf(
			KeyTrustError
		);

		const good = await createResourceKeyMaterial('Support', org.pub, [
			{ user_id: 'u1', email: ANNA, wrapping_public_key: content.pub }
		]);
		expect(good.members).toHaveLength(1);
	});

	it('does not wrap an existing resource key for a member whose key was substituted', async () => {
		await publish();
		const resource = await mailPair('info@acme.test');
		await expect(
			wrapForMember(resource.privArmor, { email: ANNA, wrapping_public_key: serversMail.pub })
		).rejects.toMatchObject({ detail: expect.stringContaining('not the one they certified') });
		await expect(
			wrapForMember(resource.privArmor, { email: ANNA, wrapping_public_key: mail.pub })
		).resolves.toBeTruthy();
	});

	it('does not create a personal mailbox for an owner whose Mail key was substituted', async () => {
		await publish();
		const base = {
			ownerUserId: 'u1',
			ownerEmail: ANNA,
			name: 'Private',
			address: 'anna.private@acme.test'
		};
		await expect(
			createPersonalMailboxKeyMaterial({ ...base, ownerMailPublicKey: serversMail.pub })
		).rejects.toBeInstanceOf(KeyTrustError);
		await expect(
			createPersonalMailboxKeyMaterial({ ...base, ownerMailPublicKey: mail.pub })
		).resolves.toBeTruthy();
	});
});

// An administrator hands keys to members, so they can compare a safety code with a member
// too, and the portal remembers that they did.
describe('the safety code between an administrator and a member', () => {
	it('is the code the member sees, and remembers a comparison', async () => {
		const { safetyCode } = await import('@faral/keys/safety-code');
		await publish();
		h.vault.privateKey = org.priv; // any key stands in for the administrator's identity
		const fingerprint = master.priv.getFingerprint().toLowerCase();
		const code = await safetyCode(org.priv.getFingerprint(), fingerprint);

		expect(await safetyCodeFor(ANNA)).toEqual({ status: 'new', code, fingerprint, checked: false });
		expect(pinnedIdentity(ANNA)).toBeNull();

		await markSafetyCodeChecked(ANNA, fingerprint);
		expect(await safetyCodeFor(ANNA)).toEqual({
			status: 'known',
			code,
			fingerprint,
			checked: true
		});
		expect(pinnedIdentity(ANNA)).toBe(fingerprint);
	});

	it("has nothing to show while the administrator's keys are locked", async () => {
		await publish();
		h.vault.privateKey = null;
		expect(await safetyCodeFor(ANNA)).toEqual({ status: 'none' });
	});
});

describe('the admin portal checks the organization key before escrowing a resource key to it', () => {
	const ORG = '7b0e8c2e-0c3a-4a52-9a11-2f3b6a1d9c10';
	const certified = async (key: string) => [
		{
			certified_by: ANNA,
			master_public_key: master.pub,
			certification: b64(
				await certifyKey(master.priv, {
					owner: ANNA,
					purpose: CERT_PURPOSE.orgKey,
					ref: ORG,
					publicKeyArmor: key
				})
			)
		}
	];

	it('refuses a key nobody has certified, and accepts one an administrator certified', async () => {
		await expect(checkOrgKey(ORG, org.pub)).rejects.toBeInstanceOf(KeyTrustError);
		// Nothing is escrowed to such a key either.
		await expect(
			createResourceKeyMaterial('Support', org.pub, [], {}, undefined, ORG)
		).rejects.toBeInstanceOf(KeyTrustError);
		h.orgCerts = await certified(org.pub);
		await expect(checkOrgKey(ORG, org.pub)).resolves.toBeUndefined();
	});

	it('creates no resource key when the organization key was substituted', async () => {
		h.orgCerts = await certified(org.pub);
		await expect(
			createResourceKeyMaterial('Support', servers.pub, [], {}, undefined, ORG)
		).rejects.toBeInstanceOf(KeyTrustError);
		const good = await createResourceKeyMaterial('Support', org.pub, [], {}, undefined, ORG);
		expect(good.org_encrypted_private_key).toBeTruthy();
	});

	it('does not use the key when the certifications cannot be read', async () => {
		h.fail = 500;
		await expect(
			createResourceKeyMaterial('Support', org.pub, [], {}, undefined, ORG)
		).rejects.toThrow('failed');
	});
	// The copy of a resource key that is escrowed to the organization key: anyone can make
	// one, so the key is checked against the organization's statement before it is handed on.
	it('accepts an escrowed key the organization signed for, and refuses any other', async () => {
		h.orgCerts = await certified(org.pub);
		const box = await mailPair('team@acme.test');
		const cal = await pair('resource@faral.local');
		const statement = async (purpose: string, ref: string, key: string) =>
			b64(
				await certifyKey(org.priv, {
					owner: ORG,
					purpose: purpose as never,
					ref,
					publicKeyArmor: key
				})
			);
		const about = { org_id: ORG, org_public_key: org.pub };

		const boxStatement = await statement(CERT_PURPOSE.resourceKey, 'team@acme.test', box.pub);
		await expect(
			checkResourceKey({ kind: 'mailbox', address: 'team@acme.test' }, box.pub, {
				...about,
				certification: boxStatement
			})
		).resolves.toBeUndefined();
		const calStatement = await statement(CERT_PURPOSE.calendarKey, 'cal-1', cal.pub);
		await expect(
			checkResourceKey({ kind: 'calendar', resourceId: 'cal-1' }, cal.pub, {
				...about,
				certification: calStatement
			})
		).resolves.toBeUndefined();

		// A key the server made, served with the real statement, and a key with no statement.
		await expect(
			checkResourceKey({ kind: 'mailbox', address: 'team@acme.test' }, serversMail.pub, {
				...about,
				certification: boxStatement
			})
		).rejects.toBeInstanceOf(KeyTrustError);
		await expect(
			checkResourceKey({ kind: 'calendar', resourceId: 'cal-1' }, cal.pub, about)
		).rejects.toBeInstanceOf(KeyTrustError);
		// A statement about another calendar does not cover this one.
		await expect(
			checkResourceKey({ kind: 'calendar', resourceId: 'cal-2' }, cal.pub, {
				...about,
				certification: calStatement
			})
		).rejects.toBeInstanceOf(KeyTrustError);
	});
});

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';
import { CERT_PURPOSE, certifyKey } from '@faral/keys/certify';
import { testAccount, testMailKey, type TestKey } from '$lib/testing/account.js';

// Checking a peer's key against the identity they published. Real keys and real
// certifications; the server (KMS) is a stand-in the test controls, because the point is what
// the client does when the server lies.

const h = vi.hoisted(() => {
	class APIError extends Error {
		constructor(
			public status: number,
			message: string
		) {
			super(message);
		}
	}
	return {
		APIError,
		published: new Map<string, unknown>(),
		served: new Map<string, string>(),
		failPublished: false,
		vault: { privateKey: null as unknown },
		orgCerts: [] as unknown[],
		store: new Map<string, string>(),
		history: null as unknown,
		historyAsked: [] as string[]
	};
});

vi.mock('$lib/api/client.js', () => ({
	APIError: h.APIError,
	api: {
		async get(path: string) {
			if (path.startsWith('/keys/mailbox-history')) {
				h.historyAsked.push(path);
				if (!h.history) throw new h.APIError(404, 'not a mailbox');
				return h.history;
			}
			const email = decodeURIComponent(path.split('/').pop()!);
			const armor = h.served.get(email);
			if (!armor) throw new h.APIError(404, 'content wrapping key not found');
			return { public_key_armor: armor };
		}
	}
}));
// The trust store has its own tests (trust-store.test.ts); here pins live in a plain map.
vi.mock('./trust-store.js', () => ({
	trustStoreReady: async () => {},
	trustStorage: () => (globalThis as any).localStorage
}));
vi.mock('$lib/vault/vault.svelte.js', () => ({ vault: h.vault }));
vi.mock('./client.js', () => ({
	async fetchPublishedKeys(email: string) {
		if (h.failPublished) throw new h.APIError(500, 'failed');
		return h.published.get(email) ?? null;
	},
	async fetchOrgKeyCertifications() {
		if (h.failPublished) throw new h.APIError(500, 'failed');
		return h.orgCerts;
	}
}));

import {
	checkOrgKey,
	checkPeerKey,
	KeyTrustError,
	markSafetyCodeChecked,
	peerContentKey,
	pinnedIdentity,
	previousSenderKeys,
	safetyCodeFor
} from './key-trust.js';

const BOB = 'bob@example.test';
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');

interface Person {
	master: TestKey;
	content: TestKey;
	mail: TestKey;
}
let bob: Person;
let server: Person; // keys the server made, claiming to be Bob's
let oldKind: { pubArmor: string }; // a key of the kind Content keys were before

// The Master and Content keys are of the post-quantum kind; the Mail key has both subkeys.
async function person(email: string): Promise<Person> {
	const account = await testAccount(email);
	return {
		master: account.master,
		content: account.content,
		mail: await testMailKey('Test', email)
	};
}

async function publishedBy(p: Person, owner = BOB) {
	return {
		user_id: owner,
		master_public_key: p.master.pubArmor,
		certifications: [
			{
				purpose: 'content-key',
				ref: '',
				certification: b64(
					await certifyKey(p.master.priv, {
						owner,
						purpose: CERT_PURPOSE.contentKey,
						ref: '',
						publicKeyArmor: p.content.pubArmor
					})
				)
			},
			{
				purpose: 'mail-key',
				ref: owner,
				certification: b64(
					await certifyKey(p.master.priv, {
						owner,
						purpose: CERT_PURPOSE.mailKey,
						ref: owner,
						publicKeyArmor: p.mail.pubArmor
					})
				)
			}
		]
	};
}

beforeAll(async () => {
	bob = await person(BOB);
	server = await person(BOB);
	const old = await openpgp.generateKey({
		type: 'ecc',
		curve: 'curve25519Legacy',
		userIDs: [{ email: BOB }],
		format: 'armored'
	});
	oldKind = { pubArmor: old.publicKey };
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => h.store.get(k) ?? null,
		setItem: (k: string, v: string) => void h.store.set(k, v),
		removeItem: (k: string) => void h.store.delete(k)
	});
});

beforeEach(() => {
	h.published.clear();
	h.served.clear();
	h.store.clear();
	h.failPublished = false;
	h.history = null;
	h.historyAsked = [];
});

describe('checking a peer key', () => {
	// Every account publishes its identity when it is made. A key with nothing published
	// behind it is one that only the server vouches for.
	it('refuses a peer who has published nothing', async () => {
		await expect(
			checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content.pubArmor)
		).rejects.toMatchObject({ detail: expect.stringContaining('has not certified this key') });
		await expect(
			checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, bob.mail.pubArmor)
		).rejects.toBeInstanceOf(KeyTrustError);
		expect(pinnedIdentity(BOB)).toBeNull();
	});

	// A Content key is post-quantum and nothing else, whatever statement comes with it.
	it('refuses a Content key of an older kind, even when the peer certified it', async () => {
		const set = await publishedBy(bob);
		set.certifications[0].certification = b64(
			await certifyKey(bob.master.priv, {
				owner: BOB,
				purpose: CERT_PURPOSE.contentKey,
				ref: '',
				publicKeyArmor: oldKind.pubArmor
			})
		);
		h.published.set(BOB, set);
		await expect(
			checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', oldKind.pubArmor)
		).rejects.toMatchObject({
			detail: expect.stringContaining('of a kind that Faral does not accept')
		});
		expect(pinnedIdentity(BOB)).toBeNull();
	});

	it('accepts a certified key and pins the identity on first use', async () => {
		h.published.set(BOB, await publishedBy(bob));
		await checkPeerKey(' Bob@Example.Test ', CERT_PURPOSE.contentKey, '', bob.content.pubArmor);
		expect(pinnedIdentity(BOB)).toBe(bob.master.priv.getFingerprint().toLowerCase());

		// And again, now against the pin; the Mail key too.
		await checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content.pubArmor);
		await checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, bob.mail.pubArmor);
	});

	// The server swaps the key it serves but cannot make Bob's certification for it.
	it('refuses a served key the peer did not certify', async () => {
		h.published.set(BOB, await publishedBy(bob));
		await expect(
			checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', server.content.pubArmor)
		).rejects.toMatchObject({ detail: expect.stringContaining('not the one they certified') });
		expect(pinnedIdentity(BOB)).toBeNull();
	});

	// The server swaps everything: identity, certifications and key. Consistent, but not Bob.
	it('refuses a changed identity once the real one is pinned', async () => {
		h.published.set(BOB, await publishedBy(bob));
		await checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content.pubArmor);

		h.published.set(BOB, await publishedBy(server));
		const err = await checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', server.content.pubArmor).catch(
			(e) => e
		);
		expect(err).toBeInstanceOf(KeyTrustError);
		expect((err as KeyTrustError).email).toBe(BOB);
		expect((err as KeyTrustError).detail).toMatch(/has changed/);
		expect(pinnedIdentity(BOB)).toBe(bob.master.priv.getFingerprint().toLowerCase());
	});

	// The server stops serving the statements, hoping the client falls back to "not published".
	it('refuses when the certifications of a pinned peer disappear', async () => {
		h.published.set(BOB, await publishedBy(bob));
		await checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content.pubArmor);

		h.published.clear();
		await expect(
			checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', server.content.pubArmor)
		).rejects.toMatchObject({ detail: expect.stringContaining('certification is missing') });
	});

	it('refuses a key of a kind or for an address the peer certified nothing for', async () => {
		const set = await publishedBy(bob);
		set.certifications = set.certifications.filter((c) => c.purpose === 'content-key');
		h.published.set(BOB, set);
		await expect(
			checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, bob.mail.pubArmor)
		).rejects.toMatchObject({ detail: expect.stringContaining('has not certified this key') });

		h.published.set(BOB, await publishedBy(bob));
		await expect(
			checkPeerKey(BOB, CERT_PURPOSE.mailKey, 'alias@example.test', bob.mail.pubArmor)
		).rejects.toMatchObject({ detail: expect.stringContaining('has not certified this key') });
	});

	// A certified Content key must not pass as a Mail key, even with the statement relabelled.
	it('refuses a certification moved to another purpose', async () => {
		const set = await publishedBy(bob);
		set.certifications.push({
			purpose: 'mail-key',
			ref: 'alias@example.test',
			certification: set.certifications[0].certification
		});
		h.published.set(BOB, set);
		await expect(
			checkPeerKey(BOB, CERT_PURPOSE.mailKey, 'alias@example.test', bob.content.pubArmor)
		).rejects.toMatchObject({ detail: expect.stringContaining('not the one they certified') });
	});

	// A Mail key is asked for by address. For an alias, the account behind it is another address.
	it('accepts an alias whose statement names the account behind it, and pins the alias', async () => {
		const alias = 'sales@example.test';
		const set = await publishedBy(bob);
		set.certifications.push({
			purpose: 'mail-key',
			ref: alias,
			certification: b64(
				await certifyKey(bob.master.priv, {
					owner: BOB,
					purpose: CERT_PURPOSE.mailKey,
					ref: alias,
					publicKeyArmor: bob.mail.pubArmor
				})
			)
		});
		h.published.set(alias, set); // KMS resolves the alias to Bob's account
		await checkPeerKey(alias, CERT_PURPOSE.mailKey, alias, bob.mail.pubArmor);
		expect(pinnedIdentity(alias)).toBe(bob.master.priv.getFingerprint().toLowerCase());

		// The account behind the alias cannot be swapped for another one later.
		const theirs = await publishedBy(server, 'eve@example.test');
		theirs.certifications.push({
			purpose: 'mail-key',
			ref: alias,
			certification: b64(
				await certifyKey(server.master.priv, {
					owner: 'eve@example.test',
					purpose: CERT_PURPOSE.mailKey,
					ref: alias,
					publicKeyArmor: server.mail.pubArmor
				})
			)
		});
		h.published.set(alias, theirs);
		await expect(
			checkPeerKey(alias, CERT_PURPOSE.mailKey, alias, server.mail.pubArmor)
		).rejects.toMatchObject({ detail: expect.stringContaining('has changed') });
	});

	// A Content key is asked for by account. A set that names another account is not theirs.
	it('refuses a Content key when the served identity belongs to another account', async () => {
		h.published.set(BOB, await publishedBy(server, 'eve@example.test'));
		await expect(
			checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', server.content.pubArmor)
		).rejects.toMatchObject({ detail: expect.stringContaining('another account') });
	});

	it('refuses when the published identity cannot be read', async () => {
		h.published.set(BOB, { user_id: BOB, master_public_key: 'garbage', certifications: [] });
		await expect(
			checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content.pubArmor)
		).rejects.toMatchObject({ detail: expect.stringContaining('cannot be read') });
	});

	// A key that cannot be checked is not used: a failed read is not "nothing published".
	it('fails when the published statements cannot be read', async () => {
		h.failPublished = true;
		await expect(
			checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content.pubArmor)
		).rejects.toThrow('failed');
	});

	it('treats a damaged pin as no pin, and works without storage', async () => {
		h.store.set('faral:key-pin:' + BOB, 'not json');
		expect(pinnedIdentity(BOB)).toBeNull();
		h.store.set('faral:key-pin:' + BOB, JSON.stringify({ fingerprint: 5 }));
		expect(pinnedIdentity(BOB)).toBeNull();

		h.published.set(BOB, await publishedBy(bob));
		const real = globalThis.localStorage;
		vi.stubGlobal('localStorage', {
			getItem: () => {
				throw new Error('blocked');
			},
			setItem: () => {
				throw new Error('blocked');
			}
		});
		try {
			await expect(
				checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content.pubArmor)
			).resolves.toBeUndefined();
			await expect(
				checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', server.content.pubArmor)
			).rejects.toBeInstanceOf(KeyTrustError);
		} finally {
			vi.stubGlobal('localStorage', real);
		}
	});
});

describe('a peer Content key', () => {
	it('returns the served key when it is certified', async () => {
		h.published.set(BOB, await publishedBy(bob));
		h.served.set(BOB, bob.content.pubArmor);
		const key = await peerContentKey(BOB);
		expect(key.getFingerprint()).toBe(bob.content.priv.getFingerprint());
	});

	it('does not return a substituted key', async () => {
		h.published.set(BOB, await publishedBy(bob));
		h.served.set(BOB, server.content.pubArmor);
		await expect(peerContentKey(BOB)).rejects.toBeInstanceOf(KeyTrustError);
	});

	it('passes on that the peer has no key', async () => {
		await expect(peerContentKey(BOB)).rejects.toThrow(/not found/);
	});
});

describe('an organization key in the mail app', () => {
	const ORG = '7b0e8c2e-0c3a-4a52-9a11-2f3b6a1d9c10';

	it('is checked against the certifications KMS serves for it', async () => {
		h.orgCerts = [];
		// Nobody certified it: refused, never used as served.
		await expect(checkOrgKey(ORG, bob.content.pubArmor)).rejects.toThrow(
			/organization.s key, so it was not used/
		);

		h.orgCerts = [
			{
				certified_by: BOB,
				master_public_key: bob.master.pubArmor,
				certification: b64(
					await certifyKey(bob.master.priv, {
						owner: BOB,
						purpose: CERT_PURPOSE.orgKey,
						ref: ORG,
						publicKeyArmor: bob.content.pubArmor
					})
				)
			}
		];
		expect(await checkOrgKey(ORG, bob.content.pubArmor)).toEqual({
			status: 'certified',
			by: [BOB]
		});
		await expect(checkOrgKey(ORG, server.content.pubArmor)).rejects.toBeInstanceOf(KeyTrustError);
	});

	// An organization key is post-quantum and nothing else, whoever vouches for it.
	it('is refused when it is a key of an older kind', async () => {
		h.orgCerts = [];
		await expect(checkOrgKey(ORG, oldKind.pubArmor)).rejects.toMatchObject({
			detail: expect.stringContaining('of a kind that Faral does not accept')
		});
	});

	it('is not used when the certifications cannot be read', async () => {
		h.failPublished = true;
		await expect(checkOrgKey(ORG, bob.content.pubArmor)).rejects.toThrow('failed');
	});
});

// The safety code: a number two people compare outside Faral. Looking at it must not change
// what the app trusts.
describe('the safety code for a person', () => {
	it('is the same on both sides, and says whether the app already knows the person', async () => {
		const { safetyCode } = await import('@faral/keys/safety-code');
		const me = bob.mail.priv; // any key stands in for this account's identity
		h.vault.privateKey = me;
		h.published.set(BOB, await publishedBy(bob));
		const expected = await safetyCode(me.getFingerprint(), bob.master.priv.getFingerprint());

		const fingerprint = bob.master.priv.getFingerprint().toLowerCase();
		expect(await safetyCodeFor(BOB)).toEqual({
			status: 'new',
			code: expected,
			fingerprint,
			checked: false
		});
		expect(pinnedIdentity(BOB)).toBeNull();

		await checkPeerKey(BOB, CERT_PURPOSE.contentKey, '', bob.content.pubArmor);
		expect(await safetyCodeFor(BOB)).toEqual({
			status: 'known',
			code: expected,
			fingerprint,
			checked: false
		});

		// The two compared the code: that is remembered, for this identity.
		await markSafetyCodeChecked(BOB, fingerprint);
		expect(await safetyCodeFor(BOB)).toEqual({
			status: 'known',
			code: expected,
			fingerprint,
			checked: true
		});

		// The server now presents another identity: the code differs, and the screen can say so.
		h.published.set(BOB, await publishedBy(server));
		const changed = await safetyCodeFor(BOB);
		expect(changed.status).toBe('changed');
		expect(changed).toMatchObject({ checked: false });
		expect((changed as { code: string }).code).not.toBe(expected);
		h.store.delete('faral:trust-notice');
	});

	it('has nothing to show for someone without a published identity, or while locked', async () => {
		h.vault.privateKey = bob.mail.priv;
		expect(await safetyCodeFor('outsider@example.org')).toEqual({ status: 'none' });
		h.vault.privateKey = null;
		h.published.set(BOB, await publishedBy(bob));
		expect(await safetyCodeFor(BOB)).toEqual({ status: 'none' });
	});
});

// Mail sent as a mailbox is signed with the key the mailbox had then. A mailbox is not a
// person: it has no identity that vouches for replaced keys, its organization does.
describe('the keys a sender had before', () => {
	const ORG = '7b0e8c2e-0c3a-4a52-9a11-2f3b6a1d9c10';
	const MAILBOX = 'support@example.test';

	async function history(key: string) {
		const about = (purpose: string, ref: string, publicKeyArmor: string) => ({
			owner: purpose === CERT_PURPOSE.orgKey ? BOB : ORG,
			purpose: purpose as never,
			ref,
			publicKeyArmor
		});
		return {
			org_id: ORG,
			org_public_key: bob.content.pubArmor,
			org_key_certifications: [
				{
					certified_by: BOB,
					master_public_key: bob.master.pubArmor,
					certification: b64(
						await certifyKey(bob.master.priv, about(CERT_PURPOSE.orgKey, ORG, bob.content.pubArmor))
					)
				}
			],
			previous_keys: [
				{
					public_key: key,
					certification: b64(
						await certifyKey(bob.content.priv, about(CERT_PURPOSE.resourceKey, MAILBOX, key))
					)
				}
			]
		};
	}

	// The check of the mailbox's current key left this mark, with the organization.
	const known = () => h.store.set(`faral:mailbox-key-certified:${MAILBOX}`, ORG);

	it('are, for a mailbox, the replaced keys that its organization vouches for', async () => {
		known();
		h.history = await history(server.mail.pubArmor);
		const keys = await previousSenderKeys(' Support@Example.Test ');
		expect(keys.map((k) => k.getFingerprint())).toEqual([server.mail.pub.getFingerprint()]);
		expect(h.historyAsked).toEqual([`/keys/mailbox-history?email=${encodeURIComponent(MAILBOX)}`]);
	});

	it('are none for a mailbox key that the organization did not sign for', async () => {
		known();
		const made = await history(server.mail.pubArmor);
		made.previous_keys[0].public_key = bob.mail.pubArmor;
		h.history = made;
		expect(await previousSenderKeys(MAILBOX)).toEqual([]);
	});

	// The server answers the history of any address. For a person, or an address the browser
	// never saw as a mailbox, it could make the organization, the administrator and the key.
	// The app does not ask, so a forged mail from a known person cannot be confirmed this way.
	it('are not asked for when the address is a person this browser knows', async () => {
		h.published.set(BOB, await publishedBy(bob));
		await checkPeerKey(BOB, CERT_PURPOSE.mailKey, BOB, bob.mail.pubArmor);
		expect(pinnedIdentity(BOB)).not.toBeNull();
		// Even with the mark of a mailbox on the same address.
		h.store.set(`faral:mailbox-key-certified:${BOB}`, ORG);
		const forged = await history(server.mail.pubArmor);
		h.history = forged;
		expect(await previousSenderKeys(BOB)).toEqual([]);
		expect(h.historyAsked).toEqual([]);
	});

	it('are not asked for when the address was never seen as a mailbox', async () => {
		h.history = await history(server.mail.pubArmor);
		expect(await previousSenderKeys(MAILBOX)).toEqual([]);
		expect(await previousSenderKeys('nobody@example.test')).toEqual([]);
		expect(h.historyAsked).toEqual([]);
	});
});

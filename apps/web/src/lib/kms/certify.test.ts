import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';
import { CERT_PURPOSE, certifyKey, verifyCertification } from '@faral/keys/certify';
import { testMailKey, testPostQuantumKey } from '$lib/testing/account.js';

// Publishing the account's own identity and certifications. Real keys; the vault and KMS are
// stand-ins. What matters: only keys this session holds are certified, the certified public
// key comes from the private key, and nothing is sent when nothing is missing.

const h = vi.hoisted(() => ({
	vault: {
		privateKey: null as unknown,
		rootSecret: null as Uint8Array | null,
		contentPublicKey: null as unknown,
		mail: new Map<string, unknown>(),
		ensureContentKey: async () => true,
		ensureMailKey: async () => true,
		getMailKey(address: string) {
			return this.mail.get(address) ?? null;
		},
		retiredMailKeys: [] as unknown[]
	},
	retired: [] as {
		id: string;
		email_address: string;
		public_key_armor: string;
		certification?: string;
	}[],
	retiredSent: [] as { id: string; certification: string }[][],
	failRetired: false,
	published: null as unknown,
	servedMailKeys: [] as { email_address: string; public_key_armor: string }[],
	sent: [] as {
		master: string;
		certifications: { purpose: string; ref: string; certification: string }[];
	}[],
	failPublish: false
}));

vi.mock('$lib/vault/vault.svelte.js', () => ({ vault: h.vault }));
vi.mock('./client.js', () => ({
	fetchPublishedKeys: async () => h.published,
	fetchAllMailKeys: async () => h.servedMailKeys,
	async publishCertifications(
		master: string,
		certifications: { purpose: string; ref: string; certification: string }[]
	) {
		if (h.failPublish) throw new Error('KMS said no');
		h.sent.push({ master, certifications });
	},
	fetchRetiredMailKeys: async () => {
		if (h.failRetired) throw new Error('offline');
		return h.retired;
	},
	async certifyRetiredMailKeys(certifications: { id: string; certification: string }[]) {
		h.retiredSent.push(certifications);
	}
}));

import { publishOwnCertifications } from './certify.js';

const ME = 'anna@example.test';
const ALIAS = 'alias@example.test';
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));
const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');

type Pair = { priv: openpgp.PrivateKey; pubArmor: string };

// The Master and Content keys are of the post-quantum kind; a Mail key has both subkeys.
const signing = (email: string): Promise<Pair> => testPostQuantumKey('Anna', email);
const mailKey = (email: string): Promise<Pair> => testMailKey('Anna', email);

let master: Pair;
let content: Pair;
let mail: Pair;
let alias: Pair;
let foreign: Pair;

beforeAll(async () => {
	[master, content, mail, alias, foreign] = await Promise.all([
		signing(`master+${ME}`),
		signing(`content+${ME}`),
		mailKey(ME),
		mailKey(ALIAS),
		mailKey(ME)
	]);
});

beforeEach(() => {
	h.vault.privateKey = master.priv;
	h.vault.rootSecret = new Uint8Array(32);
	h.vault.contentPublicKey = content.priv.toPublic();
	h.vault.mail = new Map<string, unknown>([
		[ME, mail.priv],
		[ALIAS, alias.priv]
	]);
	h.published = null;
	h.servedMailKeys = [
		{ email_address: ME, public_key_armor: mail.pubArmor },
		{ email_address: 'Alias@Example.Test', public_key_armor: alias.pubArmor }
	];
	h.sent = [];
	h.failPublish = false;
	h.vault.retiredMailKeys = [];
	h.retired = [];
	h.retiredSent = [];
	h.failRetired = false;
	vi.spyOn(console, 'warn').mockImplementation(() => {});
});

async function fullSet() {
	const cert = async (purpose: 'mail-key' | 'content-key', ref: string, armor: string) => ({
		purpose,
		ref,
		certification: b64(
			await certifyKey(master.priv, { owner: ME, purpose, ref, publicKeyArmor: armor })
		)
	});
	return {
		user_id: ME,
		master_public_key: master.pubArmor,
		certifications: [
			await cert('content-key', '', content.pubArmor),
			await cert('mail-key', ME, mail.pubArmor),
			await cert('mail-key', ALIAS, alias.pubArmor)
		]
	};
}

describe('publishing the account certifications', () => {
	it('does nothing while locked', async () => {
		h.vault.privateKey = null;
		h.vault.rootSecret = null;
		expect(await publishOwnCertifications()).toEqual({ status: 'skipped' });
		expect(h.sent).toEqual([]);
	});

	it('publishes the identity and a certification for the Content key and every Mail key', async () => {
		expect(await publishOwnCertifications()).toEqual({ status: 'published', count: 3 });

		expect(h.sent).toHaveLength(1);
		const sent = h.sent[0];
		const masterPublic = await openpgp.readKey({ armoredKey: sent.master });
		expect(masterPublic.getFingerprint()).toBe(master.priv.getFingerprint());
		expect(masterPublic.isPrivate()).toBe(false);
		expect(sent.certifications.map((c) => `${c.purpose}:${c.ref}`).sort()).toEqual([
			'content-key:',
			`mail-key:${ALIAS}`,
			`mail-key:${ME}`
		]);

		// Each one verifies as a peer would check it.
		const armors: Record<string, string> = {
			'content-key:': content.pubArmor,
			[`mail-key:${ME}`]: mail.pubArmor,
			[`mail-key:${ALIAS}`]: alias.pubArmor
		};
		for (const c of sent.certifications) {
			await verifyCertification(bytes(c.certification), masterPublic, {
				owner: ME,
				purpose: c.purpose as 'mail-key',
				ref: c.ref,
				publicKeyArmor: armors[`${c.purpose}:${c.ref}`]
			});
		}
	});

	it('sends nothing when everything is already published', async () => {
		h.published = await fullSet();
		expect(await publishOwnCertifications()).toEqual({ status: 'current' });
		expect(h.sent).toEqual([]);
	});

	it('adds what is missing without repeating the identity', async () => {
		const set = await fullSet();
		set.certifications = set.certifications.filter((c) => c.ref !== ALIAS);
		h.published = set;
		expect(await publishOwnCertifications()).toEqual({ status: 'published', count: 1 });
		expect(h.sent[0].master).toBe('');
		expect(h.sent[0].certifications.map((c) => c.ref)).toEqual([ALIAS]);
	});

	it('certifies again when a published certification no longer describes the key in hand', async () => {
		const set = await fullSet();
		// The published Mail certification is for an older key.
		set.certifications[1].certification = b64(
			await certifyKey(master.priv, {
				owner: ME,
				purpose: CERT_PURPOSE.mailKey,
				ref: ME,
				publicKeyArmor: foreign.pubArmor
			})
		);
		h.published = set;
		expect(await publishOwnCertifications()).toEqual({ status: 'published', count: 1 });
		const masterPublic = await openpgp.readKey({ armoredKey: master.pubArmor });
		await verifyCertification(bytes(h.sent[0].certifications[0].certification), masterPublic, {
			owner: ME,
			purpose: CERT_PURPOSE.mailKey,
			ref: ME,
			publicKeyArmor: mail.pubArmor
		});
	});

	// The server lists a Mail key this session cannot open, with a public key of its own. It
	// must not get a certification: that would make the account vouch for the server's key.
	it('does not certify a served key the session does not hold, nor the served public key', async () => {
		h.servedMailKeys = [
			{ email_address: ME, public_key_armor: foreign.pubArmor }, // served public key swapped
			{ email_address: 'planted@example.test', public_key_armor: foreign.pubArmor }
		];
		await publishOwnCertifications();
		const sent = h.sent[0];
		expect(sent.certifications.map((c) => `${c.purpose}:${c.ref}`).sort()).toEqual([
			'content-key:',
			`mail-key:${ME}`
		]);

		const masterPublic = await openpgp.readKey({ armoredKey: sent.master });
		const mailCert = sent.certifications.find((c) => c.purpose === 'mail-key')!;
		await verifyCertification(bytes(mailCert.certification), masterPublic, {
			owner: ME,
			purpose: CERT_PURPOSE.mailKey,
			ref: ME,
			publicKeyArmor: mail.pubArmor
		});
		await expect(
			verifyCertification(bytes(mailCert.certification), masterPublic, {
				owner: ME,
				purpose: CERT_PURPOSE.mailKey,
				ref: ME,
				publicKeyArmor: foreign.pubArmor
			})
		).rejects.toThrow(/another key/);
	});

	it('publishes nothing when another identity is already published for the account', async () => {
		const set = await fullSet();
		set.master_public_key = foreign.pubArmor;
		h.published = set;
		expect(await publishOwnCertifications()).toEqual({ status: 'conflict' });
		expect(h.sent).toEqual([]);
	});

	it('reports a failure instead of throwing', async () => {
		h.failPublish = true;
		expect(await publishOwnCertifications()).toEqual({ status: 'failed', reason: 'KMS said no' });
	});

	it('runs once when called twice at the same time', async () => {
		const [a, b] = await Promise.all([publishOwnCertifications(), publishOwnCertifications()]);
		expect(a).toBe(b);
		expect(h.sent).toHaveLength(1);
	});

	it('skips the Content key when the vault has none', async () => {
		h.vault.contentPublicKey = null;
		expect(await publishOwnCertifications()).toEqual({ status: 'published', count: 2 });
	});
});

// A Mail key the account replaced has no statement when it was replaced before statements
// were kept. The owner's app signs for it, so that other people's apps can still check the
// signature on mail that was signed with it.
describe('statements for replaced Mail keys', () => {
	it('signs for a replaced key this session holds, and only when it has no statement', async () => {
		const old = await mailKey(ME);
		const oldAlias = await mailKey(ALIAS);
		const unknown = await mailKey(ME);
		h.vault.retiredMailKeys = [old.priv, oldAlias.priv];
		h.retired = [
			{ id: 'r1', email_address: ME, public_key_armor: old.pubArmor },
			{
				id: 'r2',
				email_address: 'Alias@Example.Test',
				public_key_armor: oldAlias.pubArmor,
				certification: 'aGFzLW9uZQ=='
			},
			// The server lists a key this session does not hold: nothing is signed for it.
			{ id: 'r3', email_address: ME, public_key_armor: unknown.pubArmor }
		];

		await publishOwnCertifications();

		expect(h.retiredSent).toHaveLength(1);
		expect(h.retiredSent[0].map((c) => c.id)).toEqual(['r1']);
		const statement = bytes(h.retiredSent[0][0].certification);
		const about = { owner: ME, ref: ME, publicKeyArmor: old.pubArmor };
		await expect(
			verifyCertification(statement, master.priv.toPublic(), {
				...about,
				purpose: CERT_PURPOSE.retiredMailKey
			})
		).resolves.toBeDefined();
		// It is made now, for an old key. With the purpose of a current key it would be the
		// newest statement for the address, and the old key could be served as the current one.
		await expect(
			verifyCertification(statement, master.priv.toPublic(), {
				...about,
				purpose: CERT_PURPOSE.mailKey
			})
		).rejects.toThrow();
	});

	it('sends nothing when every replaced key has its statement, and survives a failure', async () => {
		h.retired = [
			{
				id: 'r1',
				email_address: ME,
				public_key_armor: mail.pubArmor,
				certification: 'aGFzLW9uZQ=='
			}
		];
		expect((await publishOwnCertifications()).status).toBe('published');
		expect(h.retiredSent).toEqual([]);

		// The replaced keys cannot be read: the account's own statements are published all the same.
		h.sent = [];
		h.failRetired = true;
		expect((await publishOwnCertifications()).status).toBe('published');
		expect(h.sent).toHaveLength(1);
	});
});

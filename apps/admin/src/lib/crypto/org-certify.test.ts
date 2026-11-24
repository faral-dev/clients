import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';
import { CERT_PURPOSE, verifyCertification } from '@faral/keys/certify';
import { generatePostQuantumKeyPair } from '@faral/keys/post-quantum';

// Vouching for an organization key the admin portal just made. Real keys; the vault and the
// server are stand-ins.

const h = vi.hoisted(() => ({
	vault: { privateKey: null as unknown, unlocked: true },
	loadOrgPrivateKey: vi.fn(),
	putStatus: 0,
	published: null as unknown,
	getFails: 0,
	putFails: false,
	puts: [] as { path: string; body: any }[]
}));

vi.mock('./vault.svelte.js', () => ({ vault: h.vault }));
vi.mock('./org-rotation.js', () => ({ loadOrgPrivateKey: h.loadOrgPrivateKey }));
vi.mock('$lib/api.js', () => ({
	api: {
		async get() {
			if (h.getFails) throw Object.assign(new Error('failed'), { status: h.getFails });
			if (!h.published)
				throw Object.assign(new Error('no certifications published'), { status: 404 });
			return h.published;
		},
		async put(path: string, body: unknown) {
			if (h.putStatus) throw Object.assign(new Error('refused'), { status: h.putStatus });
			if (h.putFails)
				throw new Error('only an administrator who holds the organization key can certify it');
			h.puts.push({ path, body });
		}
	}
}));

import {
	certifyMailboxKey,
	certifyOrgKey,
	calendarKeyNote,
	mailboxKeyNote,
	storeMailboxStatements
} from './org-certify.js';

const ADMIN = 'owner@acme.test';
const ORG = '7B0E8C2E-0C3A-4A52-9A11-2F3B6A1D9C10';
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));

// A Master key and an organization key are version 6 keys that sign with ML-DSA-65 with Ed25519.
async function pair(email: string) {
	const made = await generatePostQuantumKeyPair('Test', email);
	return {
		priv: await openpgp.readPrivateKey({ armoredKey: made.privateKeyArmor }),
		pub: made.publicKeyArmor
	};
}

let master: Awaited<ReturnType<typeof pair>>;
let other: Awaited<ReturnType<typeof pair>>;
let org: Awaited<ReturnType<typeof pair>>;

beforeAll(async () => {
	[master, other, org] = await Promise.all([
		pair('Owner@Acme.Test'),
		pair(ADMIN),
		pair('org@faral.local')
	]);
});
beforeEach(() => {
	h.vault.privateKey = master.priv;
	h.published = null;
	h.getFails = 0;
	h.putFails = false;
	h.putStatus = 0;
	h.vault.unlocked = true;
	h.loadOrgPrivateKey.mockReset();
	h.puts = [];
});

describe('certifying an organization key', () => {
	it('publishes the identity and a statement about the key, for this organization', async () => {
		expect(await certifyOrgKey(ORG, org.pub)).toEqual({ status: 'certified' });

		expect(h.puts).toHaveLength(1);
		expect(h.puts[0].path).toBe('/kms/keys/certifications');
		const { master_public_key, certifications } = h.puts[0].body;
		const masterPublic = await openpgp.readKey({ armoredKey: master_public_key });
		expect(masterPublic.isPrivate()).toBe(false);
		expect(certifications).toHaveLength(1);
		expect(certifications[0].purpose).toBe('org-key');
		expect(certifications[0].ref).toBe(ORG.toLowerCase());
		const statement = await verifyCertification(
			bytes(certifications[0].certification),
			masterPublic,
			{
				owner: ADMIN,
				purpose: CERT_PURPOSE.orgKey,
				ref: ORG,
				publicKeyArmor: org.pub
			}
		);
		expect(statement.owner).toBe(ADMIN);
	});

	// A Master key made with the account names it as `master+<address>`. The statement is for
	// the account's address: read as it stands, the name gave an owner nobody looks up.
	it('vouches as the account, for a Master key that names it as master+address', async () => {
		const signup = await pair(`master+${ADMIN}`);
		h.vault.privateKey = signup.priv;
		expect(await certifyOrgKey(ORG, org.pub)).toEqual({ status: 'certified' });
		const { master_public_key, certifications } = h.puts[0].body;
		const statement = await verifyCertification(
			bytes(certifications[0].certification),
			await openpgp.readKey({ armoredKey: master_public_key }),
			{
				owner: ADMIN,
				purpose: CERT_PURPOSE.orgKey,
				ref: ORG,
				publicKeyArmor: org.pub
			}
		);
		expect(statement.owner).toBe(ADMIN);
	});

	it('does not repeat an identity that is already published', async () => {
		h.published = { user_id: ADMIN, master_public_key: master.pub, certifications: [] };
		expect(await certifyOrgKey(ORG, org.pub)).toEqual({ status: 'certified' });
		expect(h.puts[0].body.master_public_key).toBe('');
	});

	it('does nothing, and says why, when it must not vouch', async () => {
		h.vault.privateKey = null;
		expect(await certifyOrgKey(ORG, org.pub)).toEqual({
			status: 'skipped',
			reason: 'Your keys are locked'
		});

		h.vault.privateKey = {
			users: [],
			getUserIDs: () => [],
			getFingerprint: () => '',
			toPublic: () => ({})
		};
		expect((await certifyOrgKey(ORG, org.pub)).status).toBe('skipped');
		expect(h.puts).toEqual([]);
	});

	it('reports a failure without throwing: the key change itself already happened', async () => {
		h.published = { user_id: ADMIN, master_public_key: other.pub, certifications: [] };
		expect(await certifyOrgKey(ORG, org.pub)).toEqual({
			status: 'failed',
			reason: 'Another identity key is published for your account'
		});

		h.published = null;
		h.getFails = 500;
		expect(await certifyOrgKey(ORG, org.pub)).toEqual({ status: 'failed', reason: 'failed' });

		h.getFails = 0;
		h.putFails = true;
		expect((await certifyOrgKey(ORG, org.pub)).status).toBe('failed');
		expect(h.puts).toEqual([]);
	});
});

// A mailbox key is vouched for by the organization key, in the browser that just made the
// mailbox key. No password is asked: it happens when the administrator's keys are unlocked.
describe('vouching for a mailbox key', () => {
	const opts = () => ({
		orgId: ORG,
		resourceId: 'res/1',
		address: 'Support@Acme.Test',
		publicKeyArmor: other.pub
	});

	it('signs a statement with the organization key and stores it for the mailbox', async () => {
		h.loadOrgPrivateKey.mockResolvedValue(org.priv);
		expect(await certifyMailboxKey(opts())).toEqual({ status: 'certified' });
		expect(h.loadOrgPrivateKey).toHaveBeenCalledWith(ORG);

		expect(h.puts[0].path).toBe('/admin/shared-resources/res%2F1/key-certification');
		const statement = await verifyCertification(
			bytes(h.puts[0].body.certification),
			await openpgp.readKey({ armoredKey: org.pub }),
			{
				owner: ORG,
				purpose: CERT_PURPOSE.resourceKey,
				ref: 'support@acme.test',
				publicKeyArmor: other.pub
			}
		);
		expect(statement.owner).toBe(ORG.toLowerCase());
	});

	it('uses the organization key the caller already holds', async () => {
		expect(await certifyMailboxKey({ ...opts(), orgPrivateKey: org.priv })).toEqual({
			status: 'certified'
		});
		expect(h.loadOrgPrivateKey).not.toHaveBeenCalled();
	});

	it('asks for nothing when the keys are locked, and reports a failure without throwing', async () => {
		h.vault.unlocked = false;
		expect(await certifyMailboxKey(opts())).toEqual({
			status: 'skipped',
			reason: 'Your keys are locked'
		});
		expect(h.loadOrgPrivateKey).not.toHaveBeenCalled();

		h.vault.unlocked = true;
		h.loadOrgPrivateKey.mockRejectedValue(new Error('You do not hold this organization’s key'));
		expect(await certifyMailboxKey(opts())).toEqual({
			status: 'failed',
			reason: 'You do not hold this organization’s key'
		});

		h.loadOrgPrivateKey.mockResolvedValue(org.priv);
		h.putFails = true;
		expect((await certifyMailboxKey(opts())).status).toBe('failed');
	});

	it('tells the administrator only when the key was not vouched for', () => {
		expect(mailboxKeyNote(null)).toBe('');
		expect(mailboxKeyNote({ status: 'certified' })).toBe('');
		expect(mailboxKeyNote({ status: 'skipped', reason: 'Your keys are locked' })).toContain(
			'not signed by your organization yet (Your keys are locked)'
		);
		expect(mailboxKeyNote({ status: 'skipped', reason: 'Your keys are locked' })).toContain(
			'members cannot open it'
		);
		// A calendar that was not signed is always reported: nobody can open it.
		expect(calendarKeyNote({ status: 'certified' })).toBe('');
		expect(calendarKeyNote({ status: 'failed', reason: 'offline' })).toContain(
			'not signed by your organization (offline)'
		);
		expect(calendarKeyNote(null)).toContain('members cannot open it');
	});

	// The server keeps a statement only for a mailbox's current key. Only that one is sent,
	// and a refusal of it is a failure: it used to be ignored as "an older version", which hid
	// a mailbox losing its confirmation at a rotation (production, 2026-11-17).
	it("sends the statement for each mailbox's newest key only, and counts every refusal", async () => {
		expect(
			await storeMailboxStatements([
				{ resource_id: 'a', version: 1, certification: 'T0xE' },
				{ resource_id: 'a', version: 2, certification: 'QQ==' },
				{ resource_id: 'b', version: 1, certification: 'Qg==' }
			])
		).toEqual({ stored: 2, failed: 0 });
		expect(h.puts.map((p) => p.path)).toEqual([
			'/admin/shared-resources/a/key-certification',
			'/admin/shared-resources/b/key-certification'
		]);
		expect(h.puts.map((p) => (p.body as { certification: string }).certification)).toEqual([
			'QQ==',
			'Qg=='
		]);

		h.putStatus = 400;
		expect(
			await storeMailboxStatements([{ resource_id: 'a', version: 2, certification: 'QQ==' }])
		).toEqual({ stored: 0, failed: 1 });
		h.putStatus = 502;
		expect(
			await storeMailboxStatements([{ resource_id: 'a', version: 2, certification: 'QQ==' }])
		).toEqual({ stored: 0, failed: 1 });
		expect(await storeMailboxStatements([])).toEqual({ stored: 0, failed: 0 });
	});
});

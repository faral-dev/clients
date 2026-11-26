import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrivateKey } from 'openpgp';

/**
 * Who the owner is, for a browser that replaces the organization key.
 *
 * An organization with a recovery phrase has an ownership key, and every new organization key
 * is encrypted to it. The server names that key. A server that could name a key of its own
 * would get the next organization key, so the browser checks the owner's statement about the
 * key, remembers the owner the first time, and refuses another owner afterwards.
 *
 * Real keys, real statements, the real trust rules and the real replacement. Only the server
 * is a stand-in: it can serve any ownership key, any statement and any identity. Each refusal
 * must leave nothing made and nothing sent.
 */

const h = vi.hoisted(() => ({
	published: new Map<string, unknown>(),
	adminCopy: '',
	bundle: vi.fn(),
	rotate: vi.fn(),
	encryptions: [] as any[],
	vault: {
		privateKey: null as PrivateKey | null,
		ensureContentKey: vi.fn()
	}
}));

// The trust store has its own tests; here what is remembered lives in the stubbed localStorage.
vi.mock('./trust-store.js', () => ({
	trustStoreReady: async () => {},
	trustStorage: () => (globalThis as any).localStorage
}));
vi.mock('$lib/api.js', () => ({
	api: {
		async get(path: string) {
			if (path.includes('/certifications/')) {
				const set = h.published.get(decodeURIComponent(path.split('/').pop()!));
				if (!set) throw Object.assign(new Error('nothing published'), { status: 404 });
				return set;
			}
			return { encrypted_org_private_key: h.adminCopy, wrapping_key_type: 'content' };
		}
	}
}));
vi.mock('$lib/api/org-key.js', () => ({ getOrgRotationBundle: h.bundle, rotateOrgKey: h.rotate }));
vi.mock('./org-certify.js', () => ({
	certifyOrgKey: vi.fn(async () => ({ status: 'certified' })),
	storeMailboxStatements: vi.fn(async () => ({ stored: 0, failed: 0 }))
}));
vi.mock('./access.js', () => ({
	rekeySharedResources: vi.fn(async () => ({ replaced: [], failed: [] }))
}));
vi.mock('$lib/stores/org-ownership.svelte.js', () => ({
	orgOwnership: { refresh: vi.fn(async () => {}) }
}));
vi.mock('./vault.svelte.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('./vault.svelte.js')>()),
	vault: h.vault
}));
// The real library, with a record of every encryption.
vi.mock('openpgp', async (original) => {
	const real = await original<typeof import('openpgp')>();
	return {
		...real,
		encrypt: (options: any) => {
			h.encryptions.push(options);
			return real.encrypt(options);
		}
	};
});

import { CERT_PURPOSE, certifyKey } from '@faral/keys/certify';
import { openOrgAdminKey, ownershipKeyRecipient, sealOrgAdminKey } from '@faral/keys/org-admin-key';
import { isEncryptedTo, generatePostQuantumKeyPair } from '@faral/keys/post-quantum';
import { ORG_OWNER_PREFIX, OwnershipKeyError } from '@faral/keys/trust';
import { checkOwnershipKey } from './key-trust.js';
import { afterReplacingKeyWithout, replaceOrgKey } from './org-replace.js';
import type { OrgOwnershipKey, OrgRotationBundle } from './org-rotation.js';

const ORG = '0b6d2c1e-4c1a-4b1e-9f1a-1c2d3e4f5a6b';
const OTHER_ORG = '11111111-1111-4111-8111-111111111111';
const OWNER = 'owner@acme.test';
const ADMIN = 'admin@acme.test';
const EVE = 'eve@acme.test';

type Pair = { publicKey: string; privateKey: string; key: PrivateKey };
async function pair(email: string): Promise<Pair> {
	const { readPrivateKey } = await import('openpgp');
	const made = await generatePostQuantumKeyPair('Test', email);
	return {
		publicKey: made.publicKeyArmor,
		privateKey: made.privateKeyArmor,
		key: await readPrivateKey({ armoredKey: made.privateKeyArmor })
	};
}
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const fromB64 = (text: string) => new Uint8Array(Buffer.from(text, 'base64'));

let ownerMaster: Pair;
let ownerContent: Pair;
let adminMaster: Pair;
let adminContent: Pair;
let eveMaster: Pair; // a person the server names as the owner
let serverMaster: Pair; // a Master key the server made in the owner's name
let org: Pair;
let ownership: Pair;
let serversOwnership: Pair; // an ownership key the server made

const stored = new Map<string, string>();
vi.stubGlobal('localStorage', {
	getItem: (k: string) => stored.get(k) ?? null,
	setItem: (k: string, v: string) => void stored.set(k, v)
});

/** What an account publishes: its Master key and its statement about its Content key. */
async function publish(email: string, master: Pair, content: Pair) {
	h.published.set(email, {
		user_id: email,
		master_public_key: master.publicKey,
		certifications: [
			{
				purpose: 'content-key',
				ref: '',
				certification: b64(
					await certifyKey(master.key, {
						owner: email,
						purpose: CERT_PURPOSE.contentKey,
						ref: '',
						publicKeyArmor: content.publicKey
					})
				)
			}
		]
	});
}

/** An ownership key as the server shows it, with a statement that `signer` made. */
async function served(
	signer: Pair,
	over: { owner?: string; ref?: string; about?: string; key?: string } = {}
): Promise<OrgOwnershipKey> {
	const owner = over.owner ?? OWNER;
	return {
		public_key: over.key ?? ownership.publicKey,
		statement: b64(
			await certifyKey(signer.key, {
				owner,
				purpose: CERT_PURPOSE.orgOwnershipKey,
				ref: over.ref ?? ORG,
				publicKeyArmor: over.about ?? over.key ?? ownership.publicKey
			})
		),
		created_by: owner,
		version: 2
	};
}

function bundleWith(ownershipKey?: OrgOwnershipKey): OrgRotationBundle {
	return {
		org_id: ORG,
		public_key: org.publicKey,
		rotation_count: 5,
		current_admins: [],
		recovery_keys: [],
		resource_keys: [],
		new_admins: [
			{
				user_id: 'u-owner',
				email: OWNER,
				role: 'org_owner',
				wrapping_public_key: ownerContent.publicKey
			},
			{
				user_id: 'u-admin',
				email: ADMIN,
				role: 'org_admin',
				wrapping_public_key: adminContent.publicKey
			}
		],
		...(ownershipKey ? { ownership: ownershipKey } : {})
	};
}

/** Sign in as the administrator, or as the owner, with a copy of the organization key. */
async function signInAs(who: 'admin' | 'owner') {
	const [email, master, content] =
		who === 'admin'
			? ([ADMIN, adminMaster, adminContent] as const)
			: ([OWNER, ownerMaster, ownerContent] as const);
	h.vault.privateKey = master.key;
	h.vault.ensureContentKey.mockResolvedValue(content.key);
	h.adminCopy = b64(
		await sealOrgAdminKey({
			orgId: ORG,
			orgPrivateKeyArmor: org.privateKey,
			recipientEmail: email,
			recipientPublicKeyArmor: content.publicKey,
			makerEmail: email,
			makerMasterKey: master.key
		})
	);
}

const remembered = () => stored.get(ORG_OWNER_PREFIX + ORG);
/** Encryptions to the ownership key, or to a key that was served in its place. */
function encryptionsTo(target: Pair): number {
	const ids = target.key.getKeys().map((k) => k.getKeyID());
	return h.encryptions.filter((o) =>
		[o.encryptionKeys]
			.flat()
			.some((key: PrivateKey) =>
				key.getKeys().some((k) => ids.some((id) => id.equals(k.getKeyID())))
			)
	).length;
}

async function expectRefused(run: Promise<unknown>) {
	await expect(run).rejects.toBeInstanceOf(OwnershipKeyError);
	await expect(run).rejects.toThrow('could not be verified');
	// Nothing was made: no key was encrypted to anybody. Nothing was sent.
	expect(h.encryptions).toHaveLength(0);
	expect(h.rotate).not.toHaveBeenCalled();
}

beforeAll(async () => {
	[
		ownerMaster,
		ownerContent,
		adminMaster,
		adminContent,
		eveMaster,
		serverMaster,
		org,
		ownership,
		serversOwnership
	] = await Promise.all([
		pair(`master+${OWNER}`),
		pair(`content+${OWNER}`),
		pair(`master+${ADMIN}`),
		pair(`content+${ADMIN}`),
		pair(`master+${EVE}`),
		pair(`master+${OWNER}`),
		pair(`org+${ORG}@faral.local`),
		pair(`ownership+${ORG}@faral.local`),
		pair(`ownership+${ORG}@faral.local`)
	]);
}, 120_000);

beforeEach(async () => {
	stored.clear();
	h.published.clear();
	h.bundle.mockReset();
	h.rotate.mockReset().mockResolvedValue({ status: 'rotated', admins: 2 });
	await publish(OWNER, ownerMaster, ownerContent);
	await publish(ADMIN, adminMaster, adminContent);
	await signInAs('admin');
	// From here on, every encryption is one that the replacement made.
	h.encryptions.length = 0;
});

describe('an administrator replaces the key of an organization with a recovery phrase', () => {
	it('sends a recovery copy of the new key that names only the ownership key, and remembers the owner', async () => {
		expect(remembered()).toBeUndefined();
		await replaceOrgKey(bundleWith(await served(ownerMaster)), 'Acme');

		expect(h.rotate).toHaveBeenCalledTimes(1);
		const sent = h.rotate.mock.calls[0][0];
		expect(sent.ownership_copy.ownership_key_version).toBe(2);
		const copy = fromB64(sent.ownership_copy.encrypted_org_private_key);
		expect(await isEncryptedTo(copy, ownership.publicKey)).toBe(true);
		expect(encryptionsTo(ownership)).toBe(1);

		// The owner opens the new key with the ownership key, and sees who made the copy.
		const opened = await openOrgAdminKey({
			blob: copy,
			decryptionKey: ownership.key,
			orgId: ORG,
			me: ownershipKeyRecipient(ownership.key.getFingerprint()),
			ownMasterPublicKey: ownerMaster.key.toPublic(),
			makerIdentity: async (email) => (email === ADMIN ? adminMaster.key.toPublic() : null)
		});
		expect(opened.maker).toBe(ADMIN);
		const { readKey, readPrivateKey } = await import('openpgp');
		expect((await readPrivateKey({ armoredKey: opened.privateKeyArmor })).getFingerprint()).toBe(
			(await readKey({ armoredKey: sent.public_key })).getFingerprint()
		);

		expect(JSON.parse(remembered()!)).toMatchObject({
			address: OWNER,
			fingerprint: ownerMaster.key.getFingerprint().toLowerCase()
		});
	});

	it('sends no recovery copy for an organization without a phrase, and remembers nobody', async () => {
		await replaceOrgKey(bundleWith(), 'Acme');
		expect(h.rotate).toHaveBeenCalledTimes(1);
		expect(h.rotate.mock.calls[0][0]).not.toHaveProperty('ownership_copy');
		expect(remembered()).toBeUndefined();
	});

	it('refuses a statement that another Master key signed', async () => {
		await expectRefused(replaceOrgKey(bundleWith(await served(serverMaster)), 'Acme'));
		expect(remembered()).toBeUndefined();
	});

	it('refuses a statement for another organization', async () => {
		await expectRefused(
			replaceOrgKey(bundleWith(await served(ownerMaster, { ref: OTHER_ORG })), 'Acme')
		);
		expect(remembered()).toBeUndefined();
	});

	it('refuses an ownership key that the statement of the owner is not about', async () => {
		// The server shows a key of its own, with the owner's statement about the real key.
		const real = await served(ownerMaster);
		await expectRefused(
			replaceOrgKey(bundleWith({ ...real, public_key: serversOwnership.publicKey }), 'Acme')
		);
		expect(encryptionsTo(serversOwnership)).toBe(0);
		expect(remembered()).toBeUndefined();
	});

	it('refuses an owner who has published no identity', async () => {
		h.published.delete(OWNER);
		// The administrators' own keys are still published; only the owner's identity is gone.
		await expect(checkOwnershipKey(ORG, await served(ownerMaster))).rejects.toBeInstanceOf(
			OwnershipKeyError
		);
		expect(remembered()).toBeUndefined();
	});

	it('refuses another owner address than the one it remembers', async () => {
		await replaceOrgKey(bundleWith(await served(ownerMaster)), 'Acme');
		const before = remembered();
		h.rotate.mockClear();
		h.encryptions.length = 0;

		// The server makes Eve the owner. Her statement about her ownership key verifies.
		await publish(EVE, eveMaster, await pair(`content+${EVE}`));
		const evesKey = await served(eveMaster, { owner: EVE, key: serversOwnership.publicKey });
		await expectRefused(replaceOrgKey(bundleWith(evesKey), 'Acme'));
		expect(encryptionsTo(serversOwnership)).toBe(0);
		expect(remembered()).toBe(before);
	});

	it('refuses another Master key for the owner it remembers', async () => {
		await replaceOrgKey(bundleWith(await served(ownerMaster)), 'Acme');
		const before = remembered();
		h.rotate.mockClear();
		h.encryptions.length = 0;

		// The server serves another identity for the owner's address, and an ownership key
		// that this identity signed for.
		await publish(OWNER, serverMaster, ownerContent);
		const forged = await served(serverMaster, { key: serversOwnership.publicKey });
		await expectRefused(replaceOrgKey(bundleWith(forged), 'Acme'));
		expect(encryptionsTo(serversOwnership)).toBe(0);
		expect(remembered()).toBe(before);
	});

	it('accepts the owner it remembers again, with a renewed ownership key', async () => {
		await replaceOrgKey(bundleWith(await served(ownerMaster)), 'Acme');
		const renewed = await served(ownerMaster, { key: serversOwnership.publicKey });
		await replaceOrgKey(bundleWith({ ...renewed, version: 3 }), 'Acme');
		expect(h.rotate).toHaveBeenCalledTimes(2);
		expect(h.rotate.mock.calls[1][0].ownership_copy.ownership_key_version).toBe(3);
	});
});

describe('an administrator is removed from an organization with a recovery phrase', () => {
	it('sends the recovery copy with the replacement, and then makes the change', async () => {
		h.bundle.mockResolvedValue(bundleWith(await served(ownerMaster)));
		const change = vi.fn(async () => 'removed');

		const { result } = await afterReplacingKeyWithout('u-gone', 'Acme', change);

		expect(h.bundle).toHaveBeenCalledWith(['u-gone']);
		const sent = h.rotate.mock.calls[0][0];
		expect(sent.exclude).toEqual(['u-gone']);
		expect(
			await isEncryptedTo(
				fromB64(sent.ownership_copy.encrypted_org_private_key),
				ownership.publicKey
			)
		).toBe(true);
		expect(result).toBe('removed');
	});

	it('makes no change to the person when the ownership key is refused', async () => {
		h.bundle.mockResolvedValue(bundleWith(await served(serverMaster)));
		const change = vi.fn();
		await expectRefused(afterReplacingKeyWithout('u-gone', 'Acme', change));
		expect(change).not.toHaveBeenCalled();
	});

	it('is as before for an organization without a phrase', async () => {
		h.bundle.mockResolvedValue(bundleWith());
		await afterReplacingKeyWithout('u-gone', 'Acme', async () => 'removed');
		expect(Object.keys(h.rotate.mock.calls[0][0]).sort()).toEqual([
			'admins',
			'exclude',
			'public_key',
			'recovery_keys',
			'resource_keys',
			'rotation_count'
		]);
	});
});

describe('the owner replaces the key', () => {
	beforeEach(() => signInAs('owner'));

	it('checks the statement with the Master key in hand, and remembers itself as the owner', async () => {
		// Nothing of the owner is looked up: what the server publishes for the owner's own
		// address does not decide.
		await publish(OWNER, serverMaster, ownerContent);
		await checkOwnershipKey(ORG, await served(ownerMaster));
		expect(JSON.parse(remembered()!).fingerprint).toBe(
			ownerMaster.key.getFingerprint().toLowerCase()
		);
	});

	it('refuses a statement that another key made in the owner’s name', async () => {
		await expect(checkOwnershipKey(ORG, await served(serverMaster))).rejects.toBeInstanceOf(
			OwnershipKeyError
		);
		expect(remembered()).toBeUndefined();
	});
});

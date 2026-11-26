import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// Member keys are checked against published identities before a wrap (key-trust.ts). These
// tests are about the wraps; the check is a stand-in here and has its own tests.
const trustCheck = vi.hoisted(() => ({
	one: vi.fn(async () => {}),
	many: vi.fn(async () => {}),
	identity: vi.fn(async (): Promise<unknown> => null),
	// The check of an ownership key has its own tests (org-ownership-rule.test.ts).
	ownership: vi.fn(async (): Promise<unknown> => ({ fingerprint: '' }))
}));
vi.mock('./key-trust.js', () => ({
	checkPeerWrappingKey: trustCheck.one,
	checkWrappingTargets: trustCheck.many,
	identityOf: trustCheck.identity,
	checkOwnershipKey: trustCheck.ownership
}));
import type { PrivateKey } from 'openpgp';

/**
 * Organization key rotation, end to end in real OpenPGP.
 *
 * Rotation is the remedy for an administrator who leaves holding a copy of the org private key:
 * a new keypair they never see, with every escrow blob moved from the old key to the new one.
 * What matters is therefore not that the code runs but that, afterwards,
 *
 *   - every member's escrowed Master key and every shared-resource key version opens with the
 *     NEW org key (a blob left behind is a member who silently lost admin recovery);
 *   - each remaining administrator can open their copy of the new org key with their own key;
 *   - the old org key opens none of it.
 *
 * Only the network is faked: the KMS responses are the blobs real code paths write.
 */

const h = vi.hoisted(() => ({
	get: vi.fn(),
	put: vi.fn(),
	// A defect to plant: changes what one encryption is given (see "proof before commit").
	sabotage: null as null | ((options: any) => any),
	vault: {
		privateKey: null as PrivateKey | null,
		ensureContentKey: vi.fn(),
		// What the real vault escrows: the Master key and the account root.
		root: new Uint8Array(32).fill(7),
		async recoveryPayload(): Promise<string> {
			const { encodeVaultPayload } = await import('@faral/keys/account');
			return encodeVaultPayload({
				format: 2,
				masterArmor: this.privateKey!.armor(),
				root: this.root
			});
		}
	}
}));
// The trust store has its own tests; here pins and marks live in the stubbed localStorage.
vi.mock('./trust-store.js', () => ({
	trustStoreReady: async () => {},
	trustStorage: () => (globalThis as any).localStorage
}));
vi.mock('$lib/api.js', () => ({ api: { get: h.get, put: h.put } }));
// The real library. A test can make one encryption go to another key, as a wiring defect would.
vi.mock('openpgp', async (original) => {
	const real = await original<typeof import('openpgp')>();
	return {
		...real,
		encrypt: (options: any) => real.encrypt(h.sabotage ? h.sabotage(options) : options)
	};
});
vi.mock('./vault.svelte.js', async (importOriginal) => ({
	...(await importOriginal<typeof import('./vault.svelte.js')>()),
	vault: h.vault
}));

import {
	buildInitialOrgKey,
	buildOrgRotation,
	departingKeyHolders,
	loadOrgPrivateKey,
	type OrgRotationBundle
} from './org-rotation.js';

type Pair = { publicKey: string; privateKey: string; key: PrivateKey };

async function parsed(k: { publicKeyArmor: string; privateKeyArmor: string }): Promise<Pair> {
	const { readPrivateKey } = await import('openpgp');
	return {
		publicKey: k.publicKeyArmor,
		privateKey: k.privateKeyArmor,
		key: await readPrivateKey({ armoredKey: k.privateKeyArmor })
	};
}

/**
 * A key of the kind a Master key, a Content key and an organization key are: version 6, signing
 * with ML-DSA-65 with Ed25519, with one ML-KEM subkey.
 */
async function pair(email: string): Promise<Pair> {
	return parsed(
		await (await import('@faral/keys/post-quantum')).generatePostQuantumKeyPair('Test', email)
	);
}

/** A key of the kind a mailbox key is: version 4, with a classical and an ML-KEM subkey. */
async function mailPair(email: string): Promise<Pair> {
	return parsed(
		await (await import('@faral/keys/post-quantum')).generateMailKeyPair('Test', email)
	);
}

/** A key of the kind accounts and organizations had before: version 4, Curve25519. */
async function oldKindPair(email: string): Promise<Pair> {
	const { generateKey, readPrivateKey } = await import('openpgp');
	const k = await generateKey({
		type: 'ecc',
		curve: 'curve25519Legacy',
		userIDs: [{ email }],
		format: 'armored'
	});
	return { ...k, key: await readPrivateKey({ armoredKey: k.privateKey }) };
}

function toBase64(bytes: Uint8Array): string {
	let s = '';
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
	return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** Wrapped the way the admin portal and the web app's org escrow write it: binary, base64. */
async function wrapBinary(publicKey: string, text: string): Promise<string> {
	const { createMessage, encrypt, readKey } = await import('openpgp');
	const bin = (await encrypt({
		message: await createMessage({ text }),
		encryptionKeys: await readKey({ armoredKey: publicKey }),
		format: 'binary'
	})) as Uint8Array;
	return toBase64(bin);
}

/**
 * Wrapped the way onboarding writes it: the login join page and the system-admin user form both
 * use @faral/keys encryptChildKey, which produces ASCII armor, then base64 it.
 */
async function wrapAsOnboarding(publicKey: string, text: string): Promise<string> {
	const { encryptChildKey } = await import('@faral/keys/keygen');
	return toBase64(await encryptChildKey(publicKey, text));
}

/**
 * An administrator's copy of the organization key as every writer makes it: signed by the
 * maker's Master key. `armored` gives the form the join page and the system-admin console
 * stored at first (ASCII armor, then base64).
 */
async function signedCopy(
	orgPrivateKey: string,
	to: { email: string; publicKey: string },
	maker: { email: string; key: PrivateKey },
	armored = false
): Promise<string> {
	const { sealOrgAdminKey } = await import('@faral/keys/org-admin-key');
	const bytes = await sealOrgAdminKey({
		orgId: 'tenant-1',
		orgPrivateKeyArmor: orgPrivateKey,
		recipientEmail: to.email,
		recipientPublicKeyArmor: to.publicKey,
		makerEmail: maker.email,
		makerMasterKey: maker.key
	});
	if (!armored) return toBase64(bytes);
	const { armor, enums } = await import('openpgp');
	return toBase64(new TextEncoder().encode(armor(enums.armor.message, bytes)));
}

/** Open a base64 binary blob with a private key, as KMS consumers of the rotation output do. */
async function open(blob: string, key: PrivateKey): Promise<string> {
	const { decrypt, readMessage } = await import('openpgp');
	const { data } = await decrypt({
		message: await readMessage({ binaryMessage: fromBase64(blob) }),
		decryptionKeys: key,
		format: 'utf8'
	});
	return data as string;
}

/** The organization key inside a signed administrator copy (@faral/keys/org-admin-key). */
async function openCopy(blob: string, key: PrivateKey): Promise<string> {
	const envelope = JSON.parse(await open(blob, key));
	expect(envelope.type).toBe('faral-org-admin-key');
	return envelope.key;
}

// Storage of the trust store, as the mocked module hands it out.
const stored = new Map<string, string>();
vi.stubGlobal('localStorage', {
	getItem: (k: string) => stored.get(k) ?? null,
	setItem: (k: string, v: string) => void stored.set(k, v)
});

beforeEach(() => {
	h.get.mockReset();
	h.vault.ensureContentKey.mockReset();
	h.vault.privateKey = null;
	stored.clear();
	trustCheck.identity.mockReset().mockResolvedValue(null);
	trustCheck.ownership.mockReset().mockResolvedValue({ fingerprint: '' });
	h.sabotage = null;
});

// An administrator's copy is an encrypted message, which anyone with their public key can
// make. New copies are signed by their maker; the portal verifies that before using the key.
describe('loadOrgPrivateKey and signed copies', () => {
	async function ownerWithCopy() {
		const owner = await pair('owner@acme.test');
		const ownerContent = await pair('content+owner@acme.test');
		h.vault.privateKey = owner.key;
		h.vault.ensureContentKey.mockResolvedValue(ownerContent.key);
		const made = await buildInitialOrgKey('tenant-1', 'Acme');
		return { owner, ownerContent, made };
	}

	it('opens the copy the owner made', async () => {
		const { made } = await ownerWithCopy();
		h.get.mockResolvedValue({
			encrypted_org_private_key: made.encrypted_org_private_key,
			wrapping_key_type: 'content'
		});
		const { readKey } = await import('openpgp');

		const key = await loadOrgPrivateKey('tenant-1');
		expect(key.getFingerprint()).toBe(
			(await readKey({ armoredKey: made.public_key })).getFingerprint()
		);
		expect(trustCheck.identity).not.toHaveBeenCalled();
	});

	// The server knows the owner's public key and plants a copy that holds a key of its own.
	// The browser has never opened a copy for this organization: it refuses all the same.
	it('refuses an unsigned copy in a browser that has seen no copy before', async () => {
		const owner = await pair('owner@acme.test');
		const ownerContent = await pair('content+owner@acme.test');
		h.vault.privateKey = owner.key;
		h.vault.ensureContentKey.mockResolvedValue(ownerContent.key);
		const serversOrg = await pair('org@acme.test');
		expect(stored.size).toBe(0);
		for (const format of ['binary', 'armored'] as const) {
			const planted =
				format === 'binary'
					? await wrapBinary(ownerContent.publicKey, serversOrg.privateKey)
					: await wrapAsOnboarding(ownerContent.publicKey, serversOrg.privateKey);
			h.get.mockResolvedValue({ encrypted_org_private_key: planted, wrapping_key_type: 'content' });
			await expect(loadOrgPrivateKey('tenant-1')).rejects.toThrow('is not signed. It was not used');
		}
	});

	it('refuses an unsigned copy after a signed one too', async () => {
		const { ownerContent, made } = await ownerWithCopy();
		h.get.mockResolvedValue({
			encrypted_org_private_key: made.encrypted_org_private_key,
			wrapping_key_type: 'content'
		});
		await loadOrgPrivateKey('tenant-1');

		const serversOrg = await pair('org@acme.test');
		h.get.mockResolvedValue({
			encrypted_org_private_key: await wrapBinary(ownerContent.publicKey, serversOrg.privateKey),
			wrapping_key_type: 'content'
		});
		await expect(loadOrgPrivateKey('tenant-1')).rejects.toThrow('is not signed');
	});

	// A signature proves nothing when there is no identity to check it against: the server
	// can sign a copy with a key of its own and name any administrator as the maker.
	it('refuses a signed copy whose maker has published no identity', async () => {
		const admin = await pair('admin@acme.test');
		const adminContent = await pair('admin+content@acme.test');
		const servers = await pair('owner@acme.test');
		const serversOrg = await pair('org@acme.test');
		const { sealOrgAdminKey } = await import('@faral/keys/org-admin-key');
		const copy = Buffer.from(
			await sealOrgAdminKey({
				orgId: 'tenant-1',
				orgPrivateKeyArmor: serversOrg.privateKey,
				recipientEmail: 'admin@acme.test',
				recipientPublicKeyArmor: adminContent.publicKey,
				makerEmail: 'owner@acme.test',
				makerMasterKey: servers.key
			})
		).toString('base64');
		h.vault.privateKey = admin.key;
		h.vault.ensureContentKey.mockResolvedValue(adminContent.key);
		h.get.mockResolvedValue({ encrypted_org_private_key: copy, wrapping_key_type: 'content' });
		trustCheck.identity.mockResolvedValue(null);

		await expect(loadOrgPrivateKey('tenant-1')).rejects.toThrow(
			"Couldn't confirm that owner@acme.test made this copy of the organization key"
		);
	});

	it('refuses a copy that claims the owner made it but is signed by another key', async () => {
		const { ownerContent } = await ownerWithCopy();
		const servers = await pair('owner@acme.test');
		const serversOrg = await pair('org@acme.test');
		const { sealOrgAdminKey } = await import('@faral/keys/org-admin-key');
		const forged = await sealOrgAdminKey({
			orgId: 'tenant-1',
			orgPrivateKeyArmor: serversOrg.privateKey,
			recipientEmail: 'owner@acme.test',
			recipientPublicKeyArmor: ownerContent.publicKey,
			makerEmail: 'owner@acme.test',
			makerMasterKey: servers.key
		});
		h.get.mockResolvedValue({
			encrypted_org_private_key: Buffer.from(forged).toString('base64'),
			wrapping_key_type: 'content'
		});
		await expect(loadOrgPrivateKey('tenant-1')).rejects.toThrow('not signed by owner@acme.test');
	});

	it('verifies a copy another administrator made against that administrator’s identity', async () => {
		const owner = await pair('owner@acme.test');
		const admin = await pair('admin@acme.test');
		const adminContent = await pair('admin+content@acme.test');
		const org = await pair('org@acme.test');
		const { sealOrgAdminKey } = await import('@faral/keys/org-admin-key');
		const copy = Buffer.from(
			await sealOrgAdminKey({
				orgId: 'tenant-1',
				orgPrivateKeyArmor: org.privateKey,
				recipientEmail: 'admin@acme.test',
				recipientPublicKeyArmor: adminContent.publicKey,
				makerEmail: 'owner@acme.test',
				makerMasterKey: owner.key
			})
		).toString('base64');
		h.vault.privateKey = admin.key;
		h.vault.ensureContentKey.mockResolvedValue(adminContent.key);
		h.get.mockResolvedValue({ encrypted_org_private_key: copy, wrapping_key_type: 'content' });

		trustCheck.identity.mockResolvedValue(owner.key.toPublic());
		expect((await loadOrgPrivateKey('tenant-1')).getFingerprint()).toBe(org.key.getFingerprint());
		expect(trustCheck.identity).toHaveBeenCalledWith('owner@acme.test');

		// The same copy, when the identity the server presents for the owner is not the owner's.
		trustCheck.identity.mockResolvedValue((await pair('owner@acme.test')).key.toPublic());
		await expect(loadOrgPrivateKey('tenant-1')).rejects.toThrow('not signed by owner@acme.test');
	});

	// A statement by a Master key carries the post-quantum signature. A copy signed by a key of
	// an older kind is refused, also when that key is the identity the maker published.
	it('refuses a copy whose maker signed with a key of an older kind', async () => {
		const owner = await oldKindPair('owner@acme.test');
		const admin = await pair('admin@acme.test');
		const adminContent = await pair('admin+content@acme.test');
		const org = await pair('org@acme.test');
		h.vault.privateKey = admin.key;
		h.vault.ensureContentKey.mockResolvedValue(adminContent.key);
		h.get.mockResolvedValue({
			encrypted_org_private_key: await signedCopy(
				org.privateKey,
				{ email: 'admin@acme.test', publicKey: adminContent.publicKey },
				{ email: 'owner@acme.test', key: owner.key }
			),
			wrapping_key_type: 'content'
		});
		trustCheck.identity.mockResolvedValue(owner.key.toPublic());

		await expect(loadOrgPrivateKey('tenant-1')).rejects.toThrow(
			'of a kind that Faral does not accept'
		);
	});
});

describe('loadOrgPrivateKey', () => {
	it('opens a copy with the Content key and asks KMS for this tenant only', async () => {
		const master = await pair('owner@acme.test');
		const content = await pair('content+owner@acme.test');
		const org = await pair('org@acme.test');
		h.vault.privateKey = master.key;
		h.vault.ensureContentKey.mockResolvedValue(content.key);
		h.get.mockResolvedValue({
			encrypted_org_private_key: await signedCopy(
				org.privateKey,
				{ email: 'owner@acme.test', publicKey: content.publicKey },
				{ email: 'owner@acme.test', key: master.key }
			)
		});

		const key = await loadOrgPrivateKey('tenant-1');

		expect(key.getFingerprint()).toBe(org.key.getFingerprint());
		expect(h.get).toHaveBeenCalledWith('/kms/keys/org/tenant-1/admin');
		expect(h.vault.ensureContentKey).toHaveBeenCalledTimes(1);
	});

	// Every copy is encrypted to the Content key. A row that says another key is one no writer
	// makes: it is refused in words, before anything is opened.
	it('refuses a copy that is recorded as encrypted to the Master key', async () => {
		const master = await pair('owner@acme.test');
		const org = await pair('org@acme.test');
		h.vault.privateKey = master.key;
		h.get.mockResolvedValue({
			encrypted_org_private_key: await signedCopy(
				org.privateKey,
				{ email: 'owner@acme.test', publicKey: master.publicKey },
				{ email: 'owner@acme.test', key: master.key }
			),
			wrapping_key_type: 'master'
		});

		await expect(loadOrgPrivateKey('tenant-1')).rejects.toThrow(
			'in a form that Faral no longer reads'
		);
		expect(h.vault.ensureContentKey).not.toHaveBeenCalled();
	});

	// The same copy without the label: the Master key does not open what the Content key must.
	it('does not open a copy that was encrypted to the Master key', async () => {
		const master = await pair('owner@acme.test');
		const content = await pair('content+owner@acme.test');
		const org = await pair('org@acme.test');
		h.vault.privateKey = master.key;
		h.vault.ensureContentKey.mockResolvedValue(content.key);
		h.get.mockResolvedValue({
			encrypted_org_private_key: await signedCopy(
				org.privateKey,
				{ email: 'owner@acme.test', publicKey: master.publicKey },
				{ email: 'owner@acme.test', key: master.key }
			)
		});

		await expect(loadOrgPrivateKey('tenant-1')).rejects.toThrow();
	});

	it('opens a post-rotation copy with the Content key, which is what rotation wraps to', async () => {
		const master = await pair('admin@acme.test');
		const content = await pair('admin+content@acme.test');
		const org = await pair('org@acme.test');
		h.vault.privateKey = master.key;
		h.vault.ensureContentKey.mockResolvedValue(content.key);
		h.get.mockResolvedValue({
			encrypted_org_private_key: await signedCopy(
				org.privateKey,
				{ email: 'admin@acme.test', publicKey: content.publicKey },
				{ email: 'admin@acme.test', key: master.key }
			),
			wrapping_key_type: 'content'
		});

		const key = await loadOrgPrivateKey('tenant-1');

		expect(key.getFingerprint()).toBe(org.key.getFingerprint());
		expect(h.vault.ensureContentKey).toHaveBeenCalledTimes(1);
	});

	it('opens the copy an owner was given at onboarding, which is armored rather than binary', async () => {
		// Regression: an owner onboarded through the join page or the system admin holds an
		// armored blob, and reading it as a binary message failed with "Error during parsing".
		// Such an owner could neither rotate the org key nor recover a shared resource through it.
		const master = await pair('owner@acme.test');
		const content = await pair('content+owner@acme.test');
		const org = await pair('org@acme.test');
		h.vault.privateKey = master.key;
		h.vault.ensureContentKey.mockResolvedValue(content.key);
		h.get.mockResolvedValue({
			encrypted_org_private_key: await signedCopy(
				org.privateKey,
				{ email: 'owner@acme.test', publicKey: content.publicKey },
				{ email: 'owner@acme.test', key: master.key },
				true
			),
			wrapping_key_type: 'content'
		});

		const key = await loadOrgPrivateKey('tenant-1');

		expect(key.getFingerprint()).toBe(org.key.getFingerprint());
	});

	it('refuses a caller who holds no copy of the org key', async () => {
		h.vault.privateKey = (await pair('member@acme.test')).key;
		h.get.mockResolvedValue({ encrypted_org_private_key: '' });

		await expect(loadOrgPrivateKey('tenant-1')).rejects.toThrow(
			'You do not hold this organization'
		);
	});

	it('asks for an unlock instead of failing obscurely when the vault is locked', async () => {
		h.get.mockResolvedValue({ encrypted_org_private_key: 'AAAA' });

		await expect(loadOrgPrivateKey('tenant-1')).rejects.toThrow('Unlock your keys');
	});

	it('does not open a copy that was wrapped to somebody else', async () => {
		const master = await pair('admin@acme.test');
		const other = await pair('other@acme.test');
		const org = await pair('org@acme.test');
		h.vault.privateKey = master.key;
		h.vault.ensureContentKey.mockResolvedValue((await pair('content+admin@acme.test')).key);
		h.get.mockResolvedValue({
			encrypted_org_private_key: await wrapBinary(other.publicKey, org.privateKey)
		});

		await expect(loadOrgPrivateKey('tenant-1')).rejects.toThrow();
	});
});

describe('buildOrgRotation', () => {
	async function scenario() {
		const owner = await pair('owner@acme.test');
		const oldOrg = await pair('org@acme.test');
		const alice = await pair('alice@acme.test'); // escrowed at signup (armored)
		const bob = await pair('bob@acme.test'); // escrowed later by the web app (binary)
		const mailbox = await mailPair('info@acme.test');
		const mailboxV2 = await mailPair('info@acme.test');
		const ownerContent = await pair('owner+content@acme.test');
		const adminContent = await pair('admin+content@acme.test');

		h.vault.privateKey = owner.key;
		// The owner's copies, the current one and the new one, are made for their Content key.
		h.vault.ensureContentKey.mockResolvedValue(ownerContent.key);
		h.get.mockResolvedValue({
			encrypted_org_private_key: await signedCopy(
				oldOrg.privateKey,
				{ email: 'owner@acme.test', publicKey: ownerContent.publicKey },
				{ email: 'owner@acme.test', key: owner.key }
			),
			wrapping_key_type: 'content'
		});

		const bundle: OrgRotationBundle = {
			org_id: 'tenant-1',
			public_key: oldOrg.publicKey,
			rotation_count: 3,
			current_admins: [
				{
					user_id: 'owner@acme.test',
					encrypted_org_private_key: 'x',
					wrapping_key_type: 'content'
				},
				{ user_id: 'gone@acme.test', encrypted_org_private_key: 'y', wrapping_key_type: 'content' }
			],
			recovery_keys: [
				{
					user_id: 'alice',
					org_encrypted_private_key: await wrapAsOnboarding(oldOrg.publicKey, alice.privateKey)
				},
				{
					user_id: 'bob',
					org_encrypted_private_key: await wrapBinary(oldOrg.publicKey, bob.privateKey)
				}
			],
			resource_keys: [
				{
					resource_id: 'mbx',
					version: 1,
					org_encrypted_private_key: await wrapBinary(oldOrg.publicKey, mailbox.privateKey)
				},
				{
					resource_id: 'mbx',
					version: 2,
					org_encrypted_private_key: await wrapBinary(oldOrg.publicKey, mailboxV2.privateKey)
				}
			],
			new_admins: [
				{
					user_id: 'u-owner',
					email: 'owner@acme.test',
					role: 'org_owner',
					wrapping_public_key: ownerContent.publicKey
				},
				{
					user_id: 'u-admin',
					email: 'admin@acme.test',
					role: 'org_admin',
					wrapping_public_key: adminContent.publicKey
				}
			]
		};
		return { bundle, oldOrg, alice, bob, mailbox, mailboxV2, ownerContent, adminContent };
	}

	it('re-wraps every escrow blob to a new key that each remaining admin can open', async () => {
		const s = await scenario();
		const { readPrivateKey } = await import('openpgp');

		const { payload, counts } = await buildOrgRotation(s.bundle, 'Acme');

		expect(payload.public_key).not.toBe(s.bundle.public_key);
		// Echoed unchanged so the server can refuse a rotation built against a stale key.
		expect(payload.rotation_count).toBe(3);
		expect(counts).toEqual({ admins: 2, members: 2, resourceVersions: 2 });

		// Each remaining admin opens their copy with their own Content key, and it is the new key.
		expect(payload.admins.map((a) => a.email)).toEqual(['owner@acme.test', 'admin@acme.test']);
		const ownerCopy = await readPrivateKey({
			armoredKey: await openCopy(payload.admins[0].encrypted_org_private_key, s.ownerContent.key)
		});
		const adminCopy = await readPrivateKey({
			armoredKey: await openCopy(payload.admins[1].encrypted_org_private_key, s.adminContent.key)
		});
		const newPublic = (await import('openpgp')).readKey({ armoredKey: payload.public_key });
		expect(ownerCopy.getFingerprint()).toBe((await newPublic).getFingerprint());
		expect(adminCopy.getFingerprint()).toBe(ownerCopy.getFingerprint());

		// Every member's Master key moved, whichever format it was escrowed in.
		expect(payload.recovery_keys.map((r) => r.user_id)).toEqual(['alice', 'bob']);
		expect(await open(payload.recovery_keys[0].org_encrypted_private_key, ownerCopy)).toBe(
			s.alice.privateKey
		);
		expect(await open(payload.recovery_keys[1].org_encrypted_private_key, ownerCopy)).toBe(
			s.bob.privateKey
		);

		// Every resource key VERSION moved, each still labelled with its own version.
		expect(payload.resource_keys.map((r) => [r.resource_id, r.version])).toEqual([
			['mbx', 1],
			['mbx', 2]
		]);
		expect(await open(payload.resource_keys[0].org_encrypted_private_key, ownerCopy)).toBe(
			s.mailbox.privateKey
		);
		expect(await open(payload.resource_keys[1].org_encrypted_private_key, ownerCopy)).toBe(
			s.mailboxV2.privateKey
		);
	});

	// The new key's only encryption subkey is ML-KEM-768 with X25519, and everything moved to
	// it has exactly one recipient packet, for that subkey. A second, classical packet would
	// leave the stored ciphertext only as strong as that one.
	it('makes a post-quantum key and wraps every row to it alone', async () => {
		const s = await scenario();
		const { enums, readMessage } = await import('openpgp');
		const { isPostQuantumKey } = await import('@faral/keys');

		const { payload } = await buildOrgRotation(s.bundle, 'Acme');
		expect(await isPostQuantumKey(payload.public_key)).toBe(true);

		const rows = [...payload.recovery_keys, ...payload.resource_keys].map(
			(r) => r.org_encrypted_private_key
		);
		expect(rows).toHaveLength(4);
		for (const row of rows) {
			const message = await readMessage({ binaryMessage: fromBase64(row) });
			const recipients = message.packets
				.filterByTag(enums.packet.publicKeyEncryptedSessionKey)
				.map((p) => (p as unknown as { publicKeyAlgorithm: number }).publicKeyAlgorithm);
			expect(recipients).toEqual([enums.publicKey.pqc_mlkem_x25519]);
		}
	});

	it("leaves nothing the departing admin's old key can open", async () => {
		const s = await scenario();

		const { payload } = await buildOrgRotation(s.bundle, 'Acme');

		const blobs = [
			...payload.recovery_keys.map((r) => r.org_encrypted_private_key),
			...payload.resource_keys.map((r) => r.org_encrypted_private_key),
			...payload.admins.map((a) => a.encrypted_org_private_key)
		];
		for (const blob of blobs) {
			await expect(open(blob, s.oldOrg.key)).rejects.toThrow();
		}
	});

	// A mailbox the old organization key vouched for stays vouched for: the rotation makes the
	// statement again with the new key. It does so only for a statement that verifies, because
	// this browser did not make the mailbox key itself.
	it('makes the statement of a vouched-for mailbox again with the new key, and of no other', async () => {
		const s = await scenario();
		const { certifyKey, verifyCertification, CERT_PURPOSE } = await import('@faral/keys/certify');
		const { readKey } = await import('openpgp');
		const b64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
		const stranger = await pair('stranger@acme.test');
		const statement = (signer: PrivateKey, key: string) =>
			certifyKey(signer, {
				owner: s.bundle.org_id,
				purpose: CERT_PURPOSE.resourceKey,
				ref: 'Support@Acme.Test',
				publicKeyArmor: key
			});

		// Version 1: a statement by the old organization key. Version 2: one by somebody else.
		s.bundle.resource_keys[0].public_key = s.mailbox.publicKey;
		s.bundle.resource_keys[0].certification = b64(
			await statement(s.oldOrg.key, s.mailbox.publicKey)
		);
		s.bundle.resource_keys[1].public_key = s.mailboxV2.publicKey;
		s.bundle.resource_keys[1].certification = b64(
			await statement(stranger.key, s.mailboxV2.publicKey)
		);

		const { payload, mailboxStatements, mailboxStatementsLost } = await buildOrgRotation(
			s.bundle,
			'Acme'
		);
		expect(mailboxStatements.map((m) => [m.resource_id, m.version])).toEqual([['mbx', 1]]);
		// The statement that is not carried over is counted: that mailbox key loses its
		// confirmation with this rotation, and the administrator is told.
		expect(mailboxStatementsLost).toEqual(['mbx']);
		const newOrgPublic = await readKey({ armoredKey: payload.public_key });
		await verifyCertification(
			new Uint8Array(Buffer.from(mailboxStatements[0].certification, 'base64')),
			newOrgPublic,
			{
				owner: s.bundle.org_id,
				purpose: CERT_PURPOSE.resourceKey,
				ref: 'support@acme.test',
				publicKeyArmor: s.mailbox.publicKey
			}
		);
		// The statements are not part of what the server replaces atomically.
		expect(JSON.stringify(payload)).not.toContain('certification');

		// A statement about another key than the version's own is not carried over either.
		s.bundle.resource_keys[1].certification = b64(
			await statement(s.oldOrg.key, s.mailbox.publicKey)
		);
		const again = await buildOrgRotation(s.bundle, 'Acme');
		expect(again.mailboxStatements).toHaveLength(1);
		expect(again.mailboxStatementsLost).toEqual(['mbx']);

		// Nothing is lost when no key version carried a statement.
		for (const blob of s.bundle.resource_keys) delete blob.certification;
		expect((await buildOrgRotation(s.bundle, 'Acme')).mailboxStatementsLost).toEqual([]);
	});

	// The new organization key opens every member's Master key, so an administrator key the
	// server substituted must stop the rotation before anything is wrapped to it.
	it('checks every remaining administrator key, and stops when one is refused', async () => {
		const s = await scenario();
		await buildOrgRotation(s.bundle, 'Acme');
		expect(trustCheck.many).toHaveBeenLastCalledWith(s.bundle.new_admins);

		trustCheck.many.mockRejectedValueOnce(
			new Error('The key served for admin@acme.test is not the one they certified')
		);
		await expect(buildOrgRotation(s.bundle, 'Acme')).rejects.toThrow('not the one they certified');
	});

	// An organization with a recovery phrase: the new key also goes to the ownership key, so
	// the phrase stays valid.
	describe('with a recovery phrase', () => {
		async function withPhrase() {
			const s = await scenario();
			const ownership = await pair('ownership+tenant-1@faral.local');
			const bundle: OrgRotationBundle = {
				...s.bundle,
				ownership: {
					public_key: ownership.publicKey,
					statement: 'c3RhdGVtZW50',
					created_by: 'owner@acme.test',
					version: 4
				}
			};
			return { ...s, bundle, ownership };
		}

		it('makes a recovery copy of the new key that names only the ownership key', async () => {
			const s = await withPhrase();
			const { isEncryptedTo } = await import('@faral/keys/post-quantum');
			const { openOrgAdminKey, ownershipKeyRecipient } = await import('@faral/keys/org-admin-key');

			const { payload } = await buildOrgRotation(s.bundle, 'Acme');

			expect(trustCheck.ownership).toHaveBeenCalledWith('tenant-1', s.bundle.ownership);
			expect(payload.ownership_copy?.ownership_key_version).toBe(4);
			const copy = fromBase64(payload.ownership_copy!.encrypted_org_private_key);
			expect(await isEncryptedTo(copy, s.ownership.publicKey)).toBe(true);
			for (const other of [s.ownerContent.publicKey, s.adminContent.publicKey, payload.public_key])
				expect(await isEncryptedTo(copy, other)).toBe(false);

			// What the phrase opens later: the NEW key, signed by the person who replaced it.
			const opened = await openOrgAdminKey({
				blob: copy,
				decryptionKey: s.ownership.key,
				orgId: 'tenant-1',
				me: ownershipKeyRecipient(s.ownership.key.getFingerprint()),
				ownMasterPublicKey: h.vault.privateKey!.toPublic(),
				makerIdentity: async (email) =>
					email === 'owner@acme.test' ? h.vault.privateKey!.toPublic() : null
			});
			expect(opened.maker).toBe('owner@acme.test');
			expect(opened.privateKeyArmor).toBe(
				await openCopy(payload.admins[0].encrypted_org_private_key, s.ownerContent.key)
			);
		});

		it('checks the ownership key before it makes a key, and makes nothing when it is refused', async () => {
			const s = await withPhrase();
			const { OwnershipKeyError } = await import('@faral/keys/trust');
			const encryptions: unknown[] = [];
			h.sabotage = (options) => {
				encryptions.push(options);
				return options;
			};
			trustCheck.ownership.mockRejectedValueOnce(new OwnershipKeyError('not the owner'));
			trustCheck.many.mockClear();

			await expect(buildOrgRotation(s.bundle, 'Acme')).rejects.toBeInstanceOf(OwnershipKeyError);
			expect(encryptions).toHaveLength(0);
			expect(trustCheck.many).not.toHaveBeenCalled();
		});

		it('stops when the recovery copy does not name the ownership key alone', async () => {
			const s = await withPhrase();
			const { readKey } = await import('openpgp');
			const stranger = await readKey({ armoredKey: (await pair('x@acme.test')).publicKey });
			const ownershipID = s.ownership.key.getKeys()[1].getKeyID();
			// The copy for the ownership key goes to a second key as well.
			h.sabotage = (options) => {
				const keys = [options.encryptionKeys].flat();
				const forOwnership = keys.some((k: PrivateKey) =>
					k.getKeys().some((sub) => sub.getKeyID().equals(ownershipID))
				);
				return forOwnership ? { ...options, encryptionKeys: [...keys, stranger] } : options;
			};
			await expect(buildOrgRotation(s.bundle, 'Acme')).rejects.toThrow(
				'could not be checked, so nothing was changed'
			);
		});
	});

	it('sends no recovery copy, and no field for one, for an organization without a phrase', async () => {
		const s = await scenario();
		for (const ownership of [undefined, null]) {
			const { payload } = await buildOrgRotation({ ...s.bundle, ownership }, 'Acme');
			expect(Object.keys(payload).sort()).toEqual([
				'admins',
				'public_key',
				'recovery_keys',
				'resource_keys',
				'rotation_count'
			]);
			expect(JSON.stringify(payload)).not.toContain('ownership');
		}
		expect(trustCheck.ownership).not.toHaveBeenCalled();
	});

	it('refuses to build a rotation that leaves nobody holding the key', async () => {
		const s = await scenario();

		await expect(buildOrgRotation({ ...s.bundle, new_admins: [] }, 'Acme')).rejects.toThrow(
			'at least one administrator'
		);
		// Refused before any key material was fetched or opened.
		expect(h.get).not.toHaveBeenCalled();
	});

	it('fails the whole rotation when one blob cannot be moved, instead of dropping it', async () => {
		const s = await scenario();
		const stranger = await pair('stranger@acme.test');
		s.bundle.recovery_keys.push({
			user_id: 'carol',
			org_encrypted_private_key: await wrapBinary(stranger.publicKey, 'not under the org key')
		});

		await expect(buildOrgRotation(s.bundle, 'Acme')).rejects.toThrow();
	});

	// Proof before commit. A rotation deletes the old copies, so a new copy that does not open
	// is a member, a mailbox or the whole organization key lost. Each case below plants the
	// defect and expects that nothing is returned to send.
	describe('proof before commit', () => {
		const stopped = 'could not be checked, so nothing was changed';
		afterEach(() => {
			h.sabotage = null;
		});

		it('stops when this administrator cannot open their own new copy', async () => {
			const s = await scenario();
			// The server names another key for this administrator than the Content key in hand.
			s.bundle.new_admins[0].wrapping_public_key = s.adminContent.publicKey;
			await expect(buildOrgRotation(s.bundle, 'Acme')).rejects.toThrow(stopped);
		});

		it('stops when the administrator who replaces the key would get no copy', async () => {
			const s = await scenario();
			s.bundle.new_admins = s.bundle.new_admins.filter((a) => a.email !== 'owner@acme.test');
			await expect(buildOrgRotation(s.bundle, 'Acme')).rejects.toThrow(stopped);
		});

		it('stops when a copy for another administrator is encrypted to another key', async () => {
			const s = await scenario();
			const { readKey } = await import('openpgp');
			const stranger = await readKey({ armoredKey: (await pair('stranger@acme.test')).publicKey });
			h.sabotage = (o) =>
				[o.encryptionKeys]
					.flat()
					.some((k: any) => k.getUserIDs().join().includes('admin+content@acme.test'))
					? { ...o, encryptionKeys: stranger }
					: o;
			await expect(buildOrgRotation(s.bundle, 'Acme')).rejects.toThrow(stopped);
		});

		it('stops when a member’s recovery copy or a mailbox key copy does not open with the new key', async () => {
			const s = await scenario();
			const { readKey } = await import('openpgp');
			const stranger = await readKey({ armoredKey: (await pair('stranger@acme.test')).publicKey });
			// Every copy that is not signed is a recovery copy or a resource copy to the new key.
			h.sabotage = (o) => (o.signingKeys ? o : { ...o, encryptionKeys: stranger });
			await expect(buildOrgRotation(s.bundle, 'Acme')).rejects.toThrow(stopped);
		});

		it('stops the first key of an organization when the owner’s copy or the escrow copy does not open', async () => {
			const owner = await pair('owner@acme.test');
			h.vault.privateKey = owner.key;
			h.vault.ensureContentKey.mockResolvedValue((await pair('content+owner@acme.test')).key);
			const { readKey } = await import('openpgp');
			const stranger = await readKey({ armoredKey: (await pair('stranger@acme.test')).publicKey });
			h.sabotage = (o) => (o.signingKeys ? { ...o, encryptionKeys: stranger } : o);
			await expect(buildInitialOrgKey('tenant-1', 'Acme')).rejects.toThrow(stopped);
			h.sabotage = (o) => (o.signingKeys ? o : { ...o, encryptionKeys: stranger });
			await expect(buildInitialOrgKey('tenant-1', 'Acme')).rejects.toThrow(stopped);
			h.sabotage = null;
			await expect(buildInitialOrgKey('tenant-1', 'Acme')).resolves.toMatchObject({
				public_key: expect.stringContaining('PUBLIC KEY')
			});
		});
	});
});

describe('departingKeyHolders', () => {
	const bundle = (holders: string[], keeping: string[]): OrgRotationBundle => ({
		org_id: 't',
		public_key: '',
		rotation_count: 0,
		current_admins: holders.map((user_id) => ({
			user_id,
			encrypted_org_private_key: '',
			wrapping_key_type: 'content'
		})),
		recovery_keys: [],
		resource_keys: [],
		new_admins: keeping.map((email) => ({
			user_id: email,
			email,
			role: 'org_admin',
			wrapping_public_key: ''
		}))
	});

	it('names the holders who will not receive the new key', () => {
		expect(
			departingKeyHolders(bundle(['owner@acme.test', 'gone@acme.test'], ['owner@acme.test']))
		).toEqual(['gone@acme.test']);
	});

	it('matches addresses case-insensitively, so nobody is reported as leaving by mistake', () => {
		expect(departingKeyHolders(bundle(['Owner@Acme.test'], ['owner@ACME.test']))).toEqual([]);
	});
});

describe('buildInitialOrgKey', () => {
	// The owner's copy is encrypted to their Content key, as every administrator's copy is. An
	// account is opened with its root secret, so the escrow copy holds the root with the
	// Master key: the Master key alone would leave the owner unrecoverable.
	it('gives the owner a copy of the new org key and escrows their Master key and root to it', async () => {
		const owner = await pair('owner@acme.test');
		const ownerContent = await pair('content+owner@acme.test');
		h.vault.privateKey = owner.key;
		h.vault.ensureContentKey.mockResolvedValue(ownerContent.key);
		const { readKey, readPrivateKey } = await import('openpgp');
		const { decodeVaultPayload } = await import('@faral/keys/account');
		const { isFaralOnlyKey } = await import('@faral/keys/post-quantum');

		const result = await buildInitialOrgKey('tenant-1', 'Acme');

		const orgPublic = await readKey({ armoredKey: result.public_key });
		expect(orgPublic.getUserIDs()[0]).toContain('org+tenant-1@faral.local');
		expect(await isFaralOnlyKey(result.public_key)).toBe(true);
		const orgPrivate = await readPrivateKey({
			armoredKey: await openCopy(result.encrypted_org_private_key, ownerContent.key)
		});
		expect(orgPrivate.getFingerprint()).toBe(orgPublic.getFingerprint());
		// The Master key does not open the owner's copy: it signs it.
		await expect(open(result.encrypted_org_private_key, owner.key)).rejects.toThrow();
		// The escrow copy opens with the org key.
		const escrow = decodeVaultPayload(await open(result.org_encrypted_private_key, orgPrivate));
		expect(escrow.format).toBe(2);
		expect(escrow.root).toEqual(new Uint8Array(32).fill(7));
		expect((await readPrivateKey({ armoredKey: escrow.masterArmor })).getFingerprint()).toBe(
			owner.key.getFingerprint()
		);
	});

	it('requires an unlocked vault', async () => {
		await expect(buildInitialOrgKey('tenant-1', 'Acme')).rejects.toThrow('Unlock your keys');
	});
});

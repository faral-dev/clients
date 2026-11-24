import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	authFetch: vi.fn(),
	fetchOrgPublicKey: vi.fn(),
	privateKey: null as unknown,
	rootSecret: null as Uint8Array | null,
	// The check of the organization key against administrators' certifications
	// (key-trust.ts, which has its own tests). By default an administrator has certified it; a
	// key nobody certified is refused there, with a KeyTrustError.
	checkOrgKey: vi.fn(),
	KeyTrustError: class KeyTrustError extends Error {
		constructor(
			public email: string,
			message: string
		) {
			super(message);
			this.name = 'KeyTrustError';
		}
	}
}));

vi.mock('$lib/api/client.js', () => ({ authFetch: h.authFetch }));
vi.mock('./client.js', () => ({ fetchOrgPublicKey: h.fetchOrgPublicKey }));
vi.mock('./key-trust.js', () => ({ checkOrgKey: h.checkOrgKey, KeyTrustError: h.KeyTrustError }));
// The pin of a confirmed organization key goes through the trust store; here, a plain map.
vi.mock('./trust-store.js', () => ({
	trustStoreReady: async () => {},
	trustStorage: () => (globalThis as any).localStorage
}));
vi.mock('$lib/vault/vault.svelte.js', () => ({
	vault: {
		get privateKey() {
			return h.privateKey;
		},
		get rootSecret() {
			return h.rootSecret;
		}
	}
}));

import { escrowMasterKey, findPendingEscrow, formatFingerprint } from './org-escrow.js';
import { generateOrgKeyPair } from '@faral/keys/keygen';
import { testAccount, type TestAccount } from '$lib/testing/account.js';

// The member: a Master key of the post-quantum kind and the account's root secret.
let member: TestAccount;
beforeAll(async () => {
	member = await testAccount('member@faralmail.com', 'Member');
});

// A minimal localStorage: the pin of a confirmed organization key lives there.
const store = new Map<string, string>();
vi.stubGlobal('localStorage', {
	getItem: (k: string) => store.get(k) ?? null,
	setItem: (k: string, v: string) => void store.set(k, v),
	removeItem: (k: string) => void store.delete(k)
});

const ORG = { tenantId: 'org-1', tenantType: 'organization' };

function okJson(body: unknown) {
	return { ok: true, json: async () => body };
}

beforeEach(async () => {
	vi.clearAllMocks();
	h.checkOrgKey.mockReset().mockResolvedValue({ status: 'certified', by: ['owner@acme.test'] });
	store.clear();
	h.rootSecret = member.root;
	h.privateKey = member.master.priv;
});

/** An organization key, of the kind an organization key is. */
async function orgKey() {
	const org = await generateOrgKeyPair('Org', 'org@faral.local');
	return {
		publicKey: org.publicKeyArmor,
		privateKey: org.privateKeyArmor,
		fingerprint: org.fingerprint
	};
}

/** The server: this member has no row, and the organization has `publicKey`. */
function serveOrgKey(publicKey: string) {
	h.fetchOrgPublicKey.mockRejectedValue(new Error('404'));
	h.authFetch.mockImplementation(async (url: string) => {
		if (url === '/api/org/public-key') return okJson({ public_key_armor: publicKey });
		return { ok: true, json: async () => ({ status: 'escrowed' }) };
	});
}

const posted = () => h.authFetch.mock.calls.find((c) => c[0] === '/api/org/escrow-my-key');

describe('finding a pending escrow', () => {
	it('finds nothing for a personal tenant', async () => {
		await expect(
			findPendingEscrow({ tenantId: 'p-1', tenantType: 'personal' })
		).resolves.toBeNull();
		expect(h.authFetch).not.toHaveBeenCalled();
	});

	it('finds nothing when the vault is locked', async () => {
		h.privateKey = null;
		h.rootSecret = null;
		await expect(findPendingEscrow(ORG)).resolves.toBeNull();
		expect(h.authFetch).not.toHaveBeenCalled();
	});

	// A 200 from the member-facing route means this member already holds a key row.
	it('finds nothing when the member is already escrowed', async () => {
		h.fetchOrgPublicKey.mockResolvedValue({ public_key_armor: 'ORG-PUB' });
		await expect(findPendingEscrow(ORG)).resolves.toBeNull();
		expect(h.authFetch).not.toHaveBeenCalled();
	});

	it('finds nothing when the organization has no key at all', async () => {
		h.fetchOrgPublicKey.mockRejectedValue(new Error('404'));
		h.authFetch.mockResolvedValue({ ok: false });
		await expect(findPendingEscrow(ORG)).resolves.toBeNull();
		expect(h.authFetch).toHaveBeenCalledTimes(1);
		expect(h.authFetch.mock.calls[0][0]).toBe('/api/org/public-key');
	});

	// The case this exists for: the org has a key, this member joined before it was created.
	it('reports the organization key and its fingerprint, and uploads nothing', async () => {
		const org = await orgKey();
		serveOrgKey(org.publicKey);

		const pending = await findPendingEscrow(ORG);
		expect(pending).toEqual({
			tenantId: 'org-1',
			orgPublicKeyArmor: org.publicKey,
			fingerprint: org.fingerprint,
			certifiedBy: ['owner@acme.test']
		});
		expect(h.checkOrgKey).toHaveBeenCalledWith('org-1', org.publicKey);
		expect(posted(), 'finding is not escrowing').toBeUndefined();
	});

	// The server decides both "this is an organization" and "this is its key". Whatever it
	// says, nothing leaves the browser until the user has confirmed.
	it('uploads nothing when the server claims a personal account is in an organization', async () => {
		const attacker = await orgKey();
		serveOrgKey(attacker.publicKey);

		const pending = await findPendingEscrow({ tenantId: 'p-1', tenantType: 'family' });
		expect(pending?.fingerprint).toBe(attacker.fingerprint);
		expect(posted()).toBeUndefined();
	});

	it('never throws when the server is unreachable', async () => {
		h.fetchOrgPublicKey.mockRejectedValue(new Error('down'));
		h.authFetch.mockRejectedValue(new Error('down'));
		await expect(findPendingEscrow(ORG)).resolves.toBeNull();
	});

	it('finds nothing when the served key is not a key', async () => {
		serveOrgKey('not a key');
		await expect(findPendingEscrow(ORG)).resolves.toBeNull();
	});
});

describe('escrowing after confirmation', () => {
	// What recovery needs is the Master key and the root secret, wrapped to the ORG key: a
	// blob only the organization key can open.
	it('wraps the Master key and the root secret to the confirmed organization key and remembers that key', async () => {
		const org = await orgKey();
		serveOrgKey(org.publicKey);
		await expect(escrowMasterKey((await findPendingEscrow(ORG))!)).resolves.toBe(true);
		expect(store.get('faral:org-key-pin:org-1')).toBe(org.fingerprint);

		const { readMessage, decrypt, readPrivateKey } = await import('openpgp');
		const { decodeVaultPayload } = await import('@faral/keys/account');
		const bin = Uint8Array.from(
			atob(JSON.parse(posted()![1].body).org_encrypted_private_key),
			(c) => c.charCodeAt(0)
		);
		const result = await decrypt({
			message: await readMessage({ binaryMessage: bin }),
			decryptionKeys: await readPrivateKey({ armoredKey: org.privateKey })
		});
		const keys = decodeVaultPayload(result.data as string);
		expect(keys.format).toBe(2);
		expect(keys.root).toEqual(member.root);
		expect(keys.masterArmor).toContain('BEGIN PGP PRIVATE KEY BLOCK');
	});

	it('escrows nothing while the vault is locked', async () => {
		const org = await orgKey();
		serveOrgKey(org.publicKey);
		const pending = (await findPendingEscrow(ORG))!;
		h.privateKey = null;
		h.rootSecret = null;
		await expect(escrowMasterKey(pending)).resolves.toBe(false);
		expect(posted()).toBeUndefined();
	});

	it('encrypts to the key that was shown, not to one fetched afterwards', async () => {
		const org = await orgKey();
		const swapped = await orgKey();
		serveOrgKey(org.publicKey);
		const pending = (await findPendingEscrow(ORG))!;
		serveOrgKey(swapped.publicKey);

		await expect(escrowMasterKey(pending)).resolves.toBe(true);
		expect(h.authFetch.mock.calls.filter((c) => c[0] === '/api/org/public-key')).toHaveLength(1);
		expect(store.get('faral:org-key-pin:org-1')).toBe(org.fingerprint);
	});

	// The organization key is the one a member's Master key is encrypted to. Administrators
	// vouch for it; a key that fails that check is reported and never escrowed to.
	it('names the administrators who certified the key', async () => {
		const org = await orgKey();
		serveOrgKey(org.publicKey);
		h.checkOrgKey.mockResolvedValue({ status: 'certified', by: ['owner@acme.test'] });
		expect((await findPendingEscrow(ORG))?.certifiedBy).toEqual(['owner@acme.test']);
	});

	it('reports a key that failed the check, and does not escrow to it', async () => {
		const org = await orgKey();
		serveOrgKey(org.publicKey);
		h.checkOrgKey.mockRejectedValue(
			new h.KeyTrustError(
				'org-1',
				'The organization key that was served is not one an administrator you know has certified.'
			)
		);
		const pending = await findPendingEscrow(ORG);
		expect(pending?.refused).toContain('not one an administrator you know has certified');
		expect(pending?.certifiedBy).toEqual([]);

		await expect(escrowMasterKey(pending!)).resolves.toBe(false);
		expect(posted()).toBeUndefined();
		expect(store.get('faral:org-key-pin:org-1')).toBeUndefined();
	});

	it('treats a check that could not run as a refusal', async () => {
		const org = await orgKey();
		serveOrgKey(org.publicKey);
		h.checkOrgKey.mockRejectedValue(new Error('500'));
		expect((await findPendingEscrow(ORG))?.refused).toContain('could not be checked');
	});

	it('refuses a pending escrow whose key does not match its fingerprint', async () => {
		const org = await orgKey();
		const other = await orgKey();
		await expect(
			escrowMasterKey({
				tenantId: 'org-1',
				orgPublicKeyArmor: other.publicKey,
				fingerprint: org.fingerprint,
				certifiedBy: []
			})
		).resolves.toBe(false);
		expect(posted()).toBeUndefined();
	});

	it('does not remember a key when the upload fails', async () => {
		const org = await orgKey();
		serveOrgKey(org.publicKey);
		const pending = (await findPendingEscrow(ORG))!;
		h.authFetch.mockResolvedValue({ ok: false });

		await expect(escrowMasterKey(pending)).resolves.toBe(false);
		expect(store.has('faral:org-key-pin:org-1')).toBe(false);
	});

	it('reports a different key for an organization whose key was confirmed before', async () => {
		const org = await orgKey();
		serveOrgKey(org.publicKey);
		await escrowMasterKey((await findPendingEscrow(ORG))!);

		const other = await orgKey();
		serveOrgKey(other.publicKey);
		const pending = await findPendingEscrow(ORG);
		expect(pending?.fingerprint).toBe(other.fingerprint);
		expect(pending?.changedFrom).toBe(org.fingerprint);
	});
});

describe('formatFingerprint', () => {
	it('groups a fingerprint in fours', () => {
		expect(formatFingerprint('abcd1234ef567890')).toBe('ABCD 1234 EF56 7890');
		expect(formatFingerprint('ABC')).toBe('ABC');
	});
});

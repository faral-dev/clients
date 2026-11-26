import { beforeEach, expect, it, vi } from 'vitest';

// Making the phrase in the owner's browser: the order of the steps, and what stops them. The
// kit and its proof are stand-ins here; @faral/keys tests them with real keys.

const h = vi.hoisted(() => ({
	vault: { privateKey: null as null | { toPublic: () => string } },
	getOrgKeyStatus: vi.fn(),
	loadOrgPrivateKey: vi.fn(),
	makeOwnershipKit: vi.fn(),
	proveOwnershipKit: vi.fn(),
	deriveOwnershipProof: vi.fn(),
	isOwnershipPhrase: vi.fn()
}));
vi.mock('./vault.svelte.js', () => ({ vault: h.vault }));
vi.mock('$lib/api/org-key.js', () => ({ getOrgKeyStatus: h.getOrgKeyStatus }));
vi.mock('./org-rotation.js', () => ({ loadOrgPrivateKey: h.loadOrgPrivateKey }));
vi.mock('@faral/keys/ownership', () => ({
	makeOwnershipKit: h.makeOwnershipKit,
	deriveOwnershipProof: h.deriveOwnershipProof,
	isOwnershipPhrase: h.isOwnershipPhrase
}));
vi.mock('@faral/keys/prove', () => ({ proveOwnershipKit: h.proveOwnershipKit }));

import { buildOwnershipKit, isPhrase, KeysLockedError, phraseProof } from './org-ownership.js';

const master = { toPublic: () => 'MASTER-PUB' };
const kit = { phrase: 'twenty four words', upload: { public_key: 'OWNERSHIP-PUB' } };

beforeEach(() => {
	vi.resetAllMocks();
	h.vault.privateKey = master;
	h.getOrgKeyStatus.mockResolvedValue({ has_org_key: true, rotation_count: 4 });
	h.loadOrgPrivateKey.mockResolvedValue({ armor: () => 'ORG-PRIVATE' });
	h.makeOwnershipKit.mockResolvedValue(kit);
	h.proveOwnershipKit.mockResolvedValue(undefined);
});

it('makes the kit from the unlocked keys and proves it before it gives it back', async () => {
	const made = await buildOwnershipKit('org-1', 'acme', 'owner@acme.test');
	expect(made).toBe(kit);
	expect(h.loadOrgPrivateKey).toHaveBeenCalledWith('org-1');
	expect(h.makeOwnershipKit).toHaveBeenCalledWith({
		orgId: 'org-1',
		orgName: 'acme',
		ownerEmail: 'owner@acme.test',
		ownerMasterKey: master,
		orgPrivateKeyArmor: 'ORG-PRIVATE',
		// The version of the organization key that the copy is for.
		orgKeyVersion: 4
	});
	// The proof gets exactly what will be uploaded, the phrase, and the key in hand.
	expect(h.proveOwnershipKit).toHaveBeenCalledWith({
		phrase: 'twenty four words',
		upload: kit.upload,
		orgId: 'org-1',
		ownerEmail: 'owner@acme.test',
		ownerMasterPublicKey: 'MASTER-PUB',
		orgPrivateKeyArmor: 'ORG-PRIVATE'
	});
	expect(h.makeOwnershipKit.mock.invocationCallOrder[0]).toBeLessThan(
		h.proveOwnershipKit.mock.invocationCallOrder[0]
	);
});

it('names version 0 for an organization key that was never replaced', async () => {
	h.getOrgKeyStatus.mockResolvedValue({ has_org_key: true });
	await buildOwnershipKit('org-1', 'acme', 'owner@acme.test');
	expect(h.makeOwnershipKit.mock.calls[0][0].orgKeyVersion).toBe(0);
});

it('gives no kit when the proof fails', async () => {
	h.proveOwnershipKit.mockRejectedValue(new Error('could not be checked'));
	await expect(buildOwnershipKit('org-1', 'acme', 'owner@acme.test')).rejects.toThrow(
		'could not be checked'
	);
});

it('makes nothing with locked keys, or for an organization without a key', async () => {
	h.vault.privateKey = null;
	await expect(buildOwnershipKit('org-1', 'acme', 'owner@acme.test')).rejects.toBeInstanceOf(
		KeysLockedError
	);
	expect(h.getOrgKeyStatus).not.toHaveBeenCalled();

	h.vault.privateKey = master;
	h.getOrgKeyStatus.mockResolvedValue({ has_org_key: false });
	await expect(buildOwnershipKit('org-1', 'acme', 'owner@acme.test')).rejects.toThrow('has no key');
	expect(h.loadOrgPrivateKey).not.toHaveBeenCalled();
	expect(h.makeOwnershipKit).not.toHaveBeenCalled();
});

it('derives the proof of a typed phrase from the stored salt and parameters', async () => {
	h.deriveOwnershipProof.mockResolvedValue('PROOF');
	const params = { time: 3, mem: 65536, parallelism: 1 };
	expect(await phraseProof('typed words', { salt: 'SALT', params })).toBe('PROOF');
	expect(h.deriveOwnershipProof).toHaveBeenCalledWith('typed words', 'SALT', params);

	// An administrator's status has no salt: there is nothing to derive a proof from.
	await expect(phraseProof('typed words', {})).rejects.toThrow('cannot be tested');
	await expect(phraseProof('typed words', { salt: 'SALT' })).rejects.toThrow('cannot be tested');

	h.isOwnershipPhrase.mockReturnValueOnce(true).mockReturnValueOnce(false);
	expect(isPhrase('a phrase')).toBe(true);
	expect(isPhrase('not one')).toBe(false);
});

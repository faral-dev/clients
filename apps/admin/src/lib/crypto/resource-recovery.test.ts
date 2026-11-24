import { describe, expect, it, vi } from 'vitest';
// Member keys are checked against published identities before a wrap (key-trust.ts). These
// tests are about the wraps; the check is a stand-in here and has its own tests.
const trustCheck = vi.hoisted(() => ({
	one: vi.fn(async () => {}),
	many: vi.fn(async () => {}),
	org: vi.fn(async () => {})
}));
vi.mock('./key-trust.js', () => ({
	checkPeerWrappingKey: trustCheck.one,
	checkWrappingTargets: trustCheck.many,
	checkOrgKey: trustCheck.org
}));

/**
 * Recovering a shared resource key from the organization escrow.
 *
 * Every key version is wrapped twice — once per member, once to the organization public key — so
 * an organization is never locked out of a mailbox nobody is assigned to. This is the path that
 * reads the second copy.
 *
 * It is tested as a real round trip because the first attempt failed on exactly the detail a
 * mocked test would have skipped: the blob is base64 of a **binary** PGP message, and reading it
 * as armored text fails with "Misformed armored text".
 */

const h = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), loadOrgPrivateKey: vi.fn() }));
vi.mock('$lib/api.js', () => ({ api: { get: h.get, post: h.post } }));
vi.mock('./vault.svelte.js', () => ({ vault: {}, kmsPaths: { orgAdminKey: (id: string) => id } }));
vi.mock('./org-rotation.js', () => ({ loadOrgPrivateKey: h.loadOrgPrivateKey }));

import { allowOlderMessages } from './resource-crypto.js';

// Keys of the kinds the roles have: the organization key is a version 6 post-quantum key; a
// Mail key and a mailbox key have a classical and an ML-KEM subkey.
const shaped = (k: { publicKeyArmor: string; privateKeyArmor: string }) => ({
	publicKey: k.publicKeyArmor,
	privateKey: k.privateKeyArmor
});
const orgPair = async () =>
	shaped(await (await import('@faral/keys/keygen')).generateOrgKeyPair('Org', 'org@faral.local'));
const mailPair = async (email: string) =>
	shaped(await (await import('@faral/keys/post-quantum')).generateMailKeyPair('Test', email));

describe('allowOlderMessages', () => {
	it('recovers v1 from org escrow and grants only that version to the member Mail key', async () => {
		const { readPrivateKey, readMessage, decrypt } = await import('openpgp');
		const org = await orgPair();
		const mail = await mailPair('mail@example.com');
		const old = await mailPair('old@example.com');
		const { wrapForMember } = await import('./resource-crypto.js');
		const escrow = await wrapForMember(old.privateKey, {
			email: 'member@acme.test',
			wrapping_public_key: org.publicKey
		});
		h.post.mockReset();
		h.get.mockImplementation(async (path: string) =>
			path.includes('candidates')
				? {
						wrapping_key_type: 'mail',
						members: [{ user_id: 'member', wrapping_public_key: mail.publicKey }]
					}
				: {
						current_key_version: 2,
						versions: [
							{ version: 2, org_encrypted_private_key: 'not-read' },
							{ version: 1, org_encrypted_private_key: escrow }
						]
					}
		);
		h.loadOrgPrivateKey.mockResolvedValue(await readPrivateKey({ armoredKey: org.privateKey }));
		expect(await allowOlderMessages('resource', 'member', 'tenant')).toBe(1);
		expect(h.get).toHaveBeenCalledWith('/admin/shared-resources/candidates?type=mailbox');
		expect(h.post).toHaveBeenCalledTimes(1);
		const [path, body] = h.post.mock.calls[0];
		expect(path).toBe('/admin/shared-resources/resource/members/member/history');
		expect(body.key_version).toBe(1);
		const opened = await decrypt({
			message: await readMessage({
				binaryMessage: Uint8Array.from(atob(body.encrypted_private_key), (c) => c.charCodeAt(0))
			}),
			decryptionKeys: await readPrivateKey({ armoredKey: mail.privateKey }),
			format: 'utf8'
		});
		expect(opened.data).toBe(old.privateKey);
	});
	it('does not grant anything when the member has no Mail key', async () => {
		h.post.mockReset();
		h.get.mockResolvedValue({ wrapping_key_type: 'mail', members: [] });
		await expect(allowOlderMessages('r', 'u', 't')).rejects.toThrow('no Mail key');
		expect(h.post).not.toHaveBeenCalled();
	});
	it('does not unlock or write when no historical versions exist', async () => {
		h.post.mockReset();
		h.loadOrgPrivateKey.mockReset();
		h.get.mockImplementation(async (p: string) =>
			p.includes('candidates')
				? { wrapping_key_type: 'mail', members: [{ user_id: 'u', wrapping_public_key: 'unused' }] }
				: { current_key_version: 1, versions: [] }
		);
		expect(await allowOlderMessages('r', 'u', 't')).toBe(0);
		expect(h.post).not.toHaveBeenCalled();
		expect(h.loadOrgPrivateKey).not.toHaveBeenCalled();
	});
});

import { beforeEach, describe, expect, it, vi } from 'vitest';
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
import type { PrivateKey } from 'openpgp';

// Key generation touches neither the API client nor the vault, which is the point — creating and
// rotating a key work with the vault locked, against public keys the server supplies.
const h = vi.hoisted(() => ({
	get: vi.fn(),
	ensureMailKey: vi.fn(),
	ensureContentKey: vi.fn(),
	loadOrgPrivateKey: vi.fn()
}));
vi.mock('$lib/api.js', () => ({ api: { get: h.get } }));
vi.mock('./vault.svelte.js', () => ({
	vault: { ensureMailKey: h.ensureMailKey, ensureContentKey: h.ensureContentKey }
}));
vi.mock('./org-rotation.js', () => ({ loadOrgPrivateKey: h.loadOrgPrivateKey }));

import { createResourceKeyMaterial, wrappingKeyTypeFor } from './resource-crypto.js';
import { generateOrgKeyPair } from '@faral/keys/keygen';
import { generateMailKeyPair, generatePostQuantumKeyPair } from '@faral/keys/post-quantum';

beforeEach(() => {
	for (const fn of Object.values(h)) fn.mockReset();
});

/**
 * A shared mailbox's key has to be usable by the people writing to it.
 *
 * WKD binds a key to an address through its User ID: a client that fetches a key whose UIDs do not
 * include the address it asked for must reject it. Every shared resource key was minted with a
 * synthetic `resource+<uuid>@faral.local` UID, so faral served a perfectly valid Ed25519 key that
 * no sender could use — GnuPG answered "no valid user IDs", and Proton silently sent in the clear.
 *
 * This file exists because the broken generator had no tests at all: the only tests were on a copy
 * of it in the web app, which stopped being the live one when resource creation moved to the admin
 * portal.
 */

/** An org key to escrow the resource key to; the test does not care what it unwraps. */
async function orgPublicKey(): Promise<string> {
	return (await generateOrgKeyPair('Org', 'org@faral.local')).publicKeyArmor;
}

/** The addresses a key claims, as a sender's client reads them. */
async function userIDs(armoredPublicKey: string): Promise<string[]> {
	const { readKey } = await import('openpgp');
	const key = await readKey({ armoredKey: armoredPublicKey });
	return key.getUserIDs();
}

describe('createResourceKeyMaterial user IDs', () => {
	it('binds a mailbox key to the mailbox address', async () => {
		const material = await createResourceKeyMaterial(
			'Hello',
			await orgPublicKey(),
			[],
			{},
			'hello@faral.io'
		);

		const ids = await userIDs(material.public_key);
		expect(ids).toHaveLength(1);
		expect(ids[0]).toContain('hello@faral.io');
		expect(ids[0]).toContain('Hello');
		// The symptom, stated directly: a lookup for hello@faral.io would otherwise find a key
		// claiming to be somebody else entirely.
		expect(ids[0]).not.toContain('faral.local');
	});

	// A calendar's key is never published: it takes ML-KEM only. A mailbox's key is published
	// for outside senders, who need the classical subkey: it has both.
	it('makes a calendar key ML-KEM only and a mailbox key with both subkeys', async () => {
		const { hasPostQuantumSubkey, isPostQuantumKey } = await import('@faral/keys/post-quantum');
		const org = await orgPublicKey();
		const calendar = await createResourceKeyMaterial('Team calendar', org, []);
		expect(await isPostQuantumKey(calendar.public_key)).toBe(true);
		const mailbox = await createResourceKeyMaterial('Support', org, [], {}, 'support@acme.test');
		expect(await hasPostQuantumSubkey(mailbox.public_key)).toBe(true);
		expect(await isPostQuantumKey(mailbox.public_key)).toBe(false);
		// The private key the members get has both subkeys too, and still names the address.
		expect(await hasPostQuantumSubkey(mailbox.privateKeyArmor)).toBe(true);
		expect((await userIDs(mailbox.public_key))[0]).toContain('support@acme.test');
	});

	it('still gives an addressless resource a unique identity', async () => {
		// Calendars and drives have no address. Nothing looks them up by one, but a User ID is
		// still required and still has to be unique per key.
		const org = await orgPublicKey();
		const a = await createResourceKeyMaterial('Team calendar', org, []);
		const b = await createResourceKeyMaterial('Team calendar', org, []);

		const [idA] = await userIDs(a.public_key);
		const [idB] = await userIDs(b.public_key);
		expect(idA).toContain('@faral.local');
		expect(idA).not.toEqual(idB);
	});

	it('carries the address through a rotation', async () => {
		// Rotation mints a fresh key. Dropping the address here would re-break discovery for a
		// mailbox that was working — which is what a group membership change used to do.
		const material = await createResourceKeyMaterial(
			'Hello',
			await orgPublicKey(),
			[],
			{},
			'hello@faral.io'
		);
		const ids = await userIDs(material.public_key);
		expect(ids[0]).toContain('hello@faral.io');
	});
});

type Pair = { publicKey: string; privateKey: string; key: PrivateKey };

async function parsed(k: { publicKeyArmor: string; privateKeyArmor: string }): Promise<Pair> {
	const { readPrivateKey } = await import('openpgp');
	return {
		publicKey: k.publicKeyArmor,
		privateKey: k.privateKeyArmor,
		key: await readPrivateKey({ armoredKey: k.privateKeyArmor })
	};
}
/** A key of the kind a Mail key or a mailbox key is: a classical and an ML-KEM subkey. */
const pair = async (email: string) => parsed(await generateMailKeyPair('Test', email));
/** A key of the kind an organization, Content or calendar key is: version 6, post-quantum. */
const pqPair = async (email: string) => parsed(await generatePostQuantumKeyPair('Test', email));

/** Open a base64 binary blob, as the member's browser does. */
async function open(blob: string, key: PrivateKey): Promise<string> {
	const { decrypt, readMessage } = await import('openpgp');
	const { data } = await decrypt({
		message: await readMessage({
			binaryMessage: Uint8Array.from(atob(blob), (c) => c.charCodeAt(0))
		}),
		decryptionKeys: key,
		format: 'utf8'
	});
	return data as string;
}

describe('createResourceKeyMaterial wrapping', () => {
	it('wraps one copy per member and one to the org, each opening only with its own key', async () => {
		const org = await pqPair('org@acme.test');
		const alice = await pair('alice@acme.test');
		const bob = await pair('bob@acme.test');

		const material = await createResourceKeyMaterial(
			'Support',
			org.publicKey,
			[
				{ user_id: 'u-alice', email: 'alice@acme.test', wrapping_public_key: alice.publicKey },
				{ user_id: 'u-bob', email: 'bob@acme.test', wrapping_public_key: bob.publicKey }
			],
			{ 'u-alice': ['read', 'send'] },
			'support@acme.test'
		);

		expect(await open(material.org_encrypted_private_key, org.key)).toBe(material.privateKeyArmor);
		expect(material.members.map((m) => m.user_id)).toEqual(['u-alice', 'u-bob']);
		expect(await open(material.members[0].encrypted_private_key, alice.key)).toBe(
			material.privateKeyArmor
		);
		expect(await open(material.members[1].encrypted_private_key, bob.key)).toBe(
			material.privateKeyArmor
		);
		// Alice's copy is hers alone.
		await expect(open(material.members[0].encrypted_private_key, bob.key)).rejects.toThrow();
		// Permissions travel with the member they were set for, and nobody else.
		expect(material.members[0].permissions).toEqual(['read', 'send']);
		expect(material.members[1].permissions).toBeUndefined();

		// The private key that was wrapped is the one matching the published public key.
		const { readKey, readPrivateKey } = await import('openpgp');
		const pub = await readKey({ armoredKey: material.public_key });
		const priv = await readPrivateKey({ armoredKey: material.privateKeyArmor });
		expect(priv.getFingerprint()).toBe(pub.getFingerprint());
	});

	it('refuses to mint a key with no org key to escrow it to', async () => {
		// Without the escrow copy a memberless resource could never be opened again.
		await expect(createResourceKeyMaterial('Support', '', [])).rejects.toThrow('no key to escrow');
	});
});

describe('wrappingKeyTypeFor', () => {
	it('wraps a mailbox to the Mail key and everything else to the Content key', () => {
		expect(wrappingKeyTypeFor('mailbox')).toBe('mail');
		expect(wrappingKeyTypeFor('calendar')).toBe('content');
		expect(wrappingKeyTypeFor('drive')).toBe('content');
	});
});

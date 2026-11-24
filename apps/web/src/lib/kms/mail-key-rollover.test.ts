import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';

// Replacing the account's Mail keys by new ones. Real keys, real wraps and real statements;
// the key service, the API and the vault are stand-ins.

const h = vi.hoisted(() => ({
	root: null as Uint8Array | null,
	master: null as unknown,
	content: null as unknown,
	// What loading the Content key gives; a test sets it to load the key on first use.
	loadContent: null as (() => Promise<void>) | null,
	keys: new Map<string, unknown>(),
	retired: [] as unknown[],
	reloadFails: false,
	rolloverMailKey: vi.fn(),
	publishMailKey: vi.fn(),
	fetchResourceKeys: vi.fn(),
	rewrapResourceMemberKey: vi.fn(),
	listMySharedResources: vi.fn(),
	replacePersonalMailboxKey: vi.fn(),
	fetchCurrentResourceKey: vi.fn()
}));
vi.mock('$lib/vault/vault.svelte.js', () => ({
	vault: {
		get rootSecret() {
			return h.root;
		},
		get privateKey() {
			return h.master;
		},
		get contentPrivateKey() {
			return h.content;
		},
		async ensureContentKey() {
			await h.loadContent?.();
			return !!h.content;
		},
		get mailKeysByAddress() {
			return h.keys;
		},
		get mailPrivateKeys() {
			return [...h.keys.values(), ...h.retired];
		},
		async reloadMailKeys() {
			if (h.reloadFails) throw new Error('offline');
		},
		async replaceMailKey(address: string, armor: string) {
			h.retired.push(h.keys.get(address));
			h.keys.set(address, await openpgp.readPrivateKey({ armoredKey: armor }));
		}
	}
}));
vi.mock('./client.js', () => ({
	rolloverMailKey: h.rolloverMailKey,
	publishMailKey: h.publishMailKey,
	fetchResourceKeys: h.fetchResourceKeys,
	rewrapResourceMemberKey: h.rewrapResourceMemberKey
}));
vi.mock('$lib/api/shared-resources.js', () => ({
	listMySharedResources: h.listMySharedResources,
	replacePersonalMailboxKey: h.replacePersonalMailboxKey
}));
vi.mock('./resource-crypto.js', () => ({ fetchCurrentResourceKey: h.fetchCurrentResourceKey }));

import { unwrapOwnPrivateKey } from '@faral/keys/account';
import { CERT_PURPOSE, verifyCertification } from '@faral/keys/certify';
import {
	generateMailKeyPair,
	generatePostQuantumKeyPair,
	hasPostQuantumSubkey,
	isPostQuantumMessage
} from '@faral/keys/post-quantum';
import { fromBase64, toBase64 } from '@faral/keys/utils';
import { generateRootSecret, WRAP_PURPOSE } from '@faral/keys/wrap';
import { rollOverMailKeys, rolloverBlockedReason, rolloverMessage } from './mail-key-rollover.js';

const EMAIL = 'anna@acme.test';
const ALIAS = 'sales@acme.test';
let masterArmor = '';
let masterPublic = '';
let contentArmor = '';
let contentPublic = '';
let oldMain: Awaited<ReturnType<typeof generateMailKeyPair>>;
let oldAlias: Awaited<ReturnType<typeof generateMailKeyPair>>;

beforeAll(async () => {
	const master = await generatePostQuantumKeyPair('Anna', `master+${EMAIL}`);
	masterArmor = master.privateKeyArmor;
	masterPublic = master.publicKeyArmor;
	const content = await generatePostQuantumKeyPair('Anna', `content+${EMAIL}`);
	contentArmor = content.privateKeyArmor;
	contentPublic = content.publicKeyArmor;
	oldMain = await generateMailKeyPair('Anna Example', EMAIL);
	oldAlias = await generateMailKeyPair('Sales', ALIAS);
});

beforeEach(async () => {
	h.root = generateRootSecret();
	h.master = await openpgp.readPrivateKey({ armoredKey: masterArmor });
	h.content = await openpgp.readPrivateKey({ armoredKey: contentArmor });
	h.keys = new Map<string, unknown>([
		[EMAIL, await openpgp.readPrivateKey({ armoredKey: oldMain.privateKeyArmor })],
		[ALIAS, await openpgp.readPrivateKey({ armoredKey: oldAlias.privateKeyArmor })]
	]);
	h.retired = [];
	h.reloadFails = false;
	h.loadContent = null;
	for (const f of [
		h.rolloverMailKey,
		h.publishMailKey,
		h.fetchResourceKeys,
		h.rewrapResourceMemberKey,
		h.listMySharedResources,
		h.replacePersonalMailboxKey,
		h.fetchCurrentResourceKey
	])
		f.mockReset();
	h.replacePersonalMailboxKey.mockResolvedValue({ key_version: 2, mail_server_updated: true });
	h.rolloverMailKey.mockResolvedValue(undefined);
	h.publishMailKey.mockResolvedValue(undefined);
	h.rewrapResourceMemberKey.mockResolvedValue(undefined);
	h.listMySharedResources.mockResolvedValue([]);
	h.fetchResourceKeys.mockResolvedValue({ resource_id: '', keys: [] });
});

const seal = async (publicKeyArmor: string, text: string) =>
	toBase64(
		(await openpgp.encrypt({
			message: await openpgp.createMessage({ text }),
			encryptionKeys: await openpgp.readKey({ armoredKey: publicKeyArmor }),
			format: 'binary'
		})) as Uint8Array
	);

describe('replacing the Mail keys', () => {
	it('gives every address a new key that the Master key vouches for', async () => {
		const outcome = await rollOverMailKeys();
		expect(outcome.replaced).toEqual([EMAIL, ALIAS]);
		expect(outcome.failed).toEqual([]);
		expect(outcome.published).toBe(true);
		expect(h.publishMailKey).toHaveBeenCalledTimes(1);

		for (const [address, old] of [
			[EMAIL, oldMain],
			[ALIAS, oldAlias]
		] as const) {
			const [, body] = h.rolloverMailKey.mock.calls.find(([a]) => a === address)!;
			const published = await openpgp.readKey({ armoredKey: body.public_key_armor });
			// Another key, for the same address and name, with both subkeys.
			expect(published.getFingerprint().toUpperCase()).not.toBe(old.fingerprint);
			expect(published.getUserIDs()[0]).toContain(address);
			expect(await hasPostQuantumSubkey(body.public_key_armor)).toBe(true);
			// The private key is wrapped under the account's root, for this address.
			const opened = await unwrapOwnPrivateKey(
				h.root!,
				WRAP_PURPOSE.mailKey,
				fromBase64(body.encrypted_private_key),
				EMAIL,
				address
			);
			expect((await openpgp.readPrivateKey({ armoredKey: opened })).getFingerprint()).toBe(
				published.getFingerprint()
			);
			// The Master key's statement names the account, the address and this key.
			await expect(
				verifyCertification(
					fromBase64(body.certification),
					await openpgp.readKey({ armoredKey: masterPublic }),
					{
						owner: EMAIL,
						purpose: CERT_PURPOSE.mailKey,
						ref: address,
						publicKeyArmor: body.public_key_armor
					}
				)
			).resolves.toBeDefined();
			// The vault holds the new key and keeps the old one for reading.
			expect((h.keys.get(address) as openpgp.PrivateKey).getFingerprint()).toBe(
				published.getFingerprint()
			);
		}
		expect(h.retired).toHaveLength(2);
		expect(rolloverMessage(outcome)).toEqual({
			ok: true,
			text: 'Your 2 mail keys were replaced by new ones. Mail you received before still opens.'
		});
	});

	it('keeps the old key name on the new key', async () => {
		await rollOverMailKeys();
		const [, body] = h.rolloverMailKey.mock.calls[0];
		expect(
			(await openpgp.readKey({ armoredKey: body.public_key_armor })).getUserIDs()[0]
		).toContain('Anna Example');
	});

	it('hands the copies of mailbox keys to the new key of the main address', async () => {
		h.listMySharedResources.mockResolvedValue([
			{ id: 'box-1' },
			{ id: 'cal-1' },
			{ id: 'box-broken' }
		]);
		const copy = await seal(oldMain.publicKeyArmor, 'mailbox private key');
		h.fetchResourceKeys.mockImplementation(async (id: string) => {
			if (id === 'box-broken') throw new Error('offline');
			if (id === 'cal-1')
				return {
					resource_id: id,
					keys: [
						{
							key_version: 1,
							encrypted_private_key: await seal(contentPublic, 'calendar key'),
							wrapping_key_type: 'content'
						}
					]
				};
			return {
				resource_id: id,
				keys: [
					{ key_version: 2, encrypted_private_key: copy, wrapping_key_type: 'mail' },
					{
						key_version: 1,
						encrypted_private_key: toBase64(new Uint8Array([1, 2, 3])),
						wrapping_key_type: 'mail'
					}
				]
			};
		});

		const outcome = await rollOverMailKeys();
		// One copy moved; the unreadable copy and the mailbox that could not be read did not.
		expect(outcome.copies).toEqual({ moved: 1, failed: 2 });
		expect(h.rewrapResourceMemberKey).toHaveBeenCalledTimes(1);
		const [resource, version, body] = h.rewrapResourceMemberKey.mock.calls[0];
		expect([resource, version]).toEqual(['box-1', 2]);
		const blob = fromBase64(body.blob);
		expect(await isPostQuantumMessage(blob)).toBe(true);
		const opened = await openpgp.decrypt({
			message: await openpgp.readMessage({ binaryMessage: blob }),
			decryptionKeys: h.keys.get(EMAIL) as openpgp.PrivateKey
		});
		expect(opened.data).toBe('mailbox private key');
		// The Content key signed for the replacement.
		const check = await openpgp.verify({
			message: await openpgp.readMessage({ binaryMessage: fromBase64(body.authorization) }),
			verificationKeys: await openpgp.readKey({ armoredKey: contentPublic })
		});
		await expect(check.signatures[0].verified).resolves.toBe(true);
		expect(JSON.parse(check.data as string)).toMatchObject({
			owner: EMAIL,
			kind: 'resource-member-key',
			ref: 'box-1:2'
		});
		expect(rolloverMessage(outcome).text).toContain('A shared mailbox still uses your old key');
	});

	it('reports an address whose key the key service refused, and replaces the others', async () => {
		h.rolloverMailKey.mockImplementation(async (address: string) => {
			if (address === ALIAS) throw new Error('refused');
		});
		const outcome = await rollOverMailKeys();
		expect(outcome.replaced).toEqual([EMAIL]);
		expect(outcome.failed).toEqual([{ address: ALIAS, reason: 'refused' }]);
		expect((h.keys.get(ALIAS) as openpgp.PrivateKey).getFingerprint().toUpperCase()).toBe(
			oldAlias.fingerprint
		);
		const message = rolloverMessage(outcome);
		expect(message.ok).toBe(false);
		expect(message.text).toContain(`Not replaced: ${ALIAS}`);
	});

	it('does not publish or move copies when the main address kept its key', async () => {
		h.rolloverMailKey.mockImplementation(async (address: string) => {
			if (address === EMAIL) throw new Error('');
		});
		const outcome = await rollOverMailKeys();
		expect(outcome.replaced).toEqual([ALIAS]);
		expect(outcome.failed[0].reason).toBe('The new key could not be stored.');
		expect(outcome.published).toBeNull();
		expect(h.publishMailKey).not.toHaveBeenCalled();
		expect(h.fetchResourceKeys).not.toHaveBeenCalled();
	});

	it('says so when the new key did not reach senders, or the mailboxes could not be listed', async () => {
		h.publishMailKey.mockRejectedValue(new Error('502'));
		h.listMySharedResources.mockRejectedValue(new Error('offline'));
		const outcome = await rollOverMailKeys();
		expect(outcome.published).toBe(false);
		expect(outcome.copies).toEqual({ moved: 0, failed: 1 });
		const message = rolloverMessage(outcome);
		expect(message.ok).toBe(false);
		expect(message.text).toContain('not yet known to senders');
	});

	it('runs once when asked twice at the same time', async () => {
		const [a, b] = await Promise.all([rollOverMailKeys(), rollOverMailKeys()]);
		expect(a).toBe(b);
		expect(h.rolloverMailKey).toHaveBeenCalledTimes(2);
	});
});

// An extra personal mailbox belongs to one person. Its key is vouched for by the organization
// key, which that person does not hold: the mailbox's current key signs for the new one.
describe('replacing the key of an extra personal mailbox', () => {
	const ORG = '7b0e8c2e-0c3a-4a52-9a11-2f3b6a1d9c10';
	const BOX = 'private@acme.test';
	let boxKey: Awaited<ReturnType<typeof generateMailKeyPair>>;

	beforeAll(async () => {
		boxKey = await generateMailKeyPair('Private', BOX);
	});
	beforeEach(() => {
		h.listMySharedResources.mockResolvedValue([
			{
				id: 'box-mine',
				tenant_id: ORG,
				type: 'mailbox',
				name: 'Private',
				address: 'Private@acme.test',
				owner_user_id: 'u-anna'
			},
			{
				id: 'box-shared',
				tenant_id: ORG,
				type: 'mailbox',
				name: 'Support',
				address: 'support@acme.test'
			},
			{ id: 'cal', tenant_id: ORG, type: 'calendar', name: 'Team', owner_user_id: 'u-anna' }
		]);
		h.fetchCurrentResourceKey.mockResolvedValue({
			version: 1,
			privateKeyArmor: boxKey.privateKeyArmor
		});
	});

	it('makes a new key that the current key signs for, with both copies for the new Mail key', async () => {
		const outcome = await rollOverMailKeys();
		expect(outcome.mailboxes).toEqual({ replaced: [BOX], failed: [] });
		// Only the mailbox the account owns: not a shared mailbox, not a calendar.
		expect(h.replacePersonalMailboxKey).toHaveBeenCalledTimes(1);
		const [id, body] = h.replacePersonalMailboxKey.mock.calls[0];
		expect(id).toBe('box-mine');

		const published = await openpgp.readKey({ armoredKey: body.public_key });
		expect(published.getFingerprint().toUpperCase()).not.toBe(boxKey.fingerprint);
		expect(published.getUserIDs()[0]).toContain(BOX);
		expect(await hasPostQuantumSubkey(body.public_key)).toBe(true);
		// The statement is the organization's kind, signed with the key that is replaced.
		await expect(
			verifyCertification(
				fromBase64(body.certification),
				await openpgp.readKey({ armoredKey: boxKey.publicKeyArmor }),
				{
					owner: ORG,
					purpose: CERT_PURPOSE.resourceKey,
					ref: BOX,
					publicKeyArmor: body.public_key
				},
				{ mailKeySigner: true }
			)
		).resolves.toBeDefined();
		// Both copies open with the account's NEW Mail key, and have one ML-KEM recipient.
		for (const copy of [body.owner_encrypted_private_key, body.encrypted_private_key]) {
			expect(await isPostQuantumMessage(fromBase64(copy))).toBe(true);
			const opened = await openpgp.decrypt({
				message: await openpgp.readMessage({ binaryMessage: fromBase64(copy) }),
				decryptionKeys: h.keys.get(EMAIL) as openpgp.PrivateKey
			});
			expect(
				(await openpgp.readPrivateKey({ armoredKey: opened.data as string })).getFingerprint()
			).toBe(published.getFingerprint());
		}
		expect(rolloverMessage(outcome).text).toBe(
			'Your 3 mail keys were replaced by new ones. Mail you received before still opens.'
		);
	});

	it('reports a mailbox that keeps its key', async () => {
		h.replacePersonalMailboxKey.mockRejectedValue(new Error('refused'));
		let outcome = await rollOverMailKeys();
		expect(outcome.mailboxes).toEqual({ replaced: [], failed: [BOX] });
		const message = rolloverMessage(outcome);
		expect(message.ok).toBe(false);
		expect(message.text).toContain(`Not replaced: ${BOX}`);

		// Its current key cannot be opened.
		h.fetchCurrentResourceKey.mockResolvedValue(null);
		outcome = await rollOverMailKeys();
		expect(outcome.mailboxes.failed).toEqual([BOX]);
	});
});

describe('when the account cannot replace its keys', () => {
	it('needs the keys open and the Content key loaded', async () => {
		expect(await rolloverBlockedReason()).toBeNull();

		// The Content key is loaded on first use: not there yet is not a reason to refuse.
		const content = h.content;
		h.content = null;
		h.loadContent = async () => {
			h.content = content;
		};
		expect(await rolloverBlockedReason()).toBeNull();

		// It cannot be loaded.
		h.content = null;
		h.loadContent = async () => {
			throw new Error('offline');
		};
		expect(await rolloverBlockedReason()).toBe(
			'Your keys could not be loaded. Sign out and sign in again.'
		);
		h.loadContent = null;
		expect(await rolloverBlockedReason()).toBe(
			'Your keys could not be loaded. Sign out and sign in again.'
		);

		h.root = null;
		h.master = null;
		expect(await rolloverBlockedReason()).toBe('Unlock your keys first.');

		const outcome = await rollOverMailKeys();
		expect(outcome.replaced).toEqual([]);
		expect(h.rolloverMailKey).not.toHaveBeenCalled();
		expect(rolloverMessage(outcome)).toEqual({
			ok: false,
			text: 'Your mail keys were not replaced. Unlock your keys first.'
		});
	});

	it('stops when the keys cannot be read from the key service', async () => {
		h.reloadFails = true;
		const outcome = await rollOverMailKeys();
		expect(outcome.failed).toEqual([{ address: '', reason: 'offline' }]);
		expect(h.rolloverMailKey).not.toHaveBeenCalled();
	});

	it('names one key in the singular', () => {
		expect(
			rolloverMessage({
				replaced: [EMAIL],
				failed: [],
				published: true,
				copies: { moved: 0, failed: 0 },
				mailboxes: { replaced: [], failed: [] }
			}).text
		).toBe('Your mail key was replaced by a new one. Mail you received before still opens.');
		expect(
			rolloverMessage({
				replaced: [],
				failed: [],
				published: null,
				copies: { moved: 0, failed: 0 },
				mailboxes: { replaced: [], failed: [] }
			}).text
		).toBe('Your mail keys were not replaced.');
	});
});

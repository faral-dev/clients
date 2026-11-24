import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';

// The account's copy of a mailbox key is encrypted to the Mail key of its own address. After
// the account replaces that Mail key, the copy is handed to the current key. Real keys and
// real messages; the key service is a stand-in.

const h = vi.hoisted(() => ({
	master: null as unknown,
	content: null as unknown,
	mailKeys: new Map<string, unknown>(),
	retired: [] as unknown[],
	rewrapResourceMemberKey: vi.fn()
}));
vi.mock('$lib/vault/vault.svelte.js', () => ({
	vault: {
		get privateKey() {
			return h.master;
		},
		get contentPrivateKey() {
			return h.content;
		},
		get mailKeysByAddress() {
			return h.mailKeys;
		},
		get mailPrivateKeys() {
			return [...h.mailKeys.values(), ...h.retired];
		}
	}
}));
vi.mock('./client.js', () => ({ rewrapResourceMemberKey: h.rewrapResourceMemberKey }));

import { isPostQuantumMessage } from '@faral/keys/post-quantum';
import { fromBase64, toBase64 } from '@faral/keys/utils';
import { testAccount, testMailKey, type TestAccount, type TestKey } from '$lib/testing/account.js';
import { rewrapResourceMemberRow } from './rewrap.js';

const EMAIL = 'anna@acme.test';
let anna: TestAccount;
let old: TestKey; // the Mail key the account replaced
let current: TestKey; // the Mail key it has now

const seal = async (publicKeyArmor: string, text: string) =>
	toBase64(
		(await openpgp.encrypt({
			message: await openpgp.createMessage({ text }),
			encryptionKeys: await openpgp.readKey({ armoredKey: publicKeyArmor }),
			format: 'binary'
		})) as Uint8Array
	);

/** The statement a re-wrap request carries, checked against the Content key that must sign it. */
async function authorizedFor(body: { blob: string; authorization: string }) {
	const check = await openpgp.verify({
		message: await openpgp.readMessage({ binaryMessage: fromBase64(body.authorization) }),
		verificationKeys: anna.content.pub
	});
	await expect(check.signatures[0].verified).resolves.toBe(true);
	return JSON.parse(check.data as string);
}

beforeAll(async () => {
	anna = await testAccount(EMAIL, 'Anna');
	old = await testMailKey('Anna', EMAIL);
	current = await testMailKey('Anna', EMAIL);
});

beforeEach(() => {
	h.master = anna.master.priv;
	h.content = anna.content.priv;
	h.mailKeys = new Map<string, unknown>([[EMAIL, current.priv]]);
	h.retired = [old.priv];
	h.rewrapResourceMemberKey.mockReset();
	h.rewrapResourceMemberKey.mockResolvedValue(undefined);
});

describe("the account's copy of a mailbox key after its Mail key was replaced", () => {
	it('hands a copy for the replaced Mail key to the current one', async () => {
		const copy = await seal(old.pubArmor, 'mailbox private key');

		expect(await rewrapResourceMemberRow('box-1', 3, copy)).toBe(true);
		const [resource, version, body] = h.rewrapResourceMemberKey.mock.calls[0];
		expect([resource, version]).toEqual(['box-1', 3]);
		// One ML-KEM recipient; it opens with the current Mail key and not with the old one.
		expect(await isPostQuantumMessage(fromBase64(body.blob))).toBe(true);
		const opened = await openpgp.decrypt({
			message: await openpgp.readMessage({ binaryMessage: fromBase64(body.blob) }),
			decryptionKeys: current.priv
		});
		expect(opened.data).toBe('mailbox private key');
		await expect(
			openpgp.decrypt({
				message: await openpgp.readMessage({ binaryMessage: fromBase64(body.blob) }),
				decryptionKeys: old.priv
			})
		).rejects.toThrow();
		// The Content key signed for exactly this row.
		expect(await authorizedFor(body)).toMatchObject({
			type: 'faral-rewrap',
			owner: EMAIL,
			kind: 'resource-member-key',
			ref: 'box-1:3'
		});
	});

	it('leaves a copy that is for the current Mail key already', async () => {
		const copy = await seal(current.pubArmor, 'mailbox private key');
		expect(await isPostQuantumMessage(fromBase64(copy))).toBe(true);
		expect(await rewrapResourceMemberRow('box-1', 3, copy)).toBe(false);
		expect(h.rewrapResourceMemberKey).not.toHaveBeenCalled();
	});

	it('leaves a copy that none of the account keys opens', async () => {
		const copy = await seal(old.pubArmor, 'mailbox private key');
		h.retired = [];
		expect(await rewrapResourceMemberRow('box-1', 3, copy)).toBe(false);
		expect(h.rewrapResourceMemberKey).not.toHaveBeenCalled();
	});

	it('does nothing while the keys are not open, and never throws', async () => {
		const copy = await seal(old.pubArmor, 'mailbox private key');
		expect(await rewrapResourceMemberRow('box-1', 3, 'not base64 of a message')).toBe(false);

		h.mailKeys = new Map();
		expect(await rewrapResourceMemberRow('box-1', 3, copy)).toBe(false);
		h.mailKeys = new Map<string, unknown>([[EMAIL, current.priv]]);
		h.content = null;
		expect(await rewrapResourceMemberRow('box-1', 3, copy)).toBe(false);
		h.content = anna.content.priv;
		h.master = null;
		expect(await rewrapResourceMemberRow('box-1', 3, copy)).toBe(false);
		expect(h.rewrapResourceMemberKey).not.toHaveBeenCalled();

		// The key service refuses: the copy stays as it was.
		h.master = anna.master.priv;
		h.rewrapResourceMemberKey.mockRejectedValue(new Error('offline'));
		expect(await rewrapResourceMemberRow('box-1', 3, copy)).toBe(false);
	});
});

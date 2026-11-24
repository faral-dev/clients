import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';

// The key for a new address, and publishing the main address's Mail key when senders and the
// mail server do not have it. Real keys; the key service and the vault are stand-ins.

const h = vi.hoisted(() => ({
	master: null as unknown,
	keys: new Map<string, unknown>(),
	reloads: 0,
	reloadFails: false,
	publishMailKey: vi.fn(),
	lookupPublicKey: vi.fn()
}));
vi.mock('$lib/vault/vault.svelte.js', () => ({
	vault: {
		get privateKey() {
			return h.master;
		},
		get mailKeysByAddress() {
			return h.keys;
		},
		async reloadMailKeys() {
			h.reloads++;
			if (h.reloadFails) throw new Error('offline');
		}
	}
}));
vi.mock('./client.js', () => ({
	publishMailKey: h.publishMailKey,
	lookupPublicKey: h.lookupPublicKey
}));

import {
	hasPostQuantumSubkey,
	isPostQuantumKey,
	keyHasPostQuantumSubkey
} from '@faral/keys/post-quantum';
import { testAccount, testMailKey, type TestAccount, type TestKey } from '$lib/testing/account.js';
import { newAddressKey, publishMainMailKeyIfNeeded } from './mail-keys.js';

const EMAIL = 'anna@acme.test';
const ALIAS = 'sales@acme.test';
let anna: TestAccount;
let main: TestKey;
let alias: TestKey;
let replaced: TestKey; // the key the main address had before

beforeAll(async () => {
	anna = await testAccount(EMAIL, 'Anna');
	[main, alias, replaced] = await Promise.all([
		testMailKey('Anna', EMAIL),
		testMailKey('Sales', ALIAS),
		testMailKey('Anna', EMAIL)
	]);
});

beforeEach(() => {
	h.master = anna.master.priv;
	h.keys = new Map<string, unknown>([
		[EMAIL, main.priv],
		[ALIAS, alias.priv]
	]);
	h.reloads = 0;
	h.reloadFails = false;
	h.publishMailKey.mockReset();
	h.publishMailKey.mockResolvedValue(undefined);
	// What the address lookup serves: by default the account's main key.
	h.lookupPublicKey.mockReset();
	h.lookupPublicKey.mockResolvedValue(main.pubArmor);
});

describe('publishing the main Mail key after sign-in', () => {
	it('publishes nothing when the address lookup serves the current key', async () => {
		expect(await publishMainMailKeyIfNeeded()).toEqual({ published: null });
		// It looks at what the key service holds now, not at what this session had open.
		expect(h.reloads).toBe(1);
		expect(h.lookupPublicKey).toHaveBeenCalledWith(EMAIL);
		expect(h.publishMailKey).not.toHaveBeenCalled();
	});

	// The account replaced its key in another browser (mail-key-rollover.ts) and publishing
	// failed there. The address lookup still serves the key from before.
	it('publishes when the address lookup serves another key', async () => {
		h.lookupPublicKey.mockResolvedValue(replaced.pubArmor);
		expect(await publishMainMailKeyIfNeeded()).toEqual({ published: true });
		expect(h.publishMailKey).toHaveBeenCalledTimes(1);
	});

	it('publishes when the lookup serves the key without its ML-KEM subkey, no key, or cannot say', async () => {
		// The same key as it was published before it had the subkey: only the classical subkey.
		const key = await openpgp.readKey({ armoredKey: main.pubArmor });
		key.subkeys = key.subkeys.filter((s) => !keyHasPostQuantumSubkey({ subkeys: [s] }));
		expect(key.subkeys).toHaveLength(1);
		h.lookupPublicKey.mockResolvedValue(key.armor());
		expect((await publishMainMailKeyIfNeeded()).published).toBe(true);

		h.lookupPublicKey.mockResolvedValue(null);
		expect((await publishMainMailKeyIfNeeded()).published).toBe(true);
		h.lookupPublicKey.mockRejectedValue(new Error('offline'));
		expect((await publishMainMailKeyIfNeeded()).published).toBe(true);
		expect(h.publishMailKey).toHaveBeenCalledTimes(3);
	});

	it('says so when publishing fails, and tries again at the next sign-in', async () => {
		h.lookupPublicKey.mockResolvedValue(replaced.pubArmor);
		h.publishMailKey.mockRejectedValueOnce(new Error('offline'));
		expect(await publishMainMailKeyIfNeeded()).toEqual({ published: false });
		expect(await publishMainMailKeyIfNeeded()).toEqual({ published: true });
		expect(h.publishMailKey).toHaveBeenCalledTimes(2);
	});

	// An alias has its own key in the key service only: nothing is published for it.
	it('looks at the main address only', async () => {
		h.keys.delete(ALIAS);
		expect(await publishMainMailKeyIfNeeded()).toEqual({ published: null });
		expect(h.lookupPublicKey).toHaveBeenCalledTimes(1);
		expect(h.lookupPublicKey).toHaveBeenCalledWith(EMAIL);
	});

	it('does nothing while the keys are not open, or when the account has no key for its main address', async () => {
		h.master = null;
		expect(await publishMainMailKeyIfNeeded()).toEqual({ published: null });
		expect(h.reloads).toBe(0);

		h.master = anna.master.priv;
		h.keys = new Map<string, unknown>([[ALIAS, alias.priv]]);
		expect(await publishMainMailKeyIfNeeded()).toEqual({ published: null });
		expect(h.lookupPublicKey).not.toHaveBeenCalled();
		expect(h.publishMailKey).not.toHaveBeenCalled();
	});

	it('reports it when the Mail keys cannot be read, and publishes nothing', async () => {
		h.reloadFails = true;
		expect(await publishMainMailKeyIfNeeded()).toEqual({ published: null, failed: 'offline' });
		expect(h.publishMailKey).not.toHaveBeenCalled();
	});

	it('answers once when asked twice at the same time', async () => {
		h.lookupPublicKey.mockResolvedValue(replaced.pubArmor);
		const [a, b] = await Promise.all([publishMainMailKeyIfNeeded(), publishMainMailKeyIfNeeded()]);
		expect(a).toBe(b);
		expect(h.publishMailKey).toHaveBeenCalledTimes(1);
	});
});

// A new address (an alias) gets a Mail key: version 4, with a classical and an ML-KEM subkey.
describe('newAddressKey', () => {
	it('makes a Mail key with both subkeys for the address', async () => {
		const key = await newAddressKey('Sales', 'sales@acme.test');
		expect(await hasPostQuantumSubkey(key.publicKeyArmor)).toBe(true);
		expect(await isPostQuantumKey(key.publicKeyArmor)).toBe(false);
		expect(await hasPostQuantumSubkey(key.privateKeyArmor)).toBe(true);
		const parsed = await openpgp.readKey({ armoredKey: key.publicKeyArmor });
		expect(parsed.subkeys).toHaveLength(2);
		expect(parsed.getUserIDs()[0]).toContain('sales@acme.test');
		expect(
			(await openpgp.readPrivateKey({ armoredKey: key.privateKeyArmor })).getFingerprint()
		).toBe(parsed.getFingerprint());
	});
});

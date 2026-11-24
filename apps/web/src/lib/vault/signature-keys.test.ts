import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Key } from 'openpgp';

// Which keys a signature is checked against: the sender's current key first, and the keys
// they had before only when that one does not confirm it.

const key = (name: string) =>
	({ name, toPublic: () => ({ name: name + '-pub' }) }) as unknown as Key & { toPublic(): Key };
const h = vi.hoisted(() => ({
	lookup: vi.fn(),
	previous: vi.fn(),
	own: [] as unknown[]
}));
vi.mock('./keys.js', () => ({ lookupRecipientKey: h.lookup }));
vi.mock('$lib/kms/key-trust.js', () => ({ previousSenderKeys: h.previous }));
vi.mock('./vault.svelte.js', () => ({
	vault: {
		get mailPrivateKeys() {
			return h.own;
		}
	}
}));

import { verifySignedMail } from './signature-keys.js';

const CURRENT = key('current');
const OLD = key('old');
const names = (keys: Key[]) => keys.map((k) => (k as unknown as { name: string }).name);

beforeEach(() => {
	h.lookup.mockReset().mockResolvedValue({ publicKey: CURRENT });
	h.previous.mockReset().mockResolvedValue([OLD]);
	h.own = [];
});

describe('checking a signature', () => {
	it('uses the current key alone when it confirms the signature', async () => {
		const verify = vi.fn(async () => ({ signatureValid: true, signerFingerprint: 'AA' }));
		expect(await verifySignedMail('bob@acme.test', false, verify)).toEqual({
			signatureValid: true,
			signerFingerprint: 'AA'
		});
		expect(verify).toHaveBeenCalledTimes(1);
		expect(h.previous).not.toHaveBeenCalled();
	});

	it('adds the keys the sender had before when the current key does not confirm it', async () => {
		const verify = vi.fn(async (keys: Key[]) => ({ signatureValid: keys.length > 1 }));
		expect(await verifySignedMail('bob@acme.test', false, verify)).toEqual({
			signatureValid: true
		});
		expect(names(verify.mock.calls[1][0])).toEqual(['current', 'old']);
	});

	it('keeps the first result when there are no earlier keys, or they cannot be read', async () => {
		const verify = vi.fn(async () => ({ signatureValid: false }));
		h.previous.mockResolvedValue([]);
		expect(await verifySignedMail('bob@acme.test', false, verify)).toEqual({
			signatureValid: false
		});
		h.previous.mockRejectedValue(new Error('offline'));
		expect(await verifySignedMail('bob@acme.test', false, verify)).toEqual({
			signatureValid: false
		});
		expect(verify).toHaveBeenCalledTimes(2);
	});

	it('checks with the earlier keys alone when the sender has no current key', async () => {
		h.lookup.mockResolvedValue({ publicKey: null });
		const verify = vi.fn(async (keys: Key[]) => ({ signatureValid: names(keys).includes('old') }));
		expect(await verifySignedMail('bob@acme.test', false, verify)).toEqual({
			signatureValid: true
		});
		expect(names(verify.mock.calls[0][0])).toEqual(['old']);
		// No key at all: nothing to check with.
		h.previous.mockResolvedValue([]);
		expect(await verifySignedMail('bob@acme.test', false, verify)).toBeNull();
	});

	it('keeps the first result when the second check cannot run', async () => {
		const verify = vi
			.fn()
			.mockResolvedValueOnce({ signatureValid: false })
			.mockResolvedValueOnce(null);
		expect(await verifySignedMail('bob@acme.test', false, verify)).toEqual({
			signatureValid: false
		});
	});

	// Mail sent as a shared mailbox is signed with the key of that mailbox, and every member
	// holds it. The member's own keys stay in the check for mail from before that rule.
	it('checks mail sent as a mailbox against the keys of that mailbox as well', async () => {
		h.own = [key('mine')];
		const seen: string[][] = [];
		await verifySignedMail(
			'support@acme.test',
			true,
			async (keys) => {
				seen.push(names(keys));
				return { signatureValid: true };
			},
			[key('mailbox-v2'), key('mailbox-v1')]
		);
		expect(seen).toEqual([['mailbox-v2', 'mailbox-v1', 'mine-pub']]);
	});

	// Mail this account sent is signed with the key it had then.
	it('checks own mail against every own key, the replaced ones included', async () => {
		h.own = [key('mine'), key('mine-replaced')];
		const verify = vi.fn(async (_keys: Key[]) => ({ signatureValid: true }));
		await verifySignedMail('anna@acme.test', true, verify);
		expect(names(verify.mock.calls[0][0])).toEqual(['mine-pub', 'mine-replaced-pub']);
		expect(h.lookup).not.toHaveBeenCalled();
	});
});

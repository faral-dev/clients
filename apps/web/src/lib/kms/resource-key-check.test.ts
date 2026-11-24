import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as openpgp from 'openpgp';

const h = vi.hoisted(() => ({
	shared: vi.fn(),
	personal: vi.fn(),
	check: vi.fn(async (..._a: unknown[]) => {})
}));
vi.mock('$lib/api/shared-resources.js', () => ({ listMySharedResources: h.shared }));
vi.mock('$lib/api/personal-mailboxes.js', () => ({ listPersonalMailboxes: h.personal }));
// The rules of the check are in @faral/keys (trust.test.ts). Here: what it is asked.
vi.mock('./key-trust.js', () => ({ checkResourceKey: h.check }));

import { checkCurrentResourceKey, resetResourceKeyChecks } from './resource-key-check.js';

const ORG = '7b0e8c2e-0c3a-4a52-9a11-2f3b6a1d9c10';
const MAILBOX = {
	id: 'res-mail',
	tenant_id: ORG,
	type: 'mailbox',
	name: 'Support',
	address: 'Support@Example.Test'
};
const CALENDAR = { id: 'res-cal', tenant_id: ORG, type: 'calendar', name: 'Team' };
const PRIVATE = {
	id: 'res-own',
	tenant_id: ORG,
	type: 'mailbox',
	name: 'Private',
	address: 'me.private@example.test'
};

let key: { privateKey: string; publicKey: string };
const row = (extra: object = {}) => ({
	key_version: 3,
	encrypted_private_key: 'x',
	wrapping_key_type: 'mail' as const,
	...extra
});

beforeEach(async () => {
	vi.clearAllMocks();
	resetResourceKeyChecks();
	h.shared.mockResolvedValue([MAILBOX, CALENDAR]);
	h.personal.mockResolvedValue([PRIVATE]);
	h.check.mockResolvedValue(undefined);
	key ??= await openpgp.generateKey({
		userIDs: [{ email: 'resource@example.test' }],
		format: 'armored'
	});
});

describe('checkCurrentResourceKey', () => {
	it('checks a mailbox key by its address, with the statement that was served and the public half of the key', async () => {
		const chain = [{ public_key: 'first', certification: 'link' }];
		await checkCurrentResourceKey(
			'res-mail',
			'mailbox',
			row({ certification: 'STATEMENT', chain }),
			key.privateKey
		);

		expect(h.check).toHaveBeenCalledTimes(1);
		const [ref, publicArmor, statement] = h.check.mock.calls[0] as [unknown, string, unknown];
		expect(ref).toEqual({ kind: 'mailbox', address: 'Support@Example.Test' });
		expect(statement).toEqual({ org_id: ORG, certification: 'STATEMENT', chain });
		// Never the private key.
		expect(publicArmor).toContain('BEGIN PGP PUBLIC KEY BLOCK');
		expect(publicArmor).not.toContain('PRIVATE');
		expect((await openpgp.readKey({ armoredKey: publicArmor })).getFingerprint()).toBe(
			(await openpgp.readKey({ armoredKey: key.publicKey })).getFingerprint()
		);
	});

	it('checks a calendar key by its resource id, and a personal mailbox by its address', async () => {
		await checkCurrentResourceKey(
			'res-cal',
			'calendar',
			row({ certification: 'C' }),
			key.privateKey
		);
		expect(h.check.mock.calls[0][0]).toEqual({ kind: 'calendar', resourceId: 'res-cal' });
		await checkCurrentResourceKey(
			'res-own',
			'mailbox',
			row({ certification: 'P' }),
			key.privateKey
		);
		expect(h.check.mock.calls[1][0]).toEqual({
			kind: 'mailbox',
			address: 'me.private@example.test'
		});
	});

	it('passes on a key that has no statement, for the check to refuse', async () => {
		h.check.mockRejectedValue(new Error('is not signed by your organization'));
		await expect(
			checkCurrentResourceKey('res-mail', 'mailbox', row(), key.privateKey)
		).rejects.toThrow('not signed by your organization');
		expect(h.check.mock.calls[0][2]).toEqual({
			org_id: ORG,
			certification: null,
			chain: undefined
		});
	});

	it('does not check the same key twice, and checks again after a refusal or another version', async () => {
		await checkCurrentResourceKey(
			'res-mail',
			'mailbox',
			row({ certification: 'S' }),
			key.privateKey
		);
		await checkCurrentResourceKey(
			'res-mail',
			'mailbox',
			row({ certification: 'S' }),
			key.privateKey
		);
		expect(h.check).toHaveBeenCalledTimes(1);
		await checkCurrentResourceKey(
			'res-mail',
			'mailbox',
			row({ key_version: 4, certification: 'S' }),
			key.privateKey
		);
		expect(h.check).toHaveBeenCalledTimes(2);

		h.check.mockRejectedValueOnce(new Error('refused'));
		await expect(
			checkCurrentResourceKey('res-cal', 'calendar', row(), key.privateKey)
		).rejects.toThrow('refused');
		await checkCurrentResourceKey(
			'res-cal',
			'calendar',
			row({ certification: 'C' }),
			key.privateKey
		);
		expect(h.check).toHaveBeenCalledTimes(4);
	});

	it("refuses a resource that is not one of the member's, a mailbox without an address, and a kind it cannot check", async () => {
		await expect(
			checkCurrentResourceKey(
				'res-unknown',
				'calendar',
				row({ certification: 'C' }),
				key.privateKey
			)
		).rejects.toThrow('not one of yours');
		h.shared.mockResolvedValue([{ ...MAILBOX, address: undefined }]);
		resetResourceKeyChecks();
		await expect(
			checkCurrentResourceKey('res-mail', 'mailbox', row({ certification: 'S' }), key.privateKey)
		).rejects.toThrow('no address');
		h.shared.mockResolvedValue([{ ...CALENDAR, id: 'res-drive' }]);
		resetResourceKeyChecks();
		await expect(
			checkCurrentResourceKey('res-drive', 'drive', row({ certification: 'S' }), key.privateKey)
		).rejects.toThrow('cannot be checked');
		expect(h.check).not.toHaveBeenCalled();
	});

	it('finds a resource that was granted after the lists were first read', async () => {
		h.shared.mockResolvedValueOnce([MAILBOX]);
		await checkCurrentResourceKey(
			'res-mail',
			'mailbox',
			row({ certification: 'S' }),
			key.privateKey
		);
		await checkCurrentResourceKey(
			'res-cal',
			'calendar',
			row({ certification: 'C' }),
			key.privateKey
		);
		expect(h.check).toHaveBeenCalledTimes(2);
	});

	it('still works for an account that cannot list personal mailboxes', async () => {
		h.personal.mockRejectedValue(new Error('403'));
		await checkCurrentResourceKey(
			'res-cal',
			'calendar',
			row({ certification: 'C' }),
			key.privateKey
		);
		expect(h.check).toHaveBeenCalledTimes(1);
	});
});

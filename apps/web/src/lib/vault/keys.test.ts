import { beforeEach, describe, expect, it, vi } from 'vitest';

// keys.ts now resolves keys via the backend (`api.get('/keys/lookup')`) and
// validates the returned armor with openpgp — the old client-side WKD/HKP path
// is gone. Mock those two seams.
const h = vi.hoisted(() => {
	class KeyTrustError extends Error {
		constructor(
			public email: string,
			message: string
		) {
			super(message);
			this.name = 'KeyTrustError';
		}
	}
	return {
		apiGet: vi.fn(),
		readKey: vi.fn(),
		checkPeerKey: vi.fn(),
		checkMailboxKey: vi.fn(),
		pinned: new Set<string>(),
		mailboxes: new Set<string>(),
		KeyTrustError
	};
});

vi.mock('$lib/api/client.js', () => ({ api: { get: h.apiGet } }));
vi.mock('openpgp', () => ({ readKey: h.readKey }));
vi.mock('$lib/kms/key-trust.js', () => ({
	checkPeerKey: h.checkPeerKey,
	checkMailboxKey: h.checkMailboxKey,
	trustStoreReady: async () => {},
	KeyTrustError: h.KeyTrustError,
	pinnedIdentity: (email: string) => (h.pinned.has(email) ? 'ab'.repeat(20) : null),
	knownMailbox: (email: string) => h.mailboxes.has(email)
}));

import { lookupRecipientKey, lookupRecipientKeys, getCachedKey, clearKeyCache } from './keys.js';

/** Build an error like the api client throws, optionally with an HTTP status. */
function apiError(status?: number): Error {
	const e = new Error('lookup failed') as Error & { status?: number };
	if (status) e.status = status;
	return e;
}

describe('key lookup service', () => {
	beforeEach(() => {
		h.apiGet.mockReset();
		h.readKey.mockReset();
		h.checkPeerKey.mockReset().mockResolvedValue(undefined);
		h.checkMailboxKey.mockReset().mockResolvedValue('certified');
		h.pinned.clear();
		h.mailboxes.clear();
		clearKeyCache();
	});

	// A key faral serves for one of its own users is checked against what that user published.
	describe('the identity check', () => {
		const usable = {
			getFingerprint: () => 'f'.repeat(40),
			isRevoked: async () => false,
			getExpirationTime: async () => Infinity,
			users: []
		};

		it('checks a local key, for the address as a Mail key', async () => {
			h.apiGet.mockResolvedValue({ publicKeyArmor: 'ARMOR', source: 'local' });
			h.readKey.mockResolvedValue(usable);
			await lookupRecipientKey('Bob@Faral.io');
			expect(h.checkPeerKey).toHaveBeenCalledWith(
				'bob@faral.io',
				'mail-key',
				'bob@faral.io',
				'ARMOR'
			);
		});

		it('blocks the recipient when the key is not the one they certified, and says why', async () => {
			h.apiGet.mockResolvedValue({ publicKeyArmor: 'ARMOR', source: 'local' });
			h.checkPeerKey.mockRejectedValue(
				new h.KeyTrustError('bob@faral.io', 'The identity key of bob@faral.io has changed')
			);
			const result = await lookupRecipientKey('bob@faral.io');
			expect(result.status).toBe('blocked');
			expect(result.reason).toContain('has changed');
			expect(result.publicKeyArmor).toBeUndefined();
			expect(h.readKey).not.toHaveBeenCalled();
		});

		it('does not use a key that could not be checked', async () => {
			h.apiGet.mockResolvedValue({ publicKeyArmor: 'ARMOR', source: 'local' });
			h.checkPeerKey.mockRejectedValue(new Error('500'));
			const result = await lookupRecipientKey('bob@faral.io');
			expect(result.status).toBe('error');
			expect(result.reason).toContain('could not be checked');
		});

		// The composer shows a purple shield for a recipient whose key supports ML-KEM and a
		// green lock for ordinary PGP; this is where it learns which it is.
		it('says whether the recipient key supports post-quantum encryption', async () => {
			h.apiGet.mockResolvedValue({ publicKeyArmor: 'ARMOR', source: 'local' });
			h.readKey.mockResolvedValue({
				...usable,
				subkeys: [{ keyPacket: { algorithm: 18 } }, { keyPacket: { algorithm: 35 } }]
			});
			expect(await lookupRecipientKey('anna@faral.io')).toMatchObject({
				status: 'verified',
				postQuantum: true
			});

			clearKeyCache();
			h.readKey.mockResolvedValue({ ...usable, subkeys: [{ keyPacket: { algorithm: 18 } }] });
			expect(await lookupRecipientKey('bob@elsewhere.test')).toMatchObject({
				status: 'verified',
				postQuantum: false
			});

			// A key that expires soon is still usable, and still says which it is.
			clearKeyCache();
			h.readKey.mockResolvedValue({
				...usable,
				getExpirationTime: async () => new Date(Date.now() + 5 * 86_400_000),
				subkeys: [{ keyPacket: { algorithm: 'pqc_mlkem_x25519' } }]
			});
			expect(await lookupRecipientKey('carol@faral.io')).toMatchObject({
				status: 'warning',
				postQuantum: true
			});
		});

		// A shared mailbox has no person behind its address: its organization vouches for the key.
		it('checks a mailbox key against its organization statement, not against a person', async () => {
			const statement = {
				org_id: 'org-1',
				certification: 'Qw==',
				org_public_key: 'ORG',
				org_key_certifications: []
			};
			h.apiGet.mockResolvedValue({ publicKeyArmor: 'ARMOR', source: 'local', mailbox: statement });
			h.readKey.mockResolvedValue(usable);
			const ok = await lookupRecipientKey('Support@Faral.io');
			expect(ok.status).toBe('verified');
			expect(h.checkMailboxKey).toHaveBeenCalledWith('support@faral.io', 'ARMOR', statement);
			expect(h.checkPeerKey).not.toHaveBeenCalled();

			clearKeyCache();
			h.checkMailboxKey.mockRejectedValue(
				new h.KeyTrustError(
					'support@faral.io',
					"Couldn't confirm support@faral.io's account right now, so it was not used."
				)
			);
			const refused = await lookupRecipientKey('support@faral.io');
			expect(refused.status).toBe('blocked');
			expect(refused.reason).toContain("Couldn't confirm");
			// The refusal travels with the result, so the compose form can explain it.
			expect(refused.trustError).toBeInstanceOf(h.KeyTrustError);
		});

		it('leaves an outside key alone, unless the address was seen with an identity before', async () => {
			h.apiGet.mockResolvedValue({ publicKeyArmor: 'ARMOR', source: 'wkd' });
			h.readKey.mockResolvedValue({ ...usable, users: [{ userID: { email: 'ann@example.org' } }] });
			await lookupRecipientKey('ann@example.org');
			expect(h.checkPeerKey).not.toHaveBeenCalled();

			// The server now calls bob's key a WKD result. He is pinned, so it is still checked.
			h.pinned.add('bob@faral.io');
			await lookupRecipientKey('bob@faral.io');
			expect(h.checkPeerKey).toHaveBeenCalledWith(
				'bob@faral.io',
				'mail-key',
				'bob@faral.io',
				'ARMOR'
			);
		});
	});

	// Mail to an address with no key leaves unencrypted. For a person whose identity this
	// browser holds, "no key" from the server is therefore a refusal, not a fallback.
	it('refuses a known person when the server gives no key any more', async () => {
		h.pinned.add('bob@faral.io');
		h.apiGet.mockRejectedValue(Object.assign(new Error('not found'), { status: 404 }));
		const gone = await lookupRecipientKey('bob@faral.io');
		expect(gone.status).toBe('blocked');
		expect(gone.reason).toContain('bob@faral.io');

		clearKeyCache();
		h.apiGet.mockReset().mockResolvedValue({ publicKeyArmor: '', source: 'local' });
		expect((await lookupRecipientKey('bob@faral.io')).status).toBe('blocked');

		// An address that was never seen with a key is an outside recipient, as before.
		h.apiGet.mockResolvedValue({ publicKeyArmor: '', source: '' });
		expect((await lookupRecipientKey('new@example.org')).status).toBe('portal');
	});

	// With the `mailbox` field the server could give a key of its own for any address. A
	// mailbox key that no organization vouches for is refused, not used.
	it('refuses a mailbox key that its organization did not sign', async () => {
		h.apiGet.mockResolvedValue({
			publicKeyArmor: 'ARMOR',
			source: 'local',
			mailbox: { org_id: 'x' }
		});
		h.checkMailboxKey.mockResolvedValue('uncertified');

		const result = await lookupRecipientKey('anyone@example.org');

		expect(result.status).toBe('blocked');
		expect(result.reason).toContain('anyone@example.org');
		expect(h.readKey).not.toHaveBeenCalled();
	});

	// The mailbox check accepts a key with no statement. A known person never goes there.
	it('checks a known person as a person, also when the server calls the address a mailbox', async () => {
		h.pinned.add('bob@faral.io');
		h.apiGet.mockResolvedValue({
			publicKeyArmor: 'ARMOR',
			source: 'local',
			mailbox: { org_id: 'x' }
		});
		h.checkPeerKey.mockRejectedValue(
			new h.KeyTrustError(
				'bob@faral.io',
				'The key served for bob@faral.io is not the one bob signed.'
			)
		);

		const result = await lookupRecipientKey('bob@faral.io');

		expect(h.checkMailboxKey).not.toHaveBeenCalled();
		expect(h.checkPeerKey).toHaveBeenCalledWith(
			'bob@faral.io',
			'mail-key',
			'bob@faral.io',
			'ARMOR'
		);
		expect(result.status).toBe('blocked');
	});

	// A shared mailbox has no person behind it, so no identity is held for it. The mark that
	// its key was vouched for is what says that this browser encrypted to it before.
	it('refuses a mailbox that was vouched for when the server gives no key any more', async () => {
		h.mailboxes.add('support@faral.io');
		h.apiGet.mockRejectedValue(apiError(404));
		expect((await lookupRecipientKey('Support@faral.io')).status).toBe('blocked');
		h.apiGet.mockResolvedValue({ publicKeyArmor: '', source: 'local' });
		clearKeyCache();
		expect((await lookupRecipientKey('support@faral.io')).status).toBe('blocked');
	});

	it('returns portal status when the backend has no key (404)', async () => {
		h.apiGet.mockRejectedValue(apiError(404));

		const result = await lookupRecipientKey('nobody@example.com');
		expect(result.status).toBe('portal');
		expect(result.email).toBe('nobody@example.com');
		expect(result.reason).toContain('No PGP key');
	});

	it('returns error status on a backend network failure', async () => {
		h.apiGet.mockRejectedValue(apiError());

		const result = await lookupRecipientKey('boom@example.com');
		expect(result.status).toBe('error');
		expect(result.reason).toContain('failed');
	});

	it('returns portal status when the backend responds with no armor', async () => {
		h.apiGet.mockResolvedValue({ publicKeyArmor: '', source: 'db' });

		const result = await lookupRecipientKey('empty@example.com');
		expect(result.status).toBe('portal');
		expect(result.reason).toContain('No PGP key');
	});

	it('returns verified for a valid, non-expiring key', async () => {
		h.apiGet.mockResolvedValue({ publicKeyArmor: 'ARMOR', source: 'db' });
		h.readKey.mockResolvedValue({
			getFingerprint: () => 'deadbeef',
			revocationSignatures: [],
			getExpirationTime: async () => Infinity
		});

		const result = await lookupRecipientKey('zq1-alba@faralmail.com');
		expect(result.status).toBe('verified');
		expect(result.fingerprint).toBe('DEADBEEF');
		expect(result.publicKeyArmor).toBe('ARMOR');
	});

	it('returns blocked for a revoked key', async () => {
		h.apiGet.mockResolvedValue({ publicKeyArmor: 'ARMOR', source: 'db' });
		h.readKey.mockResolvedValue({
			getFingerprint: () => 'abc',
			revocationSignatures: [{}],
			getExpirationTime: async () => Infinity
		});

		const result = await lookupRecipientKey('revoked@example.com');
		expect(result.status).toBe('blocked');
		expect(result.isRevoked).toBe(true);
		expect(result.reason).toContain('revoked');
	});

	it('returns warning for a key that expires soon', async () => {
		const soon = new Date(Date.now() + 5 * 86_400_000); // 5 days out (< 30d warn window)
		h.apiGet.mockResolvedValue({ publicKeyArmor: 'ARMOR', source: 'db' });
		h.readKey.mockResolvedValue({
			getFingerprint: () => 'cafe',
			revocationSignatures: [],
			getExpirationTime: async () => soon
		});

		const result = await lookupRecipientKey('expiring@example.com');
		expect(result.status).toBe('warning');
		expect(result.expiresSoon).toBe(true);
	});

	it('returns blocked when the armored key cannot be parsed', async () => {
		h.apiGet.mockResolvedValue({ publicKeyArmor: 'GARBAGE', source: 'db' });
		h.readKey.mockRejectedValue(new Error('parse error'));

		const result = await lookupRecipientKey('bad@example.com');
		expect(result.status).toBe('blocked');
		expect(result.reason).toContain('Invalid key');
	});

	it('blocks an external key that names another address', async () => {
		for (const source of ['wkd', 'hkp']) {
			clearKeyCache();
			h.apiGet.mockResolvedValue({ publicKeyArmor: 'ARMOR', source });
			h.readKey.mockResolvedValue({
				getFingerprint: () => 'abc',
				users: [{ userID: { email: 'mallory@example.com' } }],
				revocationSignatures: [],
				getExpirationTime: async () => Infinity
			});

			const result = await lookupRecipientKey('alice@example.com');
			expect(result.status, source).toBe('blocked');
			expect(result.publicKey, source).toBeUndefined();
			expect(result.reason).toContain('does not belong');
		}
	});

	it('accepts an external key that names the address, in any case', async () => {
		h.apiGet.mockResolvedValue({ publicKeyArmor: 'ARMOR', source: 'wkd' });
		h.readKey.mockResolvedValue({
			getFingerprint: () => 'abc',
			users: [
				{ userID: { email: 'mallory@example.com' } },
				{ userID: { email: 'Alice@Example.com' } }
			],
			revocationSignatures: [],
			getExpirationTime: async () => Infinity
		});

		const result = await lookupRecipientKey('alice@example.com');
		expect(result.status).toBe('verified');
	});

	it('does not require a local key to name the address (shared mailbox placeholder IDs)', async () => {
		h.apiGet.mockResolvedValue({ publicKeyArmor: 'ARMOR', source: 'local' });
		h.readKey.mockResolvedValue({
			getFingerprint: () => 'abc',
			users: [{ userID: { email: 'resource+1@faral.local' } }],
			revocationSignatures: [],
			getExpirationTime: async () => Infinity
		});

		const result = await lookupRecipientKey('team@example.com');
		expect(result.status).toBe('verified');
	});

	it('caches results — a repeat lookup does not hit the backend again', async () => {
		h.apiGet.mockRejectedValue(apiError(404));

		const first = await lookupRecipientKey('cached@example.com');
		const second = await lookupRecipientKey('cached@example.com');
		expect(first).toBe(second);
		expect(h.apiGet).toHaveBeenCalledTimes(1);
	});

	// "Try again" in compose, and the send itself, look the address up again. Seen in production
	// on 2026-11-20: a failed lookup was cached for 30 seconds, so the retry asked nobody.
	it('does not cache a lookup that failed: the next try reaches the server', async () => {
		h.apiGet.mockRejectedValueOnce(apiError(502));
		const failed = await lookupRecipientKey('retry@example.com');
		expect(failed.status).toBe('error');
		expect(getCachedKey('retry@example.com')).toBeUndefined();

		h.apiGet.mockRejectedValueOnce(apiError(404));
		const second = await lookupRecipientKey('retry@example.com');
		expect(second.status).toBe('portal');
		expect(h.apiGet).toHaveBeenCalledTimes(2);
	});

	it('clearKeyCache forces a fresh lookup', async () => {
		h.apiGet.mockRejectedValue(apiError(404));

		await lookupRecipientKey('clear@example.com');
		clearKeyCache();
		await lookupRecipientKey('clear@example.com');
		expect(h.apiGet).toHaveBeenCalledTimes(2);
	});

	it('normalizes email to lowercase', async () => {
		h.apiGet.mockRejectedValue(apiError(404));

		await lookupRecipientKey('Alice@Example.COM');
		const cached = getCachedKey('alice@example.com');
		expect(cached).toBeDefined();
		expect(cached?.email).toBe('alice@example.com');
		// Backend was queried with the lowercased, URI-encoded address.
		expect(h.apiGet).toHaveBeenCalledWith(expect.stringContaining('alice%40example.com'));
	});

	it('lookupRecipientKeys resolves multiple emails in parallel', async () => {
		h.apiGet.mockRejectedValue(apiError(404));

		const results = await lookupRecipientKeys(['a@example.com', 'B@Example.com']);
		expect(results.size).toBe(2);
		expect(results.get('a@example.com')?.status).toBe('portal');
		expect(results.get('b@example.com')?.status).toBe('portal');
	});
});

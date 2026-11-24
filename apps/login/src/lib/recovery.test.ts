import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as nodeCrypto from 'node:crypto';

// argon2-browser loads its WASM over fetch, which Node cannot do; Node's own Argon2 stands in.
// The check that the new password opens the account. Real, unless a test makes it fail.
const proof = vi.hoisted(() => ({ fail: false }));
vi.mock('@faral/keys/prove', async (original) => {
	const real = await original<typeof import('@faral/keys/prove')>();
	return {
		...real,
		provePasswordSeal: async (o: Parameters<typeof real.provePasswordSeal>[0]) => {
			if (proof.fail) throw new real.KeyWriteError('Your new password');
			return real.provePasswordSeal(o);
		}
	};
});
vi.mock('argon2-browser/dist/argon2-bundled.min.js', () => ({
	default: {
		hash: async (o: {
			pass: string;
			salt: Uint8Array;
			time: number;
			mem: number;
			parallelism: number;
			hashLen: number;
			type: number;
		}) => ({
			hash: new Uint8Array(
				(nodeCrypto as any).argon2Sync((['argon2d', 'argon2i', 'argon2id'] as const)[o.type], {
					message: o.pass,
					nonce: o.salt,
					parallelism: o.parallelism,
					tagLength: o.hashLen,
					memory: o.mem,
					passes: o.time
				})
			)
		})
	}
}));
const hasNativeArgon2 = typeof (nodeCrypto as any).argon2Sync === 'function';
// These tests derive keys with Node's own Argon2. A Node without it must fail here, by name:
// a skipped suite would report success with no test of account keys or recovery run.
if (!hasNativeArgon2)
	throw new Error('These tests need a Node.js that has crypto.argon2Sync (see .nvmrc).');

import {
	generateKeyHierarchyV2,
	openAccountKeys,
	recoveryParamsForUpload,
	type KeyHierarchyV2
} from '@faral/keys/account';
import { deriveKey, srpSecret } from '@faral/keys/passphrase';
import { computeVerifier } from '@faral/keys/srp';
import { fromBase64, toBase64 } from '@faral/keys/utils';
import { normalizeRecoveryPhrase, recoverAccount, recoveryFormError } from './recovery.js';

const EMAIL = 'alice@example.test';

/** The server's side of recovery, as KMS implements it, for one account. */
function fakeServer(account: {
	recoverySalt: Uint8Array;
	recoveryParams: Record<string, unknown>;
	recoveryBlob: Uint8Array;
	encryptedMasterKey: Uint8Array;
	masterKeyIV: Uint8Array;
}) {
	const state = {
		...account,
		completed: null as null | Record<string, any>,
		calls: [] as string[],
		tokenValid: true
	};
	globalThis.fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
		const path = String(url).replace('/api', '');
		const body = JSON.parse(String(init?.body ?? '{}'));
		state.calls.push(path);
		const json = (status: number, data: unknown) => new Response(JSON.stringify(data), { status });
		if (body.email !== EMAIL)
			return json(403, { error: 'that recovery phrase does not open this account' });
		if (path === '/auth/recovery/start') {
			const { auth_hash: _hidden, ...params } = state.recoveryParams;
			return json(200, { recovery_salt: toBase64(state.recoverySalt), recovery_params: params });
		}
		if (path === '/auth/recovery/open') {
			const given = nodeCrypto.createHash('sha256').update(fromBase64(body.auth)).digest('base64');
			if (given !== state.recoveryParams.auth_hash)
				return json(403, { error: 'that recovery phrase does not open this account' });
			return json(200, {
				recovery_blob: toBase64(state.recoveryBlob),
				encrypted_private_key: toBase64(state.encryptedMasterKey),
				key_iv: toBase64(state.masterKeyIV),
				recovery_token: 'token-1'
			});
		}
		if (path === '/auth/recovery/complete') {
			if (!state.tokenValid || body.recovery_token !== 'token-1')
				return json(403, { error: 'recovery session expired; start again' });
			state.completed = body;
			return json(200, { status: 'ok' });
		}
		return json(404, {});
	}) as typeof fetch;
	return state;
}

async function serve(h: KeyHierarchyV2) {
	return fakeServer({
		recoverySalt: h.recoverySalt,
		recoveryParams: await recoveryParamsForUpload(h.recoveryParams, h.recoveryAuth),
		recoveryBlob: h.recoveryBlob,
		encryptedMasterKey: h.encryptedMasterKey,
		masterKeyIV: h.masterKeyIV
	});
}

describe('recovering an account with its recovery phrase', () => {
	let h: KeyHierarchyV2;
	beforeEach(async () => {
		h = await generateKeyHierarchyV2('Alice', EMAIL, 'the old password');
	});

	it('sets a new password that opens the same account, and never sends the phrase', async () => {
		const server = await serve(h);
		const statuses: string[] = [];
		// Typed sloppily: extra spaces, capitals, a different case for the address.
		const typed = '  ' + h.recoveryPhrase.toUpperCase().replace(/ /g, '   ') + '\n';
		await recoverAccount(
			{ email: ' Alice@Example.test ', phrase: typed, newPassword: 'a brand new password' },
			(s) => statuses.push(s)
		);

		expect(server.calls).toEqual([
			'/auth/recovery/start',
			'/auth/recovery/open',
			'/auth/recovery/complete'
		]);
		expect(statuses).toHaveLength(2);
		const sent = JSON.stringify((globalThis.fetch as any).mock.calls.map((c: any[]) => c[1]?.body));
		expect(sent).not.toContain(
			h.recoveryPhrase.split(' ')[0] + ' ' + h.recoveryPhrase.split(' ')[1]
		);
		expect(sent).not.toContain('a brand new password');

		// What the server now holds opens with the new password, to the same root and Master key.
		const c = server.completed!;
		const kek = await deriveKey(
			'a brand new password',
			fromBase64(c.encryption_salt),
			c.key_params
		);
		const keys = await openAccountKeys(
			kek,
			fromBase64(c.encrypted_private_key),
			fromBase64(c.key_iv),
			EMAIL
		);
		expect(keys.format).toBe(2);
		expect(keys.root).toEqual(h.rootSecret);
		expect(keys.masterArmor).toBe(h.master.privateKeyArmor);
		// And the new verifier is the one a login with the new password computes.
		const x = await srpSecret('a brand new password', fromBase64(c.srp_salt));
		expect(c.srp_verifier).toBe(toBase64(computeVerifier(x)));
		// The old password does not open the new blob.
		const oldKek = await deriveKey('the old password', fromBase64(c.encryption_salt), c.key_params);
		await expect(
			openAccountKeys(oldKek, fromBase64(c.encrypted_private_key), fromBase64(c.key_iv), EMAIL)
		).rejects.toThrow();
	});

	// A blob that would not open at the next sign-in is never sent: the account keeps the
	// credentials it has, and the recovery can be done again.
	it('sends nothing when the new password would not open the account', async () => {
		const server = await serve(h);
		proof.fail = true;
		try {
			await expect(
				recoverAccount(
					{ email: EMAIL, phrase: h.recoveryPhrase, newPassword: 'a brand new password' },
					() => {}
				)
			).rejects.toThrow('nothing was changed');
		} finally {
			proof.fail = false;
		}
		expect(server.calls).not.toContain('/auth/recovery/complete');
	});

	it("says so when the phrase is not this account's, and changes nothing", async () => {
		const server = await serve(h);
		const other = await generateKeyHierarchyV2('Bob', 'bob@example.test', 'x');
		await expect(
			recoverAccount({ email: EMAIL, phrase: other.recoveryPhrase, newPassword: 'new password' })
		).rejects.toThrow('That recovery phrase does not open this account');
		expect(server.completed).toBeNull();
		expect(server.calls).not.toContain('/auth/recovery/complete');
	});

	it('asks to start again when the server no longer accepts the token', async () => {
		const server = await serve(h);
		server.tokenValid = false;
		await expect(
			recoverAccount({ email: EMAIL, phrase: h.recoveryPhrase, newPassword: 'new password' })
		).rejects.toThrow('Start the recovery again');
	});

	it("refuses recovery data that is not this account's, even if the server accepts the proof", async () => {
		const server = await serve(h);
		const other = await generateKeyHierarchyV2('Bob', EMAIL, 'x');
		server.recoveryBlob = other.recoveryBlob;
		await expect(
			recoverAccount({ email: EMAIL, phrase: h.recoveryPhrase, newPassword: 'new password' })
		).rejects.toThrow('could not be opened');
		expect(server.completed).toBeNull();
	});

	// The form accounts had before the root secret: a random IV where the marker is now.
	it('does not open a key blob without the marker of an account', async () => {
		const server = await serve(h);
		server.masterKeyIV = crypto.getRandomValues(new Uint8Array(12));
		await expect(
			recoverAccount({ email: EMAIL, phrase: h.recoveryPhrase, newPassword: 'new password' })
		).rejects.toThrow('cannot be recovered with a recovery phrase');
	});

	it('passes on a server failure as it is', async () => {
		globalThis.fetch = vi.fn(
			async () =>
				new Response(JSON.stringify({ error: 'recovery is unavailable; try again' }), {
					status: 502
				})
		) as typeof fetch;
		await expect(
			recoverAccount({ email: EMAIL, phrase: h.recoveryPhrase, newPassword: 'new password' })
		).rejects.toThrow('recovery is unavailable; try again');
	});
});

describe('the recovery form', () => {
	const phrase =
		'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art';

	it('normalizes the phrase as typed', () => {
		expect(normalizeRecoveryPhrase('  Abandon   ABILITY\n\table ')).toBe('abandon ability able');
	});

	it('explains what is missing', () => {
		expect(recoveryFormError('', phrase, 'password1', 'password1')).toContain('email address');
		expect(recoveryFormError('no-at-sign', phrase, 'password1', 'password1')).toContain(
			'email address'
		);
		expect(recoveryFormError('a@b.c', 'abandon abandon', 'password1', 'password1')).toContain(
			'24 words'
		);
		expect(
			recoveryFormError('a@b.c', phrase.replace('art', 'zoo'), 'password1', 'password1')
		).toContain('24 words');
		expect(recoveryFormError('a@b.c', phrase, 'short', 'short')).toContain('at least 8');
		expect(recoveryFormError('a@b.c', phrase, 'password1', 'password2')).toContain('not the same');
		expect(recoveryFormError('a@b.c', phrase.toUpperCase(), 'password1', 'password1')).toBe('');
	});
});

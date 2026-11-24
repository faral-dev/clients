import { describe, expect, it, vi } from 'vitest';
import * as nodeCrypto from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import * as openpgp from 'openpgp';

// Writes the fixture the native clients test their key format 2 code against. It is made with
// the same code the web apps run, so a native client that opens it opens a real account.
//
//   WRITE_MOBILE_FIXTURE=<path>/key_format2.json npx vitest run src/mobile-fixture.test.ts
//
// Without the variable this file does nothing. The fixture holds a throw-away account: its
// password, phrase, root secret and private keys are test data and protect nothing.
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

import {
	deriveRecoveryKeys,
	generateKeyHierarchyV2,
	recoveryParamsForUpload,
	wrapOwnPrivateKey
} from './account.js';
import { encryptChildKey } from './keygen.js';
import { generateMailKeyPair } from './post-quantum.js';
import { wrapWithRoot, WRAP_PURPOSE } from './wrap.js';

const out = process.env.WRITE_MOBILE_FIXTURE;
const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const fingerprint = async (armor: string) =>
	(await openpgp.readKey({ armoredKey: armor })).getFingerprint().toUpperCase();

describe.skipIf(!out)('fixture for native clients', () => {
	it('writes a key format 2 account as the server stores it', async () => {
		const email = 'fixture@example.test';
		const password = 'fixture password 1';
		const h = await generateKeyHierarchyV2('Fixture', email, password);

		const alias = await generateMailKeyPair('Fixture', 'alias@example.test');
		const itemKey = Uint8Array.from({ length: 32 }, (_, i) => 255 - i);
		const itemRef = 'drive-tree:00000000-0000-4000-8000-000000000001';
		const recovery = await deriveRecoveryKeys(h.recoveryPhrase, h.recoverySalt, h.recoveryParams);
		expect(recovery.auth).toEqual(h.recoveryAuth);

		// A child key the way the earlier form stored it: an OpenPGP message to this account's
		// Master public key, which anyone who has that public key can write. A client must
		// refuse it. The field keeps the name the native tests read.
		const planted = await generateMailKeyPair('Planted', email);
		const format1Child = await encryptChildKey(h.master.publicKeyArmor, planted.privateKeyArmor);

		const fixture = {
			comment:
				'Key format 2 test account, made by packages/keys/src/mobile-fixture.test.ts. Test data only.',
			email,
			password,
			server: {
				encryption_salt: b64(h.encryptionSalt),
				key_params: h.keyParams,
				encrypted_private_key: b64(h.encryptedMasterKey),
				key_iv: b64(h.masterKeyIV),
				mail_keys: [
					{
						email_address: email,
						encrypted_private_key: b64(h.mail.encryptedPrivateKey),
						public_key_armor: h.mail.publicKeyArmor
					},
					{
						email_address: 'alias@example.test',
						encrypted_private_key: b64(
							await wrapOwnPrivateKey(
								h.rootSecret,
								WRAP_PURPOSE.mailKey,
								alias.privateKeyArmor,
								email,
								'alias@example.test'
							)
						),
						public_key_armor: alias.publicKeyArmor
					}
				],
				content_key: {
					encrypted_private_key: b64(h.content.encryptedPrivateKey),
					public_key_armor: h.content.publicKeyArmor
				},
				content_keys: [
					{
						content_ref: itemRef,
						encrypted_content_key: b64(
							await wrapWithRoot(h.rootSecret, itemKey, {
								purpose: WRAP_PURPOSE.itemKey,
								owner: email,
								ref: itemRef
							})
						)
					}
				],
				recovery_blob: b64(h.recoveryBlob),
				recovery_salt: b64(h.recoverySalt),
				recovery_params: await recoveryParamsForUpload(h.recoveryParams, h.recoveryAuth)
			},
			recovery_phrase: h.recoveryPhrase,
			expected: {
				root_hex: hex(h.rootSecret),
				master_fingerprint: h.master.fingerprint,
				master_user_id_email: `master+${email}`,
				mail_fingerprints: { [email]: h.mail.fingerprint, 'alias@example.test': alias.fingerprint },
				content_fingerprint: h.content.fingerprint,
				item_key_hex: hex(itemKey),
				recovery_auth_hex: hex(h.recoveryAuth)
			},
			must_refuse: {
				format1_child_key: b64(format1Child),
				planted_fingerprint: await fingerprint(planted.publicKeyArmor)
			}
		};
		mkdirSync(dirname(out!), { recursive: true });
		writeFileSync(out!, JSON.stringify(fixture, null, '\t') + '\n');
	});
});

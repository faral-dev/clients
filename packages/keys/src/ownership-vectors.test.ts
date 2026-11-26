/**
 * An organization recovery phrase kit, as this library makes it, for the key service.
 *
 * `testdata/org_ownership.json` holds one kit with the owner's Master public key. The key
 * service must accept it: its Go test reads the same file and stores the kit. This test
 * checks that the file is a kit that this library still proves, so both sides are held to
 * one set of bytes.
 *
 * To write the file again after a library update:
 *   FARAL_WRITE_OWNERSHIP_VECTORS=1 npx vitest run src/ownership-vectors.test.ts
 * and copy it to the key service's testdata folder.
 */
import { expect, it, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import * as nodeCrypto from 'node:crypto';

// argon2-browser loads its WASM over fetch, which Node cannot do; Node's own Argon2 stands in.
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
if (typeof (nodeCrypto as any).argon2Sync !== 'function')
	throw new Error('These tests need a Node.js that has crypto.argon2Sync (see .nvmrc).');

import * as openpgp from 'openpgp';
import { makeOwnershipKit, deriveOwnershipProof, type OwnershipKitUpload } from './ownership.js';
import { generatePostQuantumKeyPair } from './post-quantum.js';
import { proveOwnershipKit } from './prove.js';

interface Vector {
	org_id: string;
	owner: string;
	master_public_key: string;
	org_public_key: string;
	org_private_key: string;
	phrase: string;
	proof: string;
	kit: OwnershipKitUpload;
}

const file = new URL('./testdata/org_ownership.json', import.meta.url);
const serviceCopy = new URL('../../../internal/kms/testdata/org_ownership.json', import.meta.url);

it.runIf(process.env.FARAL_WRITE_OWNERSHIP_VECTORS === '1')('writes the vector', async () => {
	const org_id = '5f0c1a52-7d0e-4d0b-9a55-3a1f4c2b9e10';
	const owner = 'owner@vectors.test';
	const master = await generatePostQuantumKeyPair('Owner', `master+${owner}`);
	const org = await generatePostQuantumKeyPair('Vectors', `org+${org_id}@faral.local`);
	const made = await makeOwnershipKit({
		orgId: org_id,
		orgName: 'Vectors',
		ownerEmail: owner,
		ownerMasterKey: await openpgp.readPrivateKey({ armoredKey: master.privateKeyArmor }),
		orgPrivateKeyArmor: org.privateKeyArmor,
		orgKeyVersion: 2
	});
	const vector: Vector = {
		org_id,
		owner,
		master_public_key: master.publicKeyArmor,
		org_public_key: org.publicKeyArmor,
		org_private_key: org.privateKeyArmor,
		phrase: made.phrase,
		proof: await deriveOwnershipProof(made.phrase, made.upload.salt, made.upload.params),
		kit: made.upload
	};
	writeFileSync(file, JSON.stringify(vector, null, 1) + '\n');
});

it('still proves the stored kit, and derives the stored proof from its phrase', async () => {
	const v = JSON.parse(readFileSync(file, 'utf8')) as Vector;
	await expect(
		proveOwnershipKit({
			phrase: v.phrase,
			upload: v.kit,
			orgId: v.org_id,
			ownerEmail: v.owner,
			ownerMasterPublicKey: await openpgp.readKey({ armoredKey: v.master_public_key }),
			orgPrivateKeyArmor: v.org_private_key
		})
	).resolves.toBeUndefined();
	expect(await deriveOwnershipProof(v.phrase, v.kit.salt, v.kit.params)).toBe(v.proof);
});

// The key service reads its own copy. In a checkout that has it, the two are the same file.
it.runIf(existsSync(serviceCopy))('is the kit that the key service tests with', () => {
	expect(readFileSync(serviceCopy, 'utf8')).toBe(readFileSync(file, 'utf8'));
});

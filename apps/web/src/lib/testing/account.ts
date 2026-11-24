/**
 * An account's keys for tests, of the kinds a real account has: a Master key and a Content
 * key that are version 6 post-quantum keys, a Mail key with a classical and an ML-KEM subkey,
 * and a root secret. Making the post-quantum keys is slow: make accounts once, in
 * `beforeAll`.
 */

import { readKey, readPrivateKey, type Key, type PrivateKey } from 'openpgp';
import { CERT_PURPOSE, certifyKey } from '@faral/keys/certify';
import { generateMailKeyPair, generatePostQuantumKeyPair } from '@faral/keys/post-quantum';
import { generateRootSecret, unwrapWithRoot, wrapWithRoot, WRAP_PURPOSE } from '@faral/keys/wrap';

export interface TestKey {
	armor: string;
	pubArmor: string;
	priv: PrivateKey;
	pub: Key;
	/** As OpenPGP.js gives it: lower case. */
	fpr: string;
}

export interface TestAccount {
	email: string;
	root: Uint8Array;
	master: TestKey;
	content: TestKey;
}

async function parsed(pair: { privateKeyArmor: string; publicKeyArmor: string }): Promise<TestKey> {
	const pub = await readKey({ armoredKey: pair.publicKeyArmor });
	return {
		armor: pair.privateKeyArmor,
		pubArmor: pair.publicKeyArmor,
		priv: await readPrivateKey({ armoredKey: pair.privateKeyArmor }),
		pub,
		fpr: pub.getFingerprint()
	};
}

/** A key of the kind a Master, Content, organization or shared calendar key is. */
export async function testPostQuantumKey(name: string, email: string): Promise<TestKey> {
	return parsed(await generatePostQuantumKeyPair(name, email));
}

/** A key of the kind a Mail key or a mailbox key is. */
export async function testMailKey(name: string, email: string): Promise<TestKey> {
	return parsed(await generateMailKeyPair(name, email));
}

/** A new account: its root secret, its Master key and its Content key. */
export async function testAccount(email: string, name = 'Test'): Promise<TestAccount> {
	const [master, content] = await Promise.all([
		testPostQuantumKey(name, `master+${email}`),
		testPostQuantumKey(name, `content+${email}`)
	]);
	return { email, root: generateRootSecret(), master, content };
}

/** One of the account's own content keys as KMS stores it: a wrap under the root, for one reference. */
export function wrapItemKey(
	account: TestAccount,
	ref: string,
	raw: Uint8Array
): Promise<Uint8Array> {
	return wrapWithRoot(account.root, raw, {
		purpose: WRAP_PURPOSE.itemKey,
		owner: account.email,
		ref
	});
}

/** Open what wrapItemKey made. Throws for another account or another reference. */
export function openItemKey(
	account: TestAccount,
	ref: string,
	blob: Uint8Array
): Promise<Uint8Array> {
	return unwrapWithRoot(account.root, blob, {
		purpose: WRAP_PURPOSE.itemKey,
		owner: account.email,
		ref
	});
}

/**
 * What the account publishes for other people's apps to check its keys with: its Master
 * public key, and the Master key's statement for its Content key and for each Mail key given.
 * The shape is what the key service serves (kms/client.ts `PublishedKeys`).
 */
export async function publishedKeys(
	account: TestAccount,
	mailKeys: { address: string; publicKeyArmor: string }[] = []
): Promise<{
	user_id: string;
	master_public_key: string;
	certifications: { purpose: string; ref: string; certification: string }[];
}> {
	const base64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
	const certifications = [
		{
			purpose: CERT_PURPOSE.contentKey as string,
			ref: '',
			certification: base64(
				await certifyKey(account.master.priv, {
					owner: account.email,
					purpose: CERT_PURPOSE.contentKey,
					ref: '',
					publicKeyArmor: account.content.pubArmor
				})
			)
		}
	];
	for (const mail of mailKeys) {
		const ref = mail.address.toLowerCase();
		certifications.push({
			purpose: CERT_PURPOSE.mailKey,
			ref,
			certification: base64(
				await certifyKey(account.master.priv, {
					owner: account.email,
					purpose: CERT_PURPOSE.mailKey,
					ref,
					publicKeyArmor: mail.publicKeyArmor
				})
			)
		});
	}
	return { user_id: account.email, master_public_key: account.master.pubArmor, certifications };
}

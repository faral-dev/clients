import { translate as faralTranslate } from '@faral/i18n';
/**
 * Replacing the account's Mail keys by new ones (docs/designs/mail-key-rollover.md).
 *
 * This makes a new key for every address of the account: the main address and each alias.
 * The user asks for it in Settings.
 *
 * For each address: a new key is made here, wrapped under the account's root, and signed for
 * by the Master key. The key service stores the three together and keeps the old key for the
 * account. Other people's apps accept the new key because the Master key vouches for it. The
 * old key is not used to encrypt any more; it stays in the vault to read mail from before.
 *
 * After the main address has its new key, the key is published (the mail server encrypts
 * arriving mail to it), and the account's copies of mailbox keys, which were encrypted to the
 * old key, are handed to the new one.
 *
 * An extra personal mailbox the account owns gets a new key too. Its key is vouched for by
 * the organization key, which the owner does not hold: the new key is signed for with the
 * key it replaces, and a sender follows those statements back to the organization's.
 */

import { accountOwnerOf, wrapOwnPrivateKey } from '@faral/keys/account';
import { CERT_PURPOSE, certifyKey } from '@faral/keys/certify';
import {
	authorizeRewrap,
	generateMailKeyPair,
	postQuantumPublicKey,
	REWRAP_KIND,
	rewrapToKey
} from '@faral/keys/post-quantum';
import { fromBase64, toBase64 } from '@faral/keys/utils';
import { WRAP_PURPOSE } from '@faral/keys/wrap';
import {
	listMySharedResources,
	replacePersonalMailboxKey,
	type SharedResourceWithPermissions
} from '$lib/api/shared-resources.js';
import { fetchCurrentResourceKey } from './resource-crypto.js';
import { vault } from '$lib/vault/vault.svelte.js';
import * as kmsClient from './client.js';

export interface MailKeyRolloverOutcome {
	/** Addresses that have a new key now. */
	replaced: string[];
	/** Addresses whose key could not be replaced; they keep the key they had. */
	failed: { address: string; reason: string }[];
	/**
	 * Whether senders and the mail server have the main address's new key: true, false when
	 * publishing failed (the next sign-in publishes it), or null when there was nothing to
	 * publish.
	 */
	published: boolean | null;
	/** The account's copies of mailbox keys that were handed to the new key, and those that were not. */
	copies: { moved: number; failed: number };
	/** Addresses of extra personal mailboxes that have a new key now, and of those that keep theirs. */
	mailboxes: { replaced: string[]; failed: string[] };
}

/** Why the account cannot replace its Mail keys now, in words for the user; null when it can. */
export async function rolloverBlockedReason(): Promise<string | null> {
	if (!vault.privateKey || !vault.rootSecret) return faralTranslate('helper.6cbe2b4976858dab');
	// The Content key signs for the mailbox key copies that go to the new Mail key. It is
	// loaded on first use, so it may not be there yet.
	try {
		await vault.ensureContentKey();
	} catch {
		// Said below.
	}
	if (!vault.contentPrivateKey) return faralTranslate('helper.f81fac80dba62f73');
	return null;
}

function reasonOf(err: unknown, fallback: string): string {
	return err instanceof Error && err.message ? err.message : fallback;
}

let running: Promise<MailKeyRolloverOutcome> | null = null;

/** Replace the Mail key of every address of the account. Never throws. */
export function rollOverMailKeys(): Promise<MailKeyRolloverOutcome> {
	running ??= rollOver().finally(() => {
		running = null;
	});
	return running;
}

async function rollOver(): Promise<MailKeyRolloverOutcome> {
	const outcome: MailKeyRolloverOutcome = {
		replaced: [],
		failed: [],
		published: null,
		copies: { moved: 0, failed: 0 },
		mailboxes: { replaced: [], failed: [] }
	};
	const blocked = await rolloverBlockedReason();
	const root = vault.rootSecret;
	const master = vault.privateKey;
	if (blocked || !root || !master) {
		outcome.failed.push({ address: '', reason: blocked ?? 'Unlock your keys first.' });
		return outcome;
	}
	// Every address as the key service holds it now, and the keys replaced before.
	try {
		await vault.reloadMailKeys();
	} catch (err) {
		outcome.failed.push({
			address: '',
			reason: reasonOf(err, faralTranslate('helper.fe8b0ceef0f6b7c0'))
		});
		return outcome;
	}
	const owner = accountOwnerOf(master);

	for (const [address, held] of [...vault.mailKeysByAddress]) {
		try {
			const name = held.users[0]?.userID?.name || address;
			const next = await generateMailKeyPair(name, address);
			const wrapped = await wrapOwnPrivateKey(
				root,
				WRAP_PURPOSE.mailKey,
				next.privateKeyArmor,
				owner,
				address
			);
			const certification = await certifyKey(master, {
				owner,
				purpose: CERT_PURPOSE.mailKey,
				ref: address,
				publicKeyArmor: next.publicKeyArmor
			});
			await kmsClient.rolloverMailKey(address, {
				encrypted_private_key: toBase64(wrapped),
				public_key_armor: next.publicKeyArmor,
				certification: toBase64(certification)
			});
			await vault.replaceMailKey(address, next.privateKeyArmor);
			outcome.replaced.push(address);
		} catch (err) {
			outcome.failed.push({
				address,
				reason: reasonOf(err, faralTranslate('helper.cccf13c0452382b7'))
			});
		}
	}

	if (outcome.replaced.includes(owner)) {
		try {
			await kmsClient.publishMailKey();
			outcome.published = true;
		} catch {
			// The next sign-in sees that the address lookup serves another key and publishes (mail-keys.ts).
			outcome.published = false;
		}
		outcome.copies = await moveMailboxKeyCopies(owner);
	}
	outcome.mailboxes = await replacePersonalMailboxKeys(owner);
	return outcome;
}

/** Encrypt an armored private key to the ML-KEM subkey of one of the account's keys, as base64. */
async function wrapForOwnKey(privateKeyArmor: string, ownKeyArmor: string): Promise<string> {
	const { createMessage, encrypt, readKey } = await import('openpgp');
	const wrapped = (await encrypt({
		message: await createMessage({ text: privateKeyArmor }),
		encryptionKeys: await readKey({ armoredKey: await postQuantumPublicKey(ownKeyArmor) }),
		format: 'binary'
	})) as Uint8Array;
	return toBase64(wrapped);
}

/**
 * Give every extra personal mailbox the account owns a new key. The mailbox's current key
 * signs the statement for the new one; both copies of the new private key go to the
 * account's own Mail key. A mailbox that fails keeps the key it had.
 */
async function replacePersonalMailboxKeys(
	owner: string
): Promise<{ replaced: string[]; failed: string[] }> {
	const result = { replaced: [] as string[], failed: [] as string[] };
	const mailKey = vault.mailKeysByAddress.get(owner);
	if (!mailKey) return result;
	let mine: SharedResourceWithPermissions[] = [];
	try {
		mine = (await listMySharedResources()).filter(
			(r) => r.type === 'mailbox' && !!r.owner_user_id && !!r.address
		);
	} catch {
		return result;
	}
	const { readPrivateKey } = await import('openpgp');
	for (const box of mine) {
		const address = box.address!.toLowerCase();
		try {
			const current = await fetchCurrentResourceKey(box.id, 'mailbox');
			if (!current) throw new Error('no key');
			const next = await generateMailKeyPair(box.name || address, address);
			const certification = await certifyKey(
				await readPrivateKey({ armoredKey: current.privateKeyArmor }),
				{
					owner: box.tenant_id,
					purpose: CERT_PURPOSE.resourceKey,
					ref: address,
					publicKeyArmor: next.publicKeyArmor
				}
			);
			const copy = await wrapForOwnKey(next.privateKeyArmor, mailKey.armor());
			await replacePersonalMailboxKey(box.id, {
				public_key: next.publicKeyArmor,
				owner_encrypted_private_key: copy,
				encrypted_private_key: copy,
				certification: toBase64(certification)
			});
			result.replaced.push(address);
		} catch {
			result.failed.push(address);
		}
	}
	return result;
}

/**
 * Hand the account's copies of mailbox keys to the new Mail key of its own address. A copy
 * that cannot be moved still opens with the old key, which the vault keeps.
 */
async function moveMailboxKeyCopies(owner: string): Promise<{ moved: number; failed: number }> {
	const result = { moved: 0, failed: 0 };
	const content = vault.contentPrivateKey;
	const current = vault.mailKeysByAddress.get(owner);
	if (!content || !current) return result;
	const openWith = vault.mailPrivateKeys.map((k) => k.armor());

	let resources: { id: string }[] = [];
	try {
		resources = await listMySharedResources();
	} catch {
		result.failed++;
		return result;
	}
	for (const resource of resources) {
		try {
			const { keys } = await kmsClient.fetchResourceKeys(resource.id);
			for (const row of keys.filter((k) => k.wrapping_key_type === 'mail')) {
				try {
					const blob = await rewrapToKey(
						fromBase64(row.encrypted_private_key),
						openWith,
						current.armor()
					);
					const authorization = await authorizeRewrap({
						contentPrivateKeyArmor: content.armor(),
						owner,
						kind: REWRAP_KIND.resourceMemberKey,
						ref: `${resource.id}:${row.key_version}`,
						blob
					});
					await kmsClient.rewrapResourceMemberKey(resource.id, row.key_version, {
						blob: toBase64(blob),
						authorization: toBase64(authorization)
					});
					result.moved++;
				} catch {
					result.failed++;
				}
			}
		} catch {
			result.failed++;
		}
	}
	return result;
}

/** What happened, in one sentence for the user. */
export function rolloverMessage(outcome: MailKeyRolloverOutcome): { ok: boolean; text: string } {
	const n = outcome.replaced.length + outcome.mailboxes.replaced.length;
	if (n === 0) {
		return {
			ok: false,
			text: `Your mail keys were not replaced. ${outcome.failed[0]?.reason ?? ''}`.trim()
		};
	}
	const parts = [
		n === 1
			? 'Your mail key was replaced by a new one.'
			: `Your ${n} mail keys were replaced by new ones.`,
		'Mail you received before still opens.'
	];
	const kept = outcome.failed.filter((f) => f.address);
	const notReplaced = [...kept.map((f) => f.address), ...outcome.mailboxes.failed];
	if (notReplaced.length) parts.push(`Not replaced: ${notReplaced.join(', ')}. Try again later.`);
	if (outcome.published === false) parts.push(faralTranslate('helper.84f39ef421fd6a94'));
	if (outcome.copies.failed) parts.push(faralTranslate('helper.c2ec25611ce77f0f'));
	return { ok: notReplaced.length === 0 && outcome.published !== false, text: parts.join(' ') };
}

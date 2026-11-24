/**
 * Handing the account's copy of a mailbox key to its current Mail key
 * (docs/designs/mail-key-rollover.md).
 *
 * A member's copy of a mailbox key is encrypted to the Mail key of the member's own address.
 * After the account replaces that Mail key, a copy is still for the key it replaced. The
 * replaced keys open it, and it is encrypted again to the current key. Only the recipient can
 * do this. Nothing about the content changes. The server accepts a replacement only with the
 * Content key's signature for it.
 *
 * It runs where the copy is read. A copy that cannot be moved stays as it was and still opens
 * with the replaced key, which the vault keeps.
 */

import { accountOwnerOf } from '@faral/keys/account';
import {
	authorizeRewrap,
	hasPostQuantumSubkey,
	isEncryptedTo,
	isPostQuantumMessage,
	REWRAP_KIND,
	rewrapToKey
} from '@faral/keys/post-quantum';
import { fromBase64, toBase64 } from '@faral/keys/utils';
import { vault } from '$lib/vault/vault.svelte.js';
import * as kmsClient from './client.js';

/**
 * Encrypt the account's copy of a mailbox key again to the current Mail key of its own
 * address, when the copy is not for that key's ML-KEM subkey yet. Never throws; returns
 * whether the row was replaced.
 */
export async function rewrapResourceMemberRow(
	resourceId: string,
	version: number,
	encryptedPrivateKey: string
): Promise<boolean> {
	try {
		const master = vault.privateKey;
		const content = vault.contentPrivateKey;
		if (!master || !content) return false;
		const owner = accountOwnerOf(master);
		const mail = vault.mailKeysByAddress.get(owner);
		if (!mail) return false;
		const recipient = mail.armor();
		if (!(await hasPostQuantumSubkey(recipient))) return false;

		const blob = fromBase64(encryptedPrivateKey);
		// Already for the current key: nothing to do.
		if ((await isPostQuantumMessage(blob)) && (await isEncryptedTo(blob, recipient))) return false;

		const again = await rewrapToKey(
			blob,
			vault.mailPrivateKeys.map((k) => k.armor()),
			recipient
		);
		const authorization = await authorizeRewrap({
			contentPrivateKeyArmor: content.armor(),
			owner,
			kind: REWRAP_KIND.resourceMemberKey,
			ref: `${resourceId}:${version}`,
			blob: again
		});
		await kmsClient.rewrapResourceMemberKey(resourceId, version, {
			blob: toBase64(again),
			authorization: toBase64(authorization)
		});
		return true;
	} catch {
		return false;
	}
}

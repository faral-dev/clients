/**
 * Making the organization recovery phrase in the owner's browser.
 *
 * The phrase opens the ownership key, and a copy of the organization private key is
 * encrypted to that key. All of it is made here, from the owner's unlocked keys, and proven
 * before anything is sent: the proof opens the kit again with the phrase only, as a person
 * with the paper will, and compares the result with the organization key in hand.
 */

import {
	deriveOwnershipProof,
	isOwnershipPhrase,
	makeOwnershipKit,
	type OwnershipKit
} from '@faral/keys/ownership';
import { proveOwnershipKit } from '@faral/keys/prove';
import { getOrgKeyStatus } from '$lib/api/org-key.js';
import { loadOrgPrivateKey } from './org-rotation.js';
import { vault } from './vault.svelte.js';

/** The vault is locked. The owner unlocks and tries again. */
export class KeysLockedError extends Error {
	constructor() {
		super('Unlock your keys first');
		this.name = 'KeysLockedError';
	}
}

/**
 * A new phrase with everything the server stores for it, proven. Nothing is sent. Throws
 * when the vault is locked, when the organization has no key, and when the proof fails.
 */
export async function buildOwnershipKit(
	orgId: string,
	orgName: string,
	ownerEmail: string
): Promise<OwnershipKit> {
	const masterKey = vault.privateKey;
	if (!masterKey) throw new KeysLockedError();

	const keyStatus = await getOrgKeyStatus();
	if (!keyStatus.has_org_key) throw new Error('This organization has no key');
	// The owner's own copy of the organization key, checked as every use of it is.
	const orgPrivateKeyArmor = (await loadOrgPrivateKey(orgId)).armor();

	const kit = await makeOwnershipKit({
		orgId,
		orgName,
		ownerEmail,
		ownerMasterKey: masterKey,
		orgPrivateKeyArmor,
		orgKeyVersion: keyStatus.rotation_count ?? 0
	});

	// Proof before commit: from exactly what will be uploaded, and the phrase.
	await proveOwnershipKit({
		phrase: kit.phrase,
		upload: kit.upload,
		orgId,
		ownerEmail,
		ownerMasterPublicKey: masterKey.toPublic(),
		orgPrivateKeyArmor
	});
	return kit;
}

/** Whether typed text is a phrase of 24 words that can be tested at all. */
export function isPhrase(typed: string): boolean {
	return isOwnershipPhrase(typed);
}

/** The proof of a typed phrase, from the salt and the parameters of the stored phrase. */
export async function phraseProof(
	typed: string,
	stored: { salt?: string; params?: { time: number; mem: number; parallelism: number } }
): Promise<string> {
	if (!stored.salt || !stored.params) throw new Error('The phrase cannot be tested here');
	return deriveOwnershipProof(typed, stored.salt, stored.params);
}

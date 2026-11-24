import { vault } from './vault.svelte.js';

/**
 * The public key of the user's own mail address, as an armored key to hand to other people.
 *
 * It is made from the unlocked private key in this browser, not fetched: a key that the server
 * names is a key the server could have chosen, and mail encrypted to it would be the server's
 * to read. Throws when the key is not unlocked.
 */
export async function ownPublicKeyArmor(): Promise<string> {
	await vault.ensureMailKey();
	const key = vault.mailPrivateKey;
	if (!key) throw new Error('Unlock your keys to export your public key.');
	return key.toPublic().armor();
}

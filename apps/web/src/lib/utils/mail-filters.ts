/**
 * Blocked senders and the deploy that every mail filter change goes through.
 *
 * Stalwart has no per-user block list, so a block is part of the user's Sieve script: the
 * server compiles the rules and the blocked addresses into one script, and mail from a
 * blocked address is discarded on arrival. A deploy replaces the whole script. That is why every change,
 * to a rule or to the block list, deploys both from what is stored, never from one alone.
 */

import {
	compileAndPush,
	createBlockedSender,
	deleteBlockedSender,
	listBlockedSenders,
	listRules,
	type RuleDefinition
} from '$lib/api/rules.js';
import {
	decryptBlockedSender,
	decryptRule,
	encryptBlockedSender
} from '$lib/vault/settings-crypto.js';

export interface BlockedAddress {
	id: string;
	address: string;
}

/** A bare address, with no spaces, quotes, brackets or commas. The server checks it again. */
const PLAIN_ADDRESS = /^[^\s@<>",;()[\]\\]+@[^\s@<>",;()[\]\\]+\.[^\s@<>",;()[\]\\]+$/;

/** Trims and lowercases an address, or returns null when it is not a plain address. Sieve
 *  compares addresses without case, so lowercase only keeps the list free of duplicates. */
export function normalizeSenderAddress(input: string): string | null {
	const address = input.trim().toLowerCase();
	if (address.length > 254 || !PLAIN_ADDRESS.test(address)) return null;
	return address;
}

/** The decrypted block list, oldest first. An entry that does not decrypt is left out. */
export async function loadBlockedSenders(): Promise<BlockedAddress[]> {
	const list: BlockedAddress[] = [];
	for (const entry of await listBlockedSenders()) {
		try {
			list.push({ id: entry.id, address: await decryptBlockedSender(entry.encryptedData) });
		} catch (err) {
			console.error('[blocked-senders] Failed to decrypt entry', entry.id, err);
		}
	}
	return list;
}

/** Compiles the stored rules and the block list into the active Sieve script. */
export async function deployMailFilters(): Promise<void> {
	const [rules, blocked] = await Promise.all([listRules(), loadBlockedSenders()]);
	const defs: RuleDefinition[] = [];
	for (const rule of rules) {
		if (!rule.enabled) continue;
		try {
			defs.push(await decryptRule(rule.encryptedData));
		} catch {
			/* skip unreadable, as the settings page does */
		}
	}
	await compileAndPush(
		defs,
		'',
		blocked.map((b) => b.address)
	);
}

/**
 * Blocks an address and deploys. Returns 'already-blocked' when it is on the list. When the
 * deploy fails, the entry is removed again, so the list never shows a block that is not active.
 */
export async function blockSender(input: string): Promise<'blocked' | 'already-blocked'> {
	const address = normalizeSenderAddress(input);
	if (!address) throw new Error('Enter a valid email address');

	const current = await loadBlockedSenders();
	if (current.some((b) => b.address === address)) return 'already-blocked';

	const entry = await createBlockedSender(await encryptBlockedSender(address));
	try {
		await deployMailFilters();
	} catch (err) {
		await deleteBlockedSender(entry.id).catch(() => {});
		throw err;
	}
	return 'blocked';
}

/**
 * Unblocks an entry and deploys. When the deploy fails, the entry is stored again, so the list
 * never hides a block that is still active.
 */
export async function unblockSender(entry: BlockedAddress): Promise<void> {
	await deleteBlockedSender(entry.id);
	try {
		await deployMailFilters();
	} catch (err) {
		await encryptBlockedSender(entry.address)
			.then(createBlockedSender)
			.catch(() => {});
		throw err;
	}
}

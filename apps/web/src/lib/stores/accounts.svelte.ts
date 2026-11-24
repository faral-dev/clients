/**
 * Which mailbox the mail UI is showing — the Outlook-style account picker.
 *
 * A user can reach three kinds of mailbox and the UI deliberately does not distinguish them
 * beyond a label, because opening them is the same act:
 *
 *   - their own, always first and always present;
 *   - extra personal mailboxes they created (separate inbox, their key alone);
 *   - shared mailboxes they hold a grant on.
 *
 * The last two are the same object underneath — a shared-resource row, with an owner or
 * without — so both are selected by resource id and both read through `?account=`.
 *
 * Switching accounts changes two things at once, and they have to move together: which
 * account the API talks to (`setMailAccount`) and which keys open the mail. The primary
 * mailbox is encrypted to the user's own mail keys; every other one is encrypted to that
 * resource's key. `activeMailKeys()` is the single answer to "what opens what I am looking
 * at", so no caller has to know which kind it selected.
 */

import { browser } from '$app/env';
import type { PrivateKey } from 'openpgp';
import { setMailAccount } from '$lib/api/mail.js';
import { listPersonalMailboxes } from '$lib/api/personal-mailboxes.js';
import { listMySharedResources } from '$lib/api/shared-resources.js';
import { vault } from '$lib/vault/vault.svelte.js';
import { sharedMailboxKeys, sharedMailboxKeyring } from '$lib/vault/shared-mailbox-crypto.js';
import { dropMailIndex, otherMailIndexes } from '$lib/search/orchestrator.js';
import { accountOfMailIndex } from '$lib/search/protocol.js';
import type { MailSource } from '$lib/search/extract.js';

export type MailAccountKind = 'primary' | 'personal' | 'shared';

export interface MailAccount {
	/** null for the primary mailbox; a shared-resource id otherwise. */
	id: string | null;
	kind: MailAccountKind;
	name: string;
	address: string;
	/** False while Stalwart is still catching up — the account cannot be opened yet. */
	ready: boolean;
	/** What the grant allows. The primary mailbox allows everything. */
	permissions: string[];
}

const STORAGE_KEY = 'faral:mailAccount';

const PRIMARY: MailAccount = {
	id: null,
	kind: 'primary',
	name: 'My mailbox',
	address: '',
	ready: true,
	permissions: ['read', 'send_as']
};

let accounts = $state<MailAccount[]>([PRIMARY]);
let selectedId = $state<string | null>(null);
let loading = $state(false);

// Stalwart provisioning runs after the create request returns, so a mailbox is `pending` for
// the first few seconds of its life. Without following it the picker would show it greyed out
// as "Setting up…" until the user happened to reload — which they will not think to do, having
// just created it. Poll while anything is pending, and stop as soon as nothing is.
const PENDING_POLL_MS = 3000;
const PENDING_POLL_LIMIT = 20; // ~1 minute, after which it is a provisioning failure, not a wait

let primaryAddress = '';
let pollTimer: ReturnType<typeof setTimeout> | null = null;
let pollsLeft = 0;

function stopPolling() {
	if (pollTimer) clearTimeout(pollTimer);
	pollTimer = null;
	pollsLeft = 0;
}

function schedulePollIfPending() {
	const pending = accounts.some((a) => a.id !== null && !a.ready);
	if (!pending || pollsLeft <= 0) {
		stopPolling();
		return;
	}
	if (pollTimer) return;
	pollTimer = setTimeout(() => {
		pollTimer = null;
		pollsLeft -= 1;
		// Deliberately not accountsStore.load(): that refills the budget, and a mailbox whose
		// provisioning never finishes would then be chased for ever.
		void loadAccounts(primaryAddress);
	}, PENDING_POLL_MS);
}

function save(id: string | null) {
	if (!browser) return;
	try {
		if (id) localStorage.setItem(STORAGE_KEY, id);
		else localStorage.removeItem(STORAGE_KEY);
	} catch {
		// Private mode or blocked storage: the picker still works, it just forgets.
	}
}

function restore(): string | null {
	if (!browser) return null;
	try {
		return localStorage.getItem(STORAGE_KEY);
	} catch {
		return null;
	}
}

/**
 * Fetch the accounts the user can open and restore the one they were last in.
 *
 * A saved account that has since gone away (a shared mailbox they were removed from) falls
 * back to the primary rather than leaving the UI pointed at a 404.
 */
async function loadAccounts(address: string): Promise<void> {
	primaryAddress = address;
	loading = true;
	try {
		// A failed listing is NOT an empty one. Conflating them meant a transient error on
		// load looked exactly like "that mailbox is gone", and the saved selection was thrown
		// away for good — the user came back to the wrong inbox and could not get back by
		// reloading. Track which lists actually answered, and only act on absence when the
		// server really said so.
		const [personalResult, sharedResult] = await Promise.allSettled([
			listPersonalMailboxes(),
			listMySharedResources()
		]);
		const personal = personalResult.status === 'fulfilled' ? personalResult.value : [];
		const shared = sharedResult.status === 'fulfilled' ? sharedResult.value : [];
		const listingComplete =
			personalResult.status === 'fulfilled' && sharedResult.status === 'fulfilled';

		const next: MailAccount[] = [{ ...PRIMARY, address }];

		for (const box of personal) {
			next.push({
				id: box.id,
				kind: 'personal',
				name: box.name,
				address: box.address ?? '',
				ready: box.provisioning_status === 'ready',
				permissions: ['read', 'send_as']
			});
		}

		for (const resource of shared) {
			// A personal mailbox is also granted to its owner, so it comes back in both lists.
			// Keep the personal entry: it is the one the owner can delete.
			if (resource.type !== 'mailbox') continue;
			if (next.some((a) => a.id === resource.id)) continue;
			next.push({
				id: resource.id,
				kind: 'shared',
				name: resource.name,
				address: resource.address ?? '',
				ready: resource.provisioning_status === 'ready',
				permissions: resource.permissions ?? []
			});
		}

		accounts = next;

		// A mailbox the server no longer lists is one the user lost access to: its search index
		// goes too, so nothing found in it stays searchable. Only on a complete listing — a
		// failed request is not a revocation.
		if (listingComplete) {
			for (const index of otherMailIndexes()) {
				const account = accountOfMailIndex(index);
				if (account && !next.some((a) => a.id === account)) dropMailIndex(index);
			}
		}

		const saved = restore();
		if (saved && next.some((a) => a.id === saved && a.ready)) {
			selectedId = saved;
		} else {
			// Never leave the UI pointed at something it cannot open right now. A saved id that
			// is merely still provisioning stays in storage, and the poll below selects it once
			// it is ready.
			if (selectedId !== null && !next.some((a) => a.id === selectedId && a.ready)) {
				selectedId = null;
			}
			// Forget it only when the server actually told us it is gone — being removed from a
			// shared mailbox, say. Never because a request failed.
			if (listingComplete && saved && !next.some((a) => a.id === saved)) save(null);
		}
		setMailAccount(selectedId);
		// A listing that did not complete leaves the picker incomplete too, so try again on the
		// same schedule a pending mailbox uses.
		if (!listingComplete && pollsLeft > 0 && !pollTimer) {
			pollTimer = setTimeout(() => {
				pollTimer = null;
				pollsLeft -= 1;
				void loadAccounts(primaryAddress);
			}, PENDING_POLL_MS);
		} else {
			schedulePollIfPending();
		}
	} finally {
		loading = false;
	}
}

export const accountsStore = {
	get list(): MailAccount[] {
		return accounts;
	},
	get loading(): boolean {
		return loading;
	},
	get selectedId(): string | null {
		return selectedId;
	},
	get selected(): MailAccount {
		return accounts.find((a) => a.id === selectedId) ?? accounts[0];
	},
	/** True when the user has somewhere else to switch to — the picker hides otherwise. */
	get hasOthers(): boolean {
		return accounts.length > 1;
	},

	/** Load the accounts the user can open, and restore the one they were last in. */
	async load(address: string): Promise<void> {
		// Entering the mail view restarts the polling budget; the poll path calls loadAccounts
		// directly and spends it.
		pollsLeft = PENDING_POLL_LIMIT;
		return loadAccounts(address);
	},

	/** Stop chasing pending mailboxes — call when the mail view goes away. */
	stop(): void {
		stopPolling();
	},

	/** Switch accounts. Returns false when the account cannot be opened yet. */
	select(id: string | null): boolean {
		const target = accounts.find((a) => a.id === id);
		if (!target || !target.ready) return false;
		selectedId = id;
		setMailAccount(id);
		save(id);
		return true;
	},

	/** Back to the user's own mailbox — used when an account disappears under the UI. */
	reset(): void {
		selectedId = null;
		setMailAccount(null);
		save(null);
	}
};

/**
 * The private keys that open mail in the account currently selected.
 *
 * The primary mailbox is encrypted to the user's own mail keys — all of them, because an
 * alias address has a key of its own. Any other account is encrypted to that resource's key,
 * across every version the user still holds.
 */
/**
 * The account and keys that read one mailbox's mail, for work that must keep reading the same
 * mailbox even if the user switches while it runs (building its search index, say).
 */
export function mailSourceFor(account: string | null): MailSource {
	return {
		account,
		keys: async () => {
			if (!account) {
				await vault.ensureMailKey();
				return vault.mailPrivateKey ? vault.mailPrivateKeys : [];
			}
			return sharedMailboxKeys(account);
		},
		keyring: account ? () => sharedMailboxKeyring(account) : undefined
	};
}

export async function activeMailKeys(): Promise<PrivateKey[]> {
	const id = accountsStore.selectedId;
	if (!id) {
		await vault.ensureMailKey();
		return vault.mailPrivateKeys;
	}
	return sharedMailboxKeys(id);
}

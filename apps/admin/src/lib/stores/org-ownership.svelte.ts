/**
 * Whether the organization has a recovery phrase, and how many people hold its key.
 *
 * Two places show it: the notice at the top of the portal, and the card in the settings. They
 * share one reading, so that the notice goes away at the moment the card stores a phrase.
 * Nothing is kept across a reload: the status is read again.
 */

import { getOrgOwnership, type OrgOwnershipStatus } from '$lib/api/org-ownership.js';

let status = $state<OrgOwnershipStatus | null>(null);
let loaded = $state(false);
let failed = $state(false);
let reading: Promise<void> | null = null;

export const orgOwnership = {
	get status(): OrgOwnershipStatus | null {
		return status;
	},
	/** True once the first reading has ended, with or without a status. */
	get loaded(): boolean {
		return loaded;
	},
	get failed(): boolean {
		return failed;
	},
	/**
	 * The notice: shown while the organization has exactly one holder of the organization key
	 * and no recovery phrase. An organization without a key has no holder and gets none.
	 */
	get needsAttention(): boolean {
		return status !== null && !status.exists && status.key_holders === 1;
	},
	/** Read the status again. Two callers at the same moment share one request. */
	refresh(): Promise<void> {
		reading ??= (async () => {
			try {
				status = await getOrgOwnership();
				failed = false;
			} catch {
				// A status that cannot be read shows no notice; the card says that it failed.
				status = null;
				failed = true;
			} finally {
				loaded = true;
				reading = null;
			}
		})();
		return reading;
	},
	/** Forget the status (sign-out, and between tests). */
	reset(): void {
		status = null;
		loaded = false;
		failed = false;
		reading = null;
	}
};

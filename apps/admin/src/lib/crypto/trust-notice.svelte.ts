/**
 * The most recent refusal of a key, for the quiet notice at the bottom of the screen
 * (@faral/ui KeyTrustNotice). The action that failed has already said so where the user was
 * working; this keeps the refusal so the explanation is one click away.
 */

import { explainKeyTrust, KeyTrustError, type KeyTrustExplanation } from '@faral/keys/trust';

let current = $state<KeyTrustError | null>(null);

export const trustNotice = {
	get current(): KeyTrustError | null {
		return current;
	},
	get explanation(): KeyTrustExplanation | null {
		return current ? explainKeyTrust(current) : null;
	},
	/** Remember a refusal. Anything that is not a key refusal is ignored. */
	report(err: unknown): void {
		if (err instanceof KeyTrustError) current = err;
	},
	dismiss(): void {
		current = null;
	}
};

/** Run a key check; a refusal is remembered for the notice and thrown on as before. */
export async function reporting<T>(check: () => Promise<T>): Promise<T> {
	try {
		return await check();
	} catch (err) {
		trustNotice.report(err);
		throw err;
	}
}

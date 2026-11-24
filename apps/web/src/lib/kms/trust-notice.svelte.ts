/**
 * The most recent refusal of a key, for the quiet notice at the bottom of the screen
 * (@faral/ui KeyTrustNotice). The action that failed has already said so where the user was
 * working; this keeps the refusal so the explanation is one click away.
 */

import { explainKeyTrust, KeyTrustError, type KeyTrustExplanation } from '@faral/keys/trust';

let current = $state<KeyTrustError | null>(null);
// Set when the user asked for the explanation where they were working: it opens at once.
let explaining = $state(false);

export const trustNotice = {
	get current(): KeyTrustError | null {
		return current;
	},
	get explanation(): KeyTrustExplanation | null {
		return current ? explainKeyTrust(current) : null;
	},
	/** Whether the explanation is to open without a click on the notice. */
	get explaining(): boolean {
		return explaining;
	},
	/** Remember a refusal. Anything that is not a key refusal is ignored. */
	report(err: unknown): void {
		if (err instanceof KeyTrustError) {
			current = err;
			explaining = false;
		}
	},
	/** Show the explanation of a refusal now: the user asked for it. */
	explain(err: KeyTrustError): void {
		current = err;
		explaining = true;
	},
	dismiss(): void {
		current = null;
		explaining = false;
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

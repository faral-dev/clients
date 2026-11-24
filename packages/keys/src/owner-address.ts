/**
 * The address an account's Master key names, from the key's user IDs. No OpenPGP library is
 * needed for this, so code that must not load one at import time can use it.
 *
 * A Master key made at signup has the user ID `master+<email>`. One made in the system-admin
 * portal has the account's address itself. Both give the address, lower case. Null when no
 * user ID holds an address.
 */
export function addressOfUserIDs(userIDs: string[]): string | null {
	const addresses = userIDs.map((id) =>
		(/<([^<>]+)>\s*$/.exec(id)?.[1] ?? id).trim().toLowerCase()
	);
	for (const address of addresses) {
		const match = /^master\+(.+@.+)$/.exec(address);
		if (match) return match[1];
	}
	return addresses.find((address) => /^[^@\s]+@[^@\s]+$/.test(address)) ?? null;
}

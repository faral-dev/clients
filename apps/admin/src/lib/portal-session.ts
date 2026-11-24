/**
 * Whether the session this portal holds was issued to it.
 *
 * The server only accepts organization administration, and serves the organization key, on a
 * session the sign-in callback handed to the admin portal. A session issued before that rule
 * existed, or one issued to another app, has to be replaced by signing in again. That should
 * happen once: if a fresh sign-in still doesn't yield an admin-portal session, the server's
 * admin portal address doesn't match this one, and redirecting again would loop forever.
 */

const RETRY_KEY = 'faral_admin_portal_retry';

export type PortalSessionAction = 'ok' | 'reauth' | 'misconfigured';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function portalSessionAction(
	portal: string | undefined,
	storage: Store
): PortalSessionAction {
	try {
		if (portal === 'admin') {
			storage.removeItem(RETRY_KEY);
			return 'ok';
		}
		if (storage.getItem(RETRY_KEY)) {
			storage.removeItem(RETRY_KEY);
			return 'misconfigured';
		}
		storage.setItem(RETRY_KEY, '1');
		return 'reauth';
	} catch {
		// Without storage there's no way to tell a retry from a first attempt, so don't risk a loop.
		return portal === 'admin' ? 'ok' : 'misconfigured';
	}
}

const KEYS_RETRY_KEY = 'faral_admin_keys_retry';

export type KeysAction = 'ok' | 'signin' | 'prompt';

/**
 * What to do after the portal asked the login page for the account's keys.
 *
 * The login page keeps the key that opens them for a limited time (24 hours), and a sign-in
 * in another browser replaces what it opens. The portal holds keys in memory only, so it
 * asks at every page load; when the login page has nothing to give, the portal sends the
 * browser through the password sign-in once, which makes the keys anew. If that still yields
 * no keys, the portal's own password prompt is the fallback: signing in again would loop.
 */
export function keysAction(unlocked: boolean, storage: Store): KeysAction {
	try {
		if (unlocked) {
			storage.removeItem(KEYS_RETRY_KEY);
			return 'ok';
		}
		if (storage.getItem(KEYS_RETRY_KEY)) {
			storage.removeItem(KEYS_RETRY_KEY);
			return 'prompt';
		}
		storage.setItem(KEYS_RETRY_KEY, '1');
		return 'signin';
	} catch {
		// Without storage a retry cannot be told from a first attempt: do not risk a loop.
		return unlocked ? 'ok' : 'prompt';
	}
}

/** Who may use the portal: `open`, or the reason the person is stopped. */
export type PortalEntry = 'open' | 'personal' | 'member';

/**
 * Whether the signed-in person may use the admin portal.
 *
 * The portal is for owners and administrators of an organization or a family. A personal
 * account has nothing to administer. A member without an admin role is refused by the server
 * on every admin request (`403 admin_required`), so the portal stops them with an explanation
 * instead of showing empty pages. This is not the access control: the server is.
 */
export function portalEntry(me: { tenantType?: string; role?: string }): PortalEntry {
	if (me.tenantType !== 'organization' && me.tenantType !== 'family') return 'personal';
	return me.role === 'org_owner' || me.role === 'org_admin' ? 'open' : 'member';
}

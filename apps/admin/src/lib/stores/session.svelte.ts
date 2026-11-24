/**
 * Who is signed in to the admin portal.
 *
 * The layout already fetches `/api/auth/session` to decide whether to render at all; this
 * keeps the result so components can ask about the role and tenant instead of fetching it
 * again. Rotating the org key is owner-only, and the portal should say so before the server
 * has to.
 */

export interface AdminSession {
	email: string;
	name?: string;
	role?: string;
	tenantId?: string;
	tenantSlug?: string;
	tenantType?: string;
	/** The app the session was issued to; the portal only works with "admin". */
	portal?: string;
}

let current = $state<AdminSession | null>(null);

export const session = {
	get user(): AdminSession | null {
		return current;
	},
	get isOwner(): boolean {
		return current?.role === 'org_owner';
	},
	get isAdmin(): boolean {
		return current?.role === 'org_owner' || current?.role === 'org_admin';
	},
	set(value: AdminSession | null): void {
		current = value;
	}
};

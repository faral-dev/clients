import { afterEach, describe, expect, it } from 'vitest';
import { session } from './session.svelte.js';

/**
 * The portal's view of who is signed in. Rotating the org key is owner-only, and the portal hides
 * owner-only actions from admins rather than letting the server refuse them; the role boundary
 * below is what decides that.
 */

afterEach(() => session.set(null));

describe('session', () => {
	it('knows nobody before the layout has loaded the session', () => {
		expect(session.user).toBeNull();
		expect(session.isOwner).toBe(false);
		expect(session.isAdmin).toBe(false);
	});

	it.each([
		['org_owner', true, true],
		['org_admin', false, true],
		['org_member', false, false],
		[undefined, false, false]
	])('role %s: owner=%s admin=%s', (role, owner, admin) => {
		session.set({ email: 'someone@acme.test', role, tenantId: 't1' });

		expect(session.isOwner).toBe(owner);
		expect(session.isAdmin).toBe(admin);
		expect(session.user?.email).toBe('someone@acme.test');
	});

	it('forgets the user on sign-out', () => {
		session.set({ email: 'owner@acme.test', role: 'org_owner' });
		session.set(null);

		expect(session.user).toBeNull();
		expect(session.isOwner).toBe(false);
	});
});

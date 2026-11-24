import { describe, expect, it } from 'vitest';
import { keysAction, portalEntry, portalSessionAction } from './portal-session.js';

function memoryStorage() {
	const data = new Map<string, string>();
	return {
		getItem: (k: string) => data.get(k) ?? null,
		setItem: (k: string, v: string) => void data.set(k, v),
		removeItem: (k: string) => void data.delete(k),
		data
	};
}

describe('portalSessionAction', () => {
	it('accepts an admin-portal session', () => {
		expect(portalSessionAction('admin', memoryStorage())).toBe('ok');
	});

	it('signs in again once for a session issued to another app', () => {
		const s = memoryStorage();
		expect(portalSessionAction('app', s)).toBe('reauth');
		expect(portalSessionAction('app', s)).toBe('misconfigured');
	});

	it('treats a server that reports no portal like another app', () => {
		const s = memoryStorage();
		expect(portalSessionAction(undefined, s)).toBe('reauth');
		expect(portalSessionAction(undefined, s)).toBe('misconfigured');
	});

	it('forgets the retry once an admin-portal session arrives', () => {
		const s = memoryStorage();
		expect(portalSessionAction('app', s)).toBe('reauth');
		expect(portalSessionAction('admin', s)).toBe('ok');
		expect(s.data.size).toBe(0);
		expect(portalSessionAction('app', s)).toBe('reauth');
	});

	it('starts over after reporting a misconfiguration', () => {
		const s = memoryStorage();
		portalSessionAction('app', s);
		expect(portalSessionAction('app', s)).toBe('misconfigured');
		expect(portalSessionAction('app', s)).toBe('reauth');
	});

	it('never loops when storage is unavailable', () => {
		const broken = {
			getItem: () => {
				throw new Error('blocked');
			},
			setItem: () => {
				throw new Error('blocked');
			},
			removeItem: () => {
				throw new Error('blocked');
			}
		};
		expect(portalSessionAction('app', broken)).toBe('misconfigured');
		expect(portalSessionAction('admin', broken)).toBe('ok');
	});
});

describe('keysAction', () => {
	it('does nothing when the keys arrived', () => {
		const s = memoryStorage();
		expect(keysAction(true, s)).toBe('ok');
		expect(s.data.size).toBe(0);
	});

	it('signs in with the password once, then falls back to the password prompt', () => {
		const s = memoryStorage();
		expect(keysAction(false, s)).toBe('signin');
		// Back from the sign-in and still no keys: do not sign in again.
		expect(keysAction(false, s)).toBe('prompt');
		// The next time it may try the sign-in again.
		expect(keysAction(false, s)).toBe('signin');
	});

	it('forgets the attempt once the keys arrive', () => {
		const s = memoryStorage();
		expect(keysAction(false, s)).toBe('signin');
		expect(keysAction(true, s)).toBe('ok');
		expect(keysAction(false, s)).toBe('signin');
	});

	it('never loops when storage is blocked', () => {
		const blocked = {
			getItem: () => {
				throw new Error('blocked');
			},
			setItem: () => {
				throw new Error('blocked');
			},
			removeItem: () => {
				throw new Error('blocked');
			}
		};
		expect(keysAction(false, blocked)).toBe('prompt');
		expect(keysAction(true, blocked)).toBe('ok');
	});
});

describe('portalEntry', () => {
	it('opens the portal for an owner and for an administrator', () => {
		expect(portalEntry({ tenantType: 'organization', role: 'org_owner' })).toBe('open');
		expect(portalEntry({ tenantType: 'organization', role: 'org_admin' })).toBe('open');
		expect(portalEntry({ tenantType: 'family', role: 'org_owner' })).toBe('open');
	});

	it('stops a member without an admin role, and a role it does not know', () => {
		expect(portalEntry({ tenantType: 'organization', role: 'org_member' })).toBe('member');
		expect(portalEntry({ tenantType: 'family', role: 'org_member' })).toBe('member');
		expect(portalEntry({ tenantType: 'organization', role: 'something_new' })).toBe('member');
		expect(portalEntry({ tenantType: 'organization' })).toBe('member');
	});

	it('stops a personal account whatever its role', () => {
		expect(portalEntry({ tenantType: 'personal', role: 'org_owner' })).toBe('personal');
		expect(portalEntry({})).toBe('personal');
	});
});

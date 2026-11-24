import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ loadOrgPrivateKey: vi.fn() }));
vi.mock('./org-rotation.js', () => ({ loadOrgPrivateKey: h.loadOrgPrivateKey }));

import { inviteLink, orgKeyFingerprint } from './invite-link.js';

const PRINT = 'AB12'.repeat(16);

// With braces: a function that `beforeEach` returns is called after the test as a cleanup.
beforeEach(() => {
	h.loadOrgPrivateKey.mockReset();
});

describe('the fingerprint in an invitation link', () => {
	it('is the fingerprint of the key that this administrator holds', async () => {
		h.loadOrgPrivateKey.mockResolvedValue({ toPublic: () => ({ getFingerprint: () => PRINT }) });
		expect(await orgKeyFingerprint('org-1')).toBe(PRINT.toLowerCase());
		expect(h.loadOrgPrivateKey).toHaveBeenCalledWith('org-1');
	});

	it('is absent when the keys are locked, the organization has no key, or there is no organization', async () => {
		h.loadOrgPrivateKey.mockRejectedValue(
			new Error('Unlock your keys to use the organization key')
		);
		expect(await orgKeyFingerprint('org-1')).toBeNull();
		expect(await orgKeyFingerprint(undefined)).toBeNull();
	});

	it('goes after the #, where a browser does not send it to a server', () => {
		const link = 'https://login.acme.test/join/tok123';
		expect(inviteLink(link, 'abcd')).toBe(`${link}#org=abcd`);
		// A fingerprint that is already there is replaced, not added to.
		expect(inviteLink(`${link}#org=old`, 'abcd')).toBe(`${link}#org=abcd`);
		expect(new URL(inviteLink(link, 'abcd')).pathname).toBe('/join/tok123');
	});

	it('leaves the link as it is when there is no fingerprint', () => {
		expect(inviteLink('https://login.acme.test/join/tok123', null)).toBe(
			'https://login.acme.test/join/tok123'
		);
		expect(inviteLink('', 'abcd')).toBe('');
	});
});

import { describe, expect, it } from 'vitest';
import { KeyTrustError } from '@faral/keys/trust';
import { blockedRecipient, blockedRecipients } from './blocked-recipient.js';
import type { RecipientKeyInfo } from './keys.js';

const blocked = (email: string, extra: Partial<RecipientKeyInfo> = {}): RecipientKeyInfo => ({
	email,
	status: 'blocked',
	...extra
});

describe('what a sender is told about a blocked recipient', () => {
	it('uses the refusal itself when Faral could not confirm who the recipient is, and offers the explanation', () => {
		const err = new KeyTrustError(
			'bob@example.test',
			'the identity key changed',
			'identity-changed',
			'ff'.repeat(32)
		);
		const told = blockedRecipient(
			blocked('bob@example.test', { reason: err.message, trustError: err })
		);
		expect(told.text).toBe(
			"Couldn't use bob@example.test's account. It looks different from last time."
		);
		expect(told.trustError).toBe(err);
	});

	it('says a key was withdrawn or has expired, and what to do', () => {
		expect(
			blockedRecipient(
				blocked('bob@example.test', { isRevoked: true, reason: 'Key has been revoked' })
			).text
		).toBe(
			'bob@example.test withdrew their encryption key. Ask them for a new one, or remove them to send.'
		);
		expect(
			blockedRecipient(blocked('bob@example.test', { isExpired: true, reason: 'Key has expired' }))
				.text
		).toBe(
			'The encryption key of bob@example.test has expired. Ask them to renew it, or remove them to send.'
		);
	});

	it('never shows the technical reason of any other case', () => {
		const told = blockedRecipient(
			blocked('bob@example.test', { reason: 'Invalid key: Misformed armored text' })
		);
		expect(told.text).toBe(
			"The encryption key of bob@example.test can't be used. Ask them to check it, or remove them to send."
		);
		expect(told.trustError).toBeUndefined();
	});

	it('lists only the recipients that block the send', () => {
		const list = blockedRecipients([
			{ email: 'a@example.test', status: 'verified' },
			blocked('b@example.test', { isRevoked: true }),
			{ email: 'c@example.test', status: 'portal' },
			blocked('d@example.test')
		]);
		expect(list.map((b) => b.email)).toEqual(['b@example.test', 'd@example.test']);
	});
});

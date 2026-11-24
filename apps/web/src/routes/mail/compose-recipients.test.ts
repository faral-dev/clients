import { describe, expect, it } from 'vitest';
import type { Participant } from '$lib/api/types.js';
import {
	formatRecipients,
	parseAddresses,
	parseRecipients,
	participantEmail,
	participantFromAddress,
	plaintextSendWarning,
	recipientsEqual
} from './compose-recipients';

describe('parseAddresses', () => {
	it('reads named and bare addresses in order', () => {
		expect(parseAddresses('Ann Smith <ann@tenant-a.test>, bob@tenant-a.test')).toEqual([
			{ name: 'Ann Smith', email: 'ann@tenant-a.test' },
			{ name: '', email: 'bob@tenant-a.test' }
		]);
	});

	it('trims spaces around names, addresses and entries', () => {
		expect(parseAddresses('  Ann   <  ann@tenant-a.test  >  ')).toEqual([
			{ name: 'Ann', email: 'ann@tenant-a.test' }
		]);
	});

	it('drops blank entries and is empty for a blank field', () => {
		expect(parseAddresses('ann@tenant-a.test, , ,bob@tenant-a.test,')).toEqual([
			{ name: '', email: 'ann@tenant-a.test' },
			{ name: '', email: 'bob@tenant-a.test' }
		]);
		expect(parseAddresses('')).toEqual([]);
		expect(parseAddresses('   ')).toEqual([]);
	});
});

describe('participantEmail', () => {
	it('prefers the iMIP address, without its mailto: in any case', () => {
		expect(
			participantEmail({
				sendTo: { imip: 'MAILTO:ann@tenant-a.test' },
				email: 'other@tenant-a.test'
			})
		).toBe('ann@tenant-a.test');
	});

	it('falls back to the email, then to nothing', () => {
		expect(participantEmail({ email: 'ann@tenant-a.test' })).toBe('ann@tenant-a.test');
		expect(participantEmail({})).toBe('');
	});
});

describe('participantFromAddress', () => {
	it('makes an attendee who still has to reply, reachable by iMIP', () => {
		expect(participantFromAddress({ name: ' Ann ', email: ' ann@tenant-a.test ' })).toEqual({
			'@type': 'Participant',
			name: 'Ann',
			email: 'ann@tenant-a.test',
			sendTo: { imip: 'mailto:ann@tenant-a.test' },
			roles: { attendee: true },
			participationStatus: 'needs-action'
		});
	});
});

describe('parseRecipients', () => {
	it('lists each address once, keeping the first spelling and name', () => {
		const list = parseRecipients('Ann <ann@tenant-a.test>, ANN@tenant-a.test, bob@tenant-a.test');
		expect(list.map((p) => [p.name, participantEmail(p)])).toEqual([
			['Ann', 'ann@tenant-a.test'],
			['', 'bob@tenant-a.test']
		]);
	});

	it('is empty for an empty field', () => {
		expect(parseRecipients('')).toEqual([]);
	});
});

describe('formatRecipients', () => {
	it('writes named recipients as "Name <email>" and others bare', () => {
		const list: Participant[] = [
			participantFromAddress({ name: 'Ann', email: 'ann@tenant-a.test' }),
			{ email: 'bob@tenant-a.test' }
		];
		expect(formatRecipients(list)).toBe('Ann <ann@tenant-a.test>, bob@tenant-a.test');
	});

	it('skips recipients without an address', () => {
		expect(formatRecipients([{ name: 'Nobody' }, { email: 'bob@tenant-a.test', name: '  ' }])).toBe(
			'bob@tenant-a.test'
		);
	});

	it('round-trips a field through the recipient chips', () => {
		const field = 'Ann Smith <ann@tenant-a.test>, bob@tenant-a.test';
		expect(formatRecipients(parseRecipients(field))).toBe(field);
	});
});

describe('recipientsEqual', () => {
	const ann = participantFromAddress({ name: 'Ann', email: 'ann@tenant-a.test' });
	const bob = participantFromAddress({ name: '', email: 'bob@tenant-a.test' });

	it('ignores the case of addresses and spaces around names', () => {
		expect(recipientsEqual([ann], [{ email: 'ANN@tenant-a.test', name: ' Ann ' }])).toBe(true);
	});

	it('notices a different order, length, address or name', () => {
		expect(recipientsEqual([ann, bob], [bob, ann])).toBe(false);
		expect(recipientsEqual([ann], [ann, bob])).toBe(false);
		expect(recipientsEqual([ann], [bob])).toBe(false);
		expect(recipientsEqual([ann], [{ ...ann, name: 'Annie' }])).toBe(false);
	});

	it('treats two empty lists as equal', () => {
		expect(recipientsEqual([], [])).toBe(true);
	});
});

describe('plaintextSendWarning', () => {
	const ask = (
		statuses: Record<string, string>,
		opts: { portalForced?: boolean; quotesEncrypted?: boolean } = {}
	) =>
		plaintextSendWarning({
			statuses,
			portalForced: opts.portalForced ?? false,
			quotesEncrypted: opts.quotesEncrypted ?? false
		});

	it('does not ask about ordinary mail to recipients without keys', () => {
		expect(ask({ 'a@example.test': 'portal', 'b@example.test': 'portal' })).toBeNull();
	});

	it('does not ask when every recipient has a key', () => {
		expect(
			ask({ 'a@example.test': 'verified', 'b@example.test': 'warning' }, { quotesEncrypted: true })
		).toBeNull();
	});

	it('asks when some recipients get the message encrypted and others do not', () => {
		expect(
			ask({
				'pgp@example.test': 'verified',
				'z@example.test': 'portal',
				'a@example.test': 'portal'
			})
		).toEqual({
			plaintext: ['a@example.test', 'z@example.test'],
			reason: 'mixed'
		});
		expect(ask({ 'pgp@example.test': 'warning', 'plain@example.test': 'portal' })?.reason).toBe(
			'mixed'
		);
	});

	it('asks when a reply that quotes encrypted mail would go out unencrypted', () => {
		expect(ask({ 'plain@example.test': 'portal' }, { quotesEncrypted: true })).toEqual({
			plaintext: ['plain@example.test'],
			reason: 'quoted'
		});
	});

	it('never asks with the lock on: keyless recipients get the portal', () => {
		expect(
			ask(
				{ 'pgp@example.test': 'verified', 'plain@example.test': 'portal' },
				{ portalForced: true, quotesEncrypted: true }
			)
		).toBeNull();
	});
});

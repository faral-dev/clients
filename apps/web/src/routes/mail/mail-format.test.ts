import { describe, expect, it } from 'vitest';
import {
	displayName,
	downloadUrl,
	formatAddresses,
	formatAddressShort,
	formatBytes,
	formatFileSize,
	senderEmailStr
} from './mail-format';

const ann = { name: 'Ann Smith', email: 'ann@tenant-a.test' };
const bob = { name: '', email: 'bob@tenant-a.test' };

describe('sender name', () => {
	it('uses the sender name', () => {
		expect(displayName([ann, bob])).toBe('Ann Smith');
	});

	it('capitalises the local part when there is no real name', () => {
		expect(displayName([bob])).toBe('Bob');
		expect(displayName([{ name: 'carol@tenant-a.test', email: 'carol@tenant-a.test' }])).toBe(
			'Carol'
		);
	});

	it('says Unknown without a sender or an address', () => {
		expect(displayName(undefined)).toBe('Unknown');
		expect(displayName([])).toBe('Unknown');
		expect(displayName([{ name: '', email: '' }])).toBe('Unknown');
	});

	it('gives the first sender address, or nothing', () => {
		expect(senderEmailStr([ann, bob])).toBe('ann@tenant-a.test');
		expect(senderEmailStr(undefined)).toBe('');
	});
});

describe('address lists', () => {
	it('lists every address in full', () => {
		expect(formatAddresses([ann, bob])).toBe('Ann Smith <ann@tenant-a.test>, bob@tenant-a.test');
	});

	it('lists names, or addresses without a name, in the short form', () => {
		expect(formatAddressShort([ann, bob])).toBe('Ann Smith, bob@tenant-a.test');
	});

	it('is empty without addresses', () => {
		expect(formatAddresses(undefined)).toBe('');
		expect(formatAddresses([])).toBe('');
		expect(formatAddressShort(undefined)).toBe('');
	});
});

describe('attachment sizes in the viewer', () => {
	it('shows bytes, then KB and MB with one decimal', () => {
		expect(formatFileSize(512)).toBe('512 B');
		expect(formatFileSize(1536)).toBe('1.5 KB');
		expect(formatFileSize(5 * 1024 * 1024)).toBe('5.0 MB');
		expect(formatFileSize(3 * 1024 * 1024 * 1024)).toBe('3072.0 MB');
	});

	it('shows nothing for a zero size', () => {
		expect(formatFileSize(0)).toBe('');
	});
});

describe('attachment sizes in compose', () => {
	it('shows one decimal below ten and none from ten up', () => {
		expect(formatBytes(1536)).toBe('1.5 KB');
		expect(formatBytes(20 * 1024)).toBe('20 KB');
		expect(formatBytes(2.5 * 1024 * 1024)).toBe('2.5 MB');
		expect(formatBytes(3 * 1024 ** 4)).toBe('3.0 TB');
	});

	it('shows small sizes in bytes, including zero', () => {
		expect(formatBytes(0)).toBe('0 B');
		expect(formatBytes(1023)).toBe('1023 B');
	});

	it('shows a negative or non-finite size as zero', () => {
		expect(formatBytes(-1)).toBe('0 B');
		expect(formatBytes(Number.NaN)).toBe('0 B');
		expect(formatBytes(Number.POSITIVE_INFINITY)).toBe('0 B');
	});
});

describe('attachment download URL', () => {
	it('encodes the blob id and the file name as path segments', () => {
		expect(downloadUrl('b/1?x', 'Q3 report #2.pdf')).toBe(
			'/api/emails/attachments/download/b%2F1%3Fx/Q3%20report%20%232.pdf'
		);
	});
});

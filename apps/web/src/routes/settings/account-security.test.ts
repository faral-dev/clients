import { describe, expect, it } from 'vitest';
import {
	base64urlToBuffer,
	bufferToBase64url,
	formatDate,
	isTotpCode,
	passwordChangeError
} from './account-security';

describe('password change form', () => {
	it('accepts a matching new password of eight characters or more', () => {
		expect(passwordChangeError('old-secret', 'new-secret', 'new-secret')).toBeNull();
		expect(passwordChangeError('x', '12345678', '12345678')).toBeNull();
	});

	it('requires the current and the new password', () => {
		expect(passwordChangeError('', 'new-secret', 'new-secret')).toBe(
			'Both current and new password are required'
		);
		expect(passwordChangeError('old-secret', '', '')).toBe(
			'Both current and new password are required'
		);
	});

	it('requires the confirmation to match before it checks the length', () => {
		expect(passwordChangeError('old', 'short', 'shorT')).toBe('New passwords do not match');
		expect(passwordChangeError('old', 'short', 'short')).toBe(
			'New password must be at least 8 characters'
		);
	});
});

describe('authenticator codes', () => {
	it('accepts exactly six characters', () => {
		expect(isTotpCode('123456')).toBe(true);
		expect(isTotpCode('')).toBe(false);
		expect(isTotpCode('12345')).toBe(false);
		expect(isTotpCode('1234567')).toBe(false);
	});
});

describe('WebAuthn buffers', () => {
	it('decodes base64url with the URL-safe alphabet and without padding', () => {
		// 0xfb 0xff 0xbf is "+/+/" in base64 and "-_-_" in base64url.
		expect([...new Uint8Array(base64urlToBuffer('-_-_'))]).toEqual([0xfb, 0xff, 0xbf]);
		expect([...new Uint8Array(base64urlToBuffer('AQ'))]).toEqual([1]);
		expect([...new Uint8Array(base64urlToBuffer('AQI'))]).toEqual([1, 2]);
	});

	it('gives a buffer of exactly the decoded bytes', () => {
		expect(base64urlToBuffer('AQIDBA').byteLength).toBe(4);
		expect(base64urlToBuffer('').byteLength).toBe(0);
	});

	it('encodes without padding and with the URL-safe alphabet', () => {
		expect(bufferToBase64url(new Uint8Array([0xfb, 0xff, 0xbf]).buffer)).toBe('-_-_');
		expect(bufferToBase64url(new Uint8Array([1]).buffer)).toBe('AQ');
		expect(bufferToBase64url(new ArrayBuffer(0))).toBe('');
	});

	it('round-trips every byte value', () => {
		const bytes = Uint8Array.from({ length: 256 }, (_, i) => i);
		expect(new Uint8Array(base64urlToBuffer(bufferToBase64url(bytes.buffer)))).toEqual(bytes);
	});
});

describe('passkey date', () => {
	it('names the year, month and day', () => {
		const label = formatDate('2026-11-14T10:00:00Z');
		expect(label).toContain('2026');
		expect(label).toContain('14');
	});
});

describe('escrowStatusFromError', () => {
	it('reads only "not found" as no escrow', async () => {
		const { escrowStatusFromError } = await import('./account-security.js');
		expect(escrowStatusFromError({ status: 404 })).toBe('none');
		for (const failure of [
			{ status: 500 },
			{ status: 401 },
			new Error('Failed to fetch'),
			null,
			undefined,
			'x'
		]) {
			expect(escrowStatusFromError(failure)).toBe('unknown');
		}
	});
});

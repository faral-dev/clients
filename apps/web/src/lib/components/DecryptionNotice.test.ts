import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import DecryptionNotice from './DecryptionNotice.svelte';
import DraftDecryptionNotice from './DraftDecryptionNotice.svelte';

describe('decryption notice', () => {
	it('renders readable access guidance outside an iframe', () => {
		const { body } = render(DecryptionNotice, {
			props: {
				reason: 'Error decrypting message: No decryption key packets found',
				sharedMailbox: true
			}
		});
		expect(body).toContain('role="alert"');
		expect(body).toContain(
			'This message may be older than your access to this mailbox. Ask your administrator to share the older encryption keys.'
		);
		expect(body).not.toContain('<iframe');
		expect(body).toMatch(/<summary[^>]*>Technical details<\/summary>/);
	});
	it.each(['keys', 'body'] as const)('escapes diagnostic text for %s failures', (stage) => {
		const { body } = render(DecryptionNotice, {
			props: { reason: '<img src=x onerror=alert(1)>', stage }
		});
		expect(body).not.toContain('<img');
		expect(body).toContain('&lt;img');
		expect(body).toContain('This message could not be decrypted.');
	});
	it('does not label a key-loading failure as historical access', () => {
		const { body } = render(DecryptionNotice, {
			props: { reason: 'No decryption key packets found', sharedMailbox: true, stage: 'keys' }
		});
		expect(body).toContain('Your mailbox keys could not be opened');
		expect(body).not.toContain('before you joined');
	});
});

it('explains missing shared draft keys as possible historical access without legacy implementation details', () => {
	const { body } = render(DraftDecryptionNotice, {
		props: { error: 'No decryption key packets found', sharedMailbox: true, onRetry: () => {} }
	});
	expect(body).toContain(
		'This draft may be older than your access to this mailbox. Ask your administrator to share the older encryption keys.'
	);
	expect(body).not.toContain('personal key');
	expect(body).toContain('Technical details');
	expect(body).toContain('Try again');
});
it.each([false, true])(
	'does not call other draft failures historical access (shared=%s)',
	(sharedMailbox) => {
		const { body } = render(DraftDecryptionNotice, {
			props: { error: 'KMS unavailable', sharedMailbox, onRetry: () => {} }
		});
		expect(body).not.toContain('older encryption keys');
		expect(body).toContain('Unlock your vault or try again');
	}
);

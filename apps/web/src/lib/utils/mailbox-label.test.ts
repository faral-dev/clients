import { afterEach, expect, it } from 'vitest';
import { get } from 'svelte/store';
import { formatMailboxName, mailboxLabel, setLocale } from '@faral/i18n';
afterEach(() => setLocale('en'));
it('translates a system role regardless of the server folder name', () => {
	expect(formatMailboxName('nl-NL', { name: 'INBOX', role: 'inbox' })).toBe('Postvak IN');
	expect(formatMailboxName('de-DE', { name: 'Deleted Items', role: 'trash' })).toBe('Papierkorb');
});
it('preserves custom and unknown-role names even when they resemble system folders', () => {
	for (const role of [null, '', 'custom', 'constructor'])
		expect(formatMailboxName('nl-NL', { name: 'Inbox', role })).toBe('Inbox');
	expect(formatMailboxName('fr-FR', { name: 'Invoices', role: null })).toBe('Invoices');
});
it('updates display labels when the chosen language changes without mutating mailbox data', () => {
	const mailbox = Object.freeze({ id: 'server-id', name: 'Sent Items', role: 'sent' });
	const labels: string[] = [];
	const stop = mailboxLabel.subscribe((label) => labels.push(label(mailbox)));
	setLocale('nl-NL');
	setLocale('fr-FR');
	stop();
	expect(labels).toEqual(['Sent', 'Verzonden', 'Envoyés']);
	expect(mailbox).toEqual({ id: 'server-id', name: 'Sent Items', role: 'sent' });
	expect(get(mailboxLabel)(mailbox)).toBe('Envoyés');
});

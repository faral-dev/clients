import { afterEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

// The chip only draws; its contact suggestions and free/busy lookups are not under test, and
// the contacts store pulls in the encryption library, which this test environment cannot load.
vi.mock('$lib/stores/contacts.svelte.js', () => ({
	contacts: { contacts: [], loading: false, loadContacts: vi.fn() }
}));
vi.mock('$lib/api/calendar.js', () => ({ checkFreeBusy: vi.fn() }));

import AttendeeInput from './AttendeeInput.svelte';

// A recipient chip shows how the message to that person is encrypted: a purple shield for
// post-quantum (ML-KEM), a green shield for ordinary PGP. The difference is in the icon, its
// colour and the text on hover, which a screen reader gets too.

let component: ReturnType<typeof mount> | undefined;
afterEach(async () => {
	if (component) await unmount(component);
	document.body.innerHTML = '';
});

function render(keyStatus: Record<string, string>, postQuantum?: Record<string, boolean>) {
	component = mount(AttendeeInput, {
		target: document.body,
		props: {
			attendees: [
				{ email: 'anna@faral.io', name: '' },
				{ email: 'Bob@Elsewhere.test', name: '' },
				{ email: 'carol@nokey.test', name: '' }
			],
			keyStatus,
			...(postQuantum ? { postQuantum } : {}),
			onchange: () => {}
		} as never
	});
	flushSync();
}
const mark = (kind: string) =>
	[...document.querySelectorAll(`[data-encryption="${kind}"]`)] as HTMLElement[];

it('marks a post-quantum recipient with a purple shield and a PGP recipient with a green one', () => {
	render(
		{ 'anna@faral.io': 'verified', 'bob@elsewhere.test': 'verified', 'carol@nokey.test': 'portal' },
		{ 'anna@faral.io': true, 'bob@elsewhere.test': false }
	);
	const [purple] = mark('post-quantum');
	const [green] = mark('pgp');
	expect(mark('post-quantum')).toHaveLength(1);
	expect(mark('pgp')).toHaveLength(1);

	// The difference is in the colour and in the text on hover, which a screen reader gets too.
	expect(purple.getAttribute('title')).toContain('Post-quantum encrypted');
	expect(purple.getAttribute('aria-label')).toBe(purple.getAttribute('title'));
	expect(purple.getAttribute('role')).toBe('img');
	expect(purple.getAttribute('style')).toContain('--color-post-quantum');

	expect(green.getAttribute('title')).toContain('Encrypted with PGP');
	expect(green.getAttribute('title')).toContain('not protected against future quantum computers');
	expect(green.getAttribute('aria-label')).toBe(green.getAttribute('title'));
	expect(green.getAttribute('style')).toContain('--color-success');

	// Each mark sits on its own recipient.
	expect(purple.closest('[class]')!.parentElement!.textContent).toContain('anna@faral.io');
});

it('shows the green shield when nothing says the key is post-quantum', () => {
	render({ 'anna@faral.io': 'verified' });
	expect(mark('post-quantum')).toHaveLength(0);
	expect(mark('pgp')).toHaveLength(1);
});

it('shows neither mark for a recipient that is not encrypted to', () => {
	render(
		{ 'anna@faral.io': 'blocked', 'bob@elsewhere.test': 'loading' },
		{ 'anna@faral.io': true }
	);
	expect(mark('post-quantum')).toHaveLength(0);
	expect(mark('pgp')).toHaveLength(0);
});

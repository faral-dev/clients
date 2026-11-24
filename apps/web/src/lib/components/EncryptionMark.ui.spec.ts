import { afterEach, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import EncryptionMark, { ENCRYPTION_HINT } from './EncryptionMark.svelte';

// One small shield says how a message is encrypted. Nothing is written next to it: the
// colour carries the meaning, and the words are on hover and for a screen reader.

let component: ReturnType<typeof mount> | undefined;
afterEach(async () => {
	if (component) await unmount(component);
	document.body.innerHTML = '';
});

function render(props: {
	level: 'post-quantum' | 'pgp' | 'stored' | 'unverified';
	hint?: string;
	size?: number;
}) {
	component = mount(EncryptionMark, { target: document.body, props });
	flushSync();
	return document.querySelector<HTMLElement>('[data-encryption]')!;
}

it('draws each level in its own colour, with its explanation on hover', () => {
	const colours = {
		'post-quantum': '--color-post-quantum',
		pgp: '--color-success',
		stored: '--color-text-tertiary',
		unverified: '--color-warning'
	} as const;
	for (const level of ['post-quantum', 'pgp', 'stored', 'unverified'] as const) {
		const mark = render({ level });
		expect(mark.getAttribute('data-encryption')).toBe(level);
		expect(mark.getAttribute('style')).toContain(colours[level]);
		expect(mark.getAttribute('title')).toBe(ENCRYPTION_HINT[level]);
		expect(mark.getAttribute('aria-label')).toBe(ENCRYPTION_HINT[level]);
		expect(mark.getAttribute('role')).toBe('img');
		// No words on the page itself.
		expect(mark.textContent?.trim()).toBe('');
		document.body.innerHTML = '';
	}
});

it('draws a tick for encrypted, a plain shield for stored only, and a warning for an unchecked signature', () => {
	const paths = (level: 'post-quantum' | 'pgp' | 'stored' | 'unverified') => {
		const n = render({ level }).querySelectorAll('path').length;
		document.body.innerHTML = '';
		return n;
	};
	expect(paths('post-quantum')).toBe(2);
	expect(paths('pgp')).toBe(2);
	expect(paths('stored')).toBe(1);
	expect(paths('unverified')).toBe(3);
});

it('takes its own text and size when given', () => {
	const mark = render({ level: 'stored', hint: 'Your copy is stored encrypted.', size: 12 });
	expect(mark.getAttribute('title')).toBe('Your copy is stored encrypted.');
	expect(mark.querySelector('svg')!.getAttribute('width')).toBe('12');
});

it('updates its explanation in place when the explicit language changes', async () => {
	const { setLocale } = await import('@faral/i18n');
	const mark = render({ level: 'post-quantum' });
	const english = mark.getAttribute('title');
	try {
		setLocale('nl-NL');
		flushSync();
		expect(document.querySelector('[data-encryption]')).toBe(mark);
		expect(mark.getAttribute('title')).not.toBe(english);
		expect(mark.getAttribute('title')).toBe(ENCRYPTION_HINT['post-quantum']);
		expect(mark.getAttribute('aria-label')).toBe(mark.getAttribute('title'));
	} finally {
		setLocale('en');
	}
});

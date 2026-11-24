// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { sanitizeHTML } from '$lib/utils/sanitize.js';
import { splitQuoted } from './split-quoted.js';

describe('the cut between a portal message and the message it quotes', () => {
	it('cuts plain text at the marker and leaves it as it is', () => {
		expect(splitQuoted('Thanks.\n\n-----Original Message-----\n<b>not markup</b>')).toEqual({
			main: 'Thanks.',
			quoted: '-----Original Message-----\n<b>not markup</b>'
		});
		expect(splitQuoted('No quote here')).toEqual({ main: 'No quote here', quoted: '' });
	});

	it('cuts HTML at the marker', () => {
		const { main, quoted } = splitQuoted(
			'<p>Thanks.</p><p>-----Original Message-----</p><p>Earlier</p>',
			true
		);
		expect(main).toContain('Thanks.');
		expect(quoted).toContain('Earlier');
	});

	// A sender puts the marker inside an attribute. The cut then opens the attribute, and the
	// rest of its value would be parsed as markup: here an image with an event handler.
	it('gives no markup that the sanitizer did not see, when the marker is inside an attribute', () => {
		const body = sanitizeHTML(
			'<p>Hi</p><a title="-----Original Message-----<img src=x onerror=alert(1)><form action=https://evil.test>">x</a>',
			{ styles: 'none', remoteImages: false }
		);
		const { main, quoted } = splitQuoted(body, true);
		for (const half of [main, quoted]) {
			const holder = document.createElement('div');
			holder.innerHTML = half;
			// An image element may stay; it has nothing to load and nothing to run.
			expect(holder.querySelector('form, iframe, meta, script')).toBeNull();
			for (const el of holder.querySelectorAll('*')) {
				expect(el.getAttributeNames().filter((name) => name.startsWith('on'))).toEqual([]);
				expect(el.getAttribute('src') ?? '').not.toMatch(/^(?!data:|cid:)./);
			}
		}
	});
});

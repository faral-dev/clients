import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const h = vi.hoisted(() => ({ search: '?token=tok-1&status=accepted' }));
vi.mock('$app/state', () => ({
	page: {
		get url() {
			return new URL('https://app.example.test/rsvp' + h.search);
		}
	}
}));
vi.mock('$lib/config.js', () => ({ API_URL: '' }));

import Page from './+page.svelte';
import { setLocale } from '@faral/i18n';

let component: ReturnType<typeof mount>;
let fetched: ReturnType<typeof vi.fn>;

beforeEach(() => {
	setLocale('en');
	h.search = '?token=tok-1&status=accepted';
	fetched = vi.fn(async () => ({
		ok: true,
		json: async () => ({ ok: true, title: 'Planning', status: 'declined', statusLabel: 'Declined' })
	}));
	vi.stubGlobal('fetch', fetched);
});
afterEach(async () => {
	setLocale('en');
	await unmount(component);
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
});

const button = (name: RegExp) =>
	[...document.querySelectorAll('button')].find((b) =>
		name.test(b.textContent ?? '')
	) as HTMLButtonElement;

it('records nothing when the page is opened: a scanner that follows the link answers nothing', async () => {
	component = mount(Page, { target: document.body });
	flushSync();
	await new Promise((r) => setTimeout(r, 20));
	expect(fetched).not.toHaveBeenCalled();
	expect(button(/Send answer: Accept/)).toBeTruthy();
});

it('sends the answer once, when the person presses the button, and lets them change it first', async () => {
	component = mount(Page, { target: document.body });
	flushSync();
	button(/^Decline$/).click();
	flushSync();
	button(/Send answer: Decline/).click();
	button(/Send answer|Decline/)?.click();
	await vi.waitFor(() => expect(document.body.textContent).toContain('Response recorded'));
	expect(fetched).toHaveBeenCalledOnce();
	const [url, init] = fetched.mock.calls[0];
	expect(url).toBe('/api/rsvp');
	expect(JSON.parse(init.body)).toEqual({ token: 'tok-1', status: 'declined' });
	setLocale('nl-NL');
	flushSync();
	expect(document.querySelector('.response-label--declined')?.textContent).toContain('Afgewezen');
	expect(fetched).toHaveBeenCalledOnce();
});

it('refuses a link without a token or with an unknown answer, and sends nothing', async () => {
	for (const search of [
		'?status=accepted',
		'?token=t',
		'?token=t&status=constructor',
		'?token=t&status=maybe'
	]) {
		h.search = search;
		component = mount(Page, { target: document.body });
		flushSync();
		expect(document.body.textContent, search).toContain('Something went wrong');
		expect(button(/Send answer/)).toBeUndefined();
		await unmount(component);
		document.body.innerHTML = '';
	}
	component = mount(Page, { target: document.body });
	expect(fetched).not.toHaveBeenCalled();
});

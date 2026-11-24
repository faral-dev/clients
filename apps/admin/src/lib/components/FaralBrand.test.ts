// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { mount, unmount } from 'svelte';
import FaralBrand from './FaralBrand.svelte';

let component: ReturnType<typeof mount> | undefined;
afterEach(async () => {
	if (component) await unmount(component);
	component = undefined;
	document.body.innerHTML = '';
});

it('links the mark and wordmark to the admin dashboard', () => {
	component = mount(FaralBrand, { target: document.body });
	const link = document.querySelector('a.admin-brand') as HTMLAnchorElement;
	expect(link.getAttribute('href')).toBe('/');
	expect(link.getAttribute('aria-label')).toBe('Admin dashboard');
	expect(link.textContent?.trim()).toBe('faral');
});

it('draws the supplied Faral mark, unchanged', () => {
	component = mount(FaralBrand, { target: document.body });
	const svg = document.querySelector('a.admin-brand svg')!;
	expect(svg.getAttribute('viewBox')).toBe('0 0 64 64');
	const paths = [...svg.querySelectorAll('path')];
	// Geometry and colours of faral-logo.svg in the brand source.
	expect(paths.map((p) => p.getAttribute('d'))).toEqual([
		'M2 36C.5 17 11 3 28 3H63C61 17 51 23 38 23H24C13 23 6 28 2 36Z',
		'M2 51V46C2 34 10 27 24 27H48C46 38 39 44 28 44H18C10 44 5 47 2 51Z',
		'M2 61V51C5 47 10 44 18 44H21C19 54 11 60 2 61Z'
	]);
	expect([...svg.querySelectorAll('stop')].map((s) => s.getAttribute('stop-color'))).toEqual([
		'#7764ff',
		'#6251ff',
		'#aaa5ff',
		'#6856ff',
		'#aaa5ff',
		'#aaa5ff',
		'#5141e8'
	]);
	// Each path uses a gradient of this instance.
	expect(paths.map((p) => p.getAttribute('fill'))).toEqual([
		'url(#admin-mark-a)',
		'url(#admin-mark-b)',
		'url(#admin-mark-c)'
	]);
	expect(svg.querySelector('#admin-mark-a')).not.toBeNull();
});

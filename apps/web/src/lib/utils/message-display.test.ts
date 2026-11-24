// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/env', () => ({ browser: true }));

import {
	messageForDisplay,
	readAllowedImages,
	rememberAllowedImages,
	sanitizeMessageHTML,
	stripTrackingPixels
} from './message-display';

// Every message body goes through the same steps in the viewer and the popout: sanitized, so the
// frame's sandbox is not the only protection; tracking pixels dropped; remote content withheld
// until the reader allows it.

describe('sanitizeMessageHTML', () => {
	it('removes forms, refresh, handlers and javascript: links', () => {
		const out = sanitizeMessageHTML(
			'<meta http-equiv="refresh" content="0;url=https://evil.example">' +
				'<form action="https://evil.example"><input name="pw"></form>' +
				'<img src="x.png" onerror="alert(1)">' +
				'<a href="javascript:alert(1)">click</a><p>Hello</p>'
		);
		expect(out).not.toContain('<meta');
		expect(out).not.toContain('<form');
		expect(out).not.toContain('<input');
		expect(out).not.toContain('onerror');
		expect(out).not.toContain('javascript:');
		expect(out).toContain('<p>Hello</p>');
		expect(out).toContain('click');
	});

	it("keeps a whole message's head styles, which style only its own frame", () => {
		const out = sanitizeMessageHTML(
			'<html><head><style>.brand{color:red}</style></head><body><p class="brand">Hi</p></body></html>'
		);
		expect(out).toContain('.brand{color:red}');
		expect(out).toContain('<p class="brand">Hi</p>');
	});

	it('still neutralizes CSS that fetches', () => {
		const out = sanitizeMessageHTML(
			'<style>body{background:url(https://t.example/x)}</style><p>x</p>'
		);
		expect(out).not.toContain('t.example');
	});

	it('returns the same result for the same input', () => {
		const html = '<p onclick="x()">same</p>';
		expect(sanitizeMessageHTML(html)).toBe(sanitizeMessageHTML(html));
		expect(sanitizeMessageHTML('')).toBe('');
	});
});

describe('stripTrackingPixels', () => {
	it('drops 1x1, hidden and unsized tracker images, keeps real ones', () => {
		expect(stripTrackingPixels('<img src="a.gif" width="1" height="1">')).toBe('');
		expect(stripTrackingPixels('<img src="a.gif" style="display:none">')).toBe('');
		expect(stripTrackingPixels('<img src="https://x/track/open.gif">')).toBe('');
		expect(stripTrackingPixels('<img src="photo.jpg" width="600" height="400">')).toContain(
			'photo.jpg'
		);
	});
});

describe('messageForDisplay', () => {
	it('withholds remote images until allowed', () => {
		const html = '<p>Hi</p><img src="https://cdn.example/photo.jpg" width="600" height="400">';
		const blocked = messageForDisplay(html, false);
		expect(blocked.blocked).toBe(1);
		expect(blocked.html).not.toContain('cdn.example');

		const allowed = messageForDisplay(html, true);
		expect(allowed.blocked).toBe(0);
		expect(allowed.html).toContain('cdn.example');
	});
});

// The viewer cuts a sanitized body at the quote boundary, and patterns edit it. A cut inside
// an attribute leaves markup that the sanitizer never saw; the last step sees it.
describe('what reaches the frame passed the sanitizer in its final form', () => {
	it.each([true, false])('with remote content allowed: %s', (allowRemote) => {
		// The second half of a body that was cut inside an attribute value.
		const cut =
			'x"><form action="https://evil.test"><input name="p"></form><img src="x" onerror="alert(1)"><p>rest</p>';
		const shown = messageForDisplay(cut, allowRemote).html;
		const holder = document.createElement('div');
		holder.innerHTML = shown;
		expect(holder.querySelector('form, input, script, meta, iframe')).toBeNull();
		for (const el of holder.querySelectorAll('*')) {
			expect(el.getAttributeNames().filter((name) => name.startsWith('on'))).toEqual([]);
		}
		expect(holder.textContent).toContain('rest');
	});
});

describe('the images-allowed store', () => {
	beforeEach(() => {
		const data = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => data.get(k) ?? null,
			setItem: (k: string, v: string) => void data.set(k, v),
			removeItem: (k: string) => void data.delete(k),
			clear: () => data.clear()
		});
	});

	it('remembers each message once, newest last', () => {
		rememberAllowedImages('a');
		rememberAllowedImages('b');
		rememberAllowedImages('a');
		expect(readAllowedImages()).toEqual(['b', 'a']);
	});

	it('survives a corrupted entry', () => {
		localStorage.setItem('faral:mail:imagesAllowed', '{not json');
		expect(readAllowedImages()).toEqual([]);
		localStorage.setItem('faral:mail:imagesAllowed', JSON.stringify(['a', 3, null]));
		expect(readAllowedImages()).toEqual(['a']);
	});
});

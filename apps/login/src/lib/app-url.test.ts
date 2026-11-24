import { afterEach, describe, expect, it } from 'vitest';
import { appUrl, checkedRedirect } from './app-url.js';

function setHostname(hostname: string | undefined) {
	if (hostname === undefined) {
		// @ts-expect-error — deleting the global is the point of the test
		delete globalThis.window;
		return;
	}
	Object.defineProperty(globalThis, 'window', {
		writable: true,
		configurable: true,
		value: { location: { hostname } }
	});
}

afterEach(() => setHostname(undefined));

describe('appUrl', () => {
	// The regression: join sent a brand-new user to the marketing domain instead of their
	// mailbox, because its copy of this had drifted from the three in the sign-in page.
	it('points at the app host, not the marketing domain', () => {
		setHostname('login.faral.io');
		expect(appUrl()).toBe('https://app.faral.io');
		expect(appUrl()).not.toContain('//faral.io');
	});

	it('uses the local dev app when served from localhost', () => {
		setHostname('localhost');
		expect(appUrl()).toBe('http://localhost:5173');
	});

	it('falls back to the app host without a window', () => {
		setHostname(undefined);
		expect(appUrl()).toBe('https://app.faral.io');
	});
});

describe('checkedRedirect', () => {
	it('follows an https address on the same site', () => {
		for (const ok of [
			'https://auth.faral.io/oauth2/auth?login_verifier=x',
			'https://app.faral.io/',
			'https://admin.faral.io/x',
			'https://faral.io/'
		]) {
			expect(checkedRedirect(ok, 'login.faral.io')).toBe(new URL(ok).href);
		}
	});

	it('refuses another site, another scheme and a look-alike host', () => {
		for (const bad of [
			'https://evil.example/',
			'https://faral.io.evil.example/',
			'https://evilfaral.io/',
			'http://app.faral.io/',
			'javascript:alert(1)',
			'data:text/html,<script>alert(1)</script>',
			'//evil.example/',
			'/relative',
			'',
			undefined,
			null,
			42
		]) {
			expect(() => checkedRedirect(bad, 'login.faral.io'), String(bad)).toThrow();
		}
	});

	it('stays on localhost in development', () => {
		expect(checkedRedirect('http://localhost:4444/oauth2/auth', 'localhost')).toBe(
			'http://localhost:4444/oauth2/auth'
		);
		expect(checkedRedirect('http://127.0.0.1:5173/', 'localhost')).toBe('http://127.0.0.1:5173/');
		// The local stack's OAuth server is reached by its service name.
		expect(checkedRedirect('http://hydra:4444/oauth2/auth?x=1', 'localhost')).toBe(
			'http://hydra:4444/oauth2/auth?x=1'
		);
		expect(() => checkedRedirect('https://evil.example/', 'localhost')).toThrow();
		expect(() => checkedRedirect('javascript:alert(1)', 'localhost')).toThrow();
	});

	it('refuses everything when the page has no site of its own', () => {
		// A bare host or a two-label host has no parent site to stay inside.
		expect(() => checkedRedirect('https://io/', 'faral.io')).toThrow();
		expect(() => checkedRedirect('https://anything.example/', 'intranet')).toThrow();
	});
});

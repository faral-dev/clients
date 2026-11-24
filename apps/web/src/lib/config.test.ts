// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/env', () => ({ browser: true }));

async function loadConfig(runtime: unknown, tauri = false) {
	vi.resetModules();
	(window as any).__CONFIG__ = runtime;
	if (tauri) (window as any).__TAURI_INTERNALS__ = {};
	return import('./config');
}

afterEach(() => {
	delete (window as any).__CONFIG__;
	delete (window as any).__TAURI_INTERNALS__;
});

describe('runtime config', () => {
	it('uses the URLs the deployment injected into app.html', async () => {
		const cfg = await loadConfig({
			apiUrl: ' https://api.example.test ',
			wsUrl: 'wss://ws.example.test/ws'
		});
		expect(cfg.API_URL).toBe('https://api.example.test');
		expect(cfg.WS_URL).toBe('wss://ws.example.test/ws');
	});

	it('treats the un-replaced placeholders of local dev as "same origin"', async () => {
		const cfg = await loadConfig({ apiUrl: '__API_URL__', wsUrl: '__WS_URL__' });
		expect(cfg.API_URL).toBe('');
		expect(cfg.WS_URL).toBe('');
	});

	it('treats a missing config as "same origin"', async () => {
		const cfg = await loadConfig(undefined);
		expect(cfg.API_URL).toBe('');
		expect(cfg.WS_URL).toBe('');
	});

	it('takes the feedback page of the deployment, and only an https address', async () => {
		expect(
			(await loadConfig({ feedbackUrl: 'https://feedback.example.test/form' })).FEEDBACK_URL
		).toBe('https://feedback.example.test/form');
		expect((await loadConfig({ feedbackUrl: '__FEEDBACK_URL__' })).FEEDBACK_URL).toBe('');
		expect((await loadConfig({ feedbackUrl: 'javascript:alert(1)' })).FEEDBACK_URL).toBe('');
		expect((await loadConfig({ feedbackUrl: 'http://feedback.example.test' })).FEEDBACK_URL).toBe(
			''
		);
		expect((await loadConfig({ feedbackUrl: 'not a url' })).FEEDBACK_URL).toBe('');
		expect((await loadConfig(undefined)).FEEDBACK_URL).toBe('');
	});

	it('points the desktop app at production whatever app.html says', async () => {
		const cfg = await loadConfig(
			{ apiUrl: 'http://localhost:8092', wsUrl: 'ws://localhost:8091/ws' },
			true
		);
		expect(cfg.API_URL).toBe('https://app.faral.io');
		expect(cfg.WS_URL).toBe('wss://ws.faral.io/ws');
	});
});

describe('root layout', () => {
	it('is a client-rendered SPA: no server rendering, no prerendering', async () => {
		const layout = await import('../routes/+layout');
		expect(layout.ssr).toBe(false);
		expect(layout.prerender).toBe(false);
	});
});

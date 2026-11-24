// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The desktop app: a Tauri webview, where requests go through the Tauri HTTP plugin (no CORS)
// to the production API.
const h = vi.hoisted(() => {
	(globalThis as any).window ??= globalThis;
	(window as any).__TAURI_INTERNALS__ = {};
	return {
		tauriFetch: vi.fn(async () => new Response('{"ok":true}', { status: 200 })),
		session: 'desk-sess' as string | null
	};
});
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: h.tauriFetch }));
vi.mock('$lib/config.js', () => ({ API_URL: 'https://app.faral.io' }));
vi.mock('$lib/stores/tokens.svelte.js', () => ({
	tokens: {
		get sessionToken() {
			return h.session;
		},
		clear: () => {
			h.session = null;
		}
	}
}));

import { api } from './client';

describe('API client in the desktop app', () => {
	beforeEach(() => {
		h.tauriFetch.mockClear();
		h.session = 'desk-sess';
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('{}', { status: 200 }))
		);
	});

	it('sends requests to the production API through the Tauri HTTP plugin', async () => {
		// The plugin is imported lazily; give it a tick to load.
		await vi.waitFor(async () => {
			await api.get('/mailboxes');
			expect(h.tauriFetch).toHaveBeenCalled();
		});
		const [url, init] = h.tauriFetch.mock.calls.at(-1) as unknown as [string, RequestInit];
		expect(url).toBe('https://app.faral.io/api/mailboxes');
		expect((init.headers as Record<string, string>).Authorization).toBe('Bearer desk-sess');
		expect(fetch).not.toHaveBeenCalled();
	});
});

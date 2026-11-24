// Stand-in for SvelteKit's `$app/state` in component tests. A test that needs another address
// replaces it with vi.mock('$app/state', …).
export const page = { url: new URL('http://localhost/'), params: {} as Record<string, string> };

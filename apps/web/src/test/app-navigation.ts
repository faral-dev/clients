// Stand-in for SvelteKit's `$app/navigation` in component tests, which run outside the kit.
// A test that cares where the page goes replaces it with vi.mock.
export async function goto(): Promise<void> {}
export async function invalidateAll(): Promise<void> {}

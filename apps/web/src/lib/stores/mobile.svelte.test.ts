// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/env', () => ({ browser: true }));

let queries: string[] = [];
let onChange: ((e: { matches: boolean }) => void) | null = null;

async function freshMobile(width: number) {
	vi.resetModules();
	Object.defineProperty(window, 'innerWidth', { configurable: true, value: width });
	return (await import('./mobile.svelte.js')).isMobile;
}

beforeEach(() => {
	queries = [];
	onChange = null;
	Object.defineProperty(window, 'matchMedia', {
		configurable: true,
		value: (query: string) => {
			queries.push(query);
			return {
				matches: false,
				addEventListener: (_: string, cb: (e: { matches: boolean }) => void) => {
					onChange = cb;
				}
			};
		}
	});
});

describe('isMobile', () => {
	it('is true up to and including 768px wide', async () => {
		expect((await freshMobile(768)).value).toBe(true);
		expect((await freshMobile(375)).value).toBe(true);
		expect((await freshMobile(769)).value).toBe(false);
	});

	it('follows the viewport as it crosses the breakpoint', async () => {
		const mobile = await freshMobile(1280);
		expect(queries).toContain('(max-width: 768px)');
		onChange!({ matches: true });
		expect(mobile.value).toBe(true);
		onChange!({ matches: false });
		expect(mobile.value).toBe(false);
	});
});

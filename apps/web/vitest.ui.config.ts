import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vitest/config';
import path from 'node:path';

export default defineConfig({
	plugins: [svelte({ hot: false })],
	resolve: {
		alias: {
			$lib: path.resolve(import.meta.dirname, 'src/lib'),
			'$app/env': path.resolve(import.meta.dirname, 'src/test/app-environment.ts'),
			'$app/state': path.resolve(import.meta.dirname, 'src/test/app-state.ts'),
			'$app/navigation': path.resolve(import.meta.dirname, 'src/test/app-navigation.ts')
		},
		conditions: ['browser']
	},
	test: { environment: 'jsdom', include: ['src/**/*.ui.spec.ts'] }
});

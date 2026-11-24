// Lint for the client code that is published (docs/designs/client-publishing.md): web, login,
// admin and the shared packages. Run with `npm run lint`.
import js from '@eslint/js';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';
import ts from 'typescript-eslint';

export default ts.config(
	{
		ignores: [
			'**/node_modules/**',
			'**/build/**',
			'**/.svelte-kit/**',
			'**/dist/**',
			'**/src-tauri/**',
			'**/static/**',
			'**/*.d.ts'
		]
	},
	js.configs.recommended,
	...ts.configs.recommended,
	...svelte.configs['flat/recommended'],
	{
		languageOptions: { globals: { ...globals.browser, ...globals.node } }
	},
	{
		files: ['**/*.svelte', '**/*.svelte.ts'],
		languageOptions: { parserOptions: { parser: ts.parser } }
	},
	{
		rules: {
			// Unused code is dead code; a leading underscore marks a parameter kept for its position.
			'@typescript-eslint/no-unused-vars': [
				'error',
				{ argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }
			],
			// An empty catch says "this failure doesn't matter"; it must say why in a comment.
			'no-empty': ['error', { allowEmptyCatch: false }],
			// Every {@html} is reviewed: it must render sanitized or trusted HTML, and says which in an
			// eslint-disable comment beside it.
			'svelte/no-at-html-tags': 'error',
			// TypeScript checks undefined names, including DOM types like BlobPart that this rule
			// doesn't know (typescript-eslint's advice).
			'no-undef': 'off',

			// Debt, burned down in docs/backlog/frontend.md ("Lint debt"). Warnings, not errors, so the
			// lint runs clean while they are paid off.
			'@typescript-eslint/no-explicit-any': 'warn',
			'svelte/require-each-key': 'warn',
			// Flags any Map/Set/Date in a component, including ones that are never reactive state.
			'svelte/prefer-svelte-reactivity': 'off',
			// The apps are served at the root with no base path, which is what resolve() adds.
			'svelte/no-navigation-without-resolve': 'off'
		}
	},
	{
		// Tests build mocks the way the code under test needs them: a generator that throws before it
		// yields, a mock that captures the element it was called on.
		files: ['**/*.test.ts', '**/*.spec.ts'],
		rules: { 'require-yield': 'off', '@typescript-eslint/no-this-alias': 'off' }
	}
);

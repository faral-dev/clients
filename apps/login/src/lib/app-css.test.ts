import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

// app.css styles the fields for the dark theme first and restyles them for the light theme.
// A kind of field that the light theme leaves out keeps the dark colours: the recovery phrase
// on the forgot-password page was a black box in the light theme for that reason.
const css = readFileSync(new URL('../app.css', import.meta.url), 'utf8');

function selectorsOf(prefix: string): string[] {
	const found: string[] = [];
	for (const match of css.matchAll(/([^{}]+)\{[^{}]*\}/g)) {
		for (const selector of match[1].split(',')) {
			const s = selector.replace(/\/\*[\s\S]*?\*\//g, '').trim();
			if (s.startsWith(prefix)) found.push(s.slice(prefix.length).trim());
		}
	}
	return found;
}

it('restyles every field for the light theme that the base rules style', () => {
	const base = selectorsOf('.auth-field ').filter((s) =>
		/^(input|textarea)(::placeholder|:focus)?$/.test(s)
	);
	const light = selectorsOf("[data-theme='light'] .auth-field ");
	expect(base).toContain('textarea');
	for (const selector of base) {
		expect(light, `light theme rule for .auth-field ${selector}`).toContain(selector);
	}
});

it('gives the light submit button the accent, not a colour of its own', () => {
	const rule = css.match(/\[data-theme='light'\] \.auth-submit \{([^}]*)\}/);
	expect(rule?.[1]).toContain('var(--color-accent)');
});

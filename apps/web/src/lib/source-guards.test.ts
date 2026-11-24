import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// Rules for every published client (web, login, admin) and the shared packages, checked over the
// source so a slip can't come back unnoticed.

const repo = path.resolve(import.meta.dirname, '../../../..');
const roots = [
	'apps/web/src',
	'apps/login/src',
	'apps/admin/src',
	'apps/system-admin/src',
	'packages'
];

function sources(dir: string): string[] {
	const out: string[] = [];
	// A root that is not part of this tree (the published clients leave some apps out).
	if (!existsSync(dir)) return out;
	for (const name of readdirSync(dir)) {
		if (name === 'node_modules' || name.startsWith('.')) continue;
		const full = path.join(dir, name);
		if (statSync(full).isDirectory()) out.push(...sources(full));
		else if (/\.(ts|js|svelte)$/.test(name) && !/\.(test|spec)\.ts$/.test(name)) out.push(full);
	}
	return out;
}

/** Every line in the sources that matches, as "file:line: text". Line comments are ignored. */
function matches(pattern: RegExp, only: string[] = roots): string[] {
	const found: string[] = [];
	for (const root of only) {
		for (const file of sources(path.join(repo, root))) {
			readFileSync(file, 'utf8')
				.split('\n')
				.forEach((line, i) => {
					if (pattern.test(line.replace(/\/\/.*$/, ''))) {
						found.push(`${path.relative(repo, file)}:${i + 1}: ${line.trim()}`);
					}
				});
		}
	}
	return found;
}

/**
 * Places where a handler clears a state and then reads a {@const} made from that state. A
 * {@const} follows its state: after `pending = null` it is null too, so `target.id` throws, the
 * dialog closes and the action never runs.
 */
export function constReadAfterClear(source: string): string[] {
	const found: string[] = [];
	for (const decl of source.matchAll(/\{@const (\w+) = (\w+)\}/g)) {
		const [, name, state] = decl;
		const start = decl.index + decl[0].length;
		const end = source.indexOf('{/if}', start);
		const block = source.slice(start, end === -1 ? undefined : end);
		for (const clear of block.matchAll(new RegExp(`\\b${state} = (null|undefined|false);`, 'g'))) {
			const rest = block.slice(clear.index + clear[0].length);
			const handler = rest.slice(0, Math.max(0, rest.indexOf('}}')));
			if (new RegExp(`\\b${name}\\b`).test(handler)) {
				found.push(
					`line ${source.slice(0, start + clear.index).split('\n').length}: ${name} is read after ${state} is cleared`
				);
			}
		}
	}
	return found;
}

describe('source guards', () => {
	// The browser's alert(), confirm() and prompt() are unthemed, block the page, and can't be
	// labelled or tested. The apps use @faral/ui ConfirmDialog and InputDialog instead.
	// It reads every source file of the apps. While the whole suite runs beside it that takes
	// longer than the default 5 seconds, and the test then failed without having found anything.
	it('no native browser dialogs', () => {
		expect(
			matches(
				/(^|[^.\w$])((window|globalThis|self)\s*(\.|\[\s*['"`]))?(alert|confirm|prompt)(['"`]\s*\])?\s*\(/
			)
		).toEqual([]);
	}, 60_000);

	// The browser draws <select> and <datalist> lists itself: they do not follow the theme and
	// differ per platform. The web app and the admin portal use @faral/ui Select and Combobox.
	// The operator console (apps/system-admin) keeps its native ones: the owner decided that on
	// 2026-11-23.
	it('no native dropdowns in the web app and the admin portal', () => {
		const tag = /<(select|datalist|option|optgroup)[\s>]/;
		expect(
			matches(tag, [
				'apps/web/src',
				'apps/admin/src',
				'apps/login/src',
				'packages/ui/src',
				'packages/i18n/src'
			])
		).toEqual([]);
	}, 60_000);

	// A released client logs nothing routine. console.debug behind import.meta.env.DEV is the
	// place for development traces; warn and error are for real problems and must not carry keys,
	// tokens or message content.
	it('no console.log in the published clients', () => {
		expect(
			matches(/\bconsole\.log\s*\(/, [
				'apps/web/src',
				'apps/login/src',
				'apps/admin/src',
				'packages'
			])
		).toEqual([]);
	});

	// "Block sender" did nothing for this reason: the confirm handler cleared pendingBlock and
	// then read block.address.
	it('no handler reads a {@const} after it cleared the state behind it', () => {
		const broken =
			'{#if pending}\n{@const target = pending}\n<Dialog onconfirm={() => {\npending = null;\nvoid run(target.id);\n}} />\n{/if}';
		const sound =
			'{#if pending}\n{@const target = pending}\n<Dialog onconfirm={() => {\nconst id = target.id;\npending = null;\nvoid run(id);\n}} oncancel={() => (pending = null)} />\n{/if}';
		expect(constReadAfterClear(broken)).toEqual([
			'line 4: target is read after pending is cleared'
		]);
		expect(constReadAfterClear(sound)).toEqual([]);

		const found: string[] = [];
		for (const root of roots) {
			for (const file of sources(path.join(repo, root))) {
				if (!file.endsWith('.svelte')) continue;
				for (const hit of constReadAfterClear(readFileSync(file, 'utf8'))) {
					found.push(`${path.relative(repo, file)}: ${hit}`);
				}
			}
		}
		expect(found).toEqual([]);
	}, 60_000);
});

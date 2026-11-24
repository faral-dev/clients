import { describe, it, expect } from 'vitest';
import { toolDefinitions, findTool } from './registry.js';

describe('toolDefinitions', () => {
	it('omits revise_draft when compose is closed', () => {
		const wire = toolDefinitions({ composeOpen: false });
		const names = wire.map((w) => w.function.name);
		expect(names).toContain('create_draft');
		expect(names).not.toContain('revise_draft');
	});

	it('includes both tools when compose is open', () => {
		const wire = toolDefinitions({ composeOpen: true });
		const names = wire.map((w) => w.function.name);
		expect(names).toContain('create_draft');
		expect(names).toContain('revise_draft');
	});

	it('defaults to compose-closed shape (defence in depth)', () => {
		const wire = toolDefinitions();
		const names = wire.map((w) => w.function.name);
		expect(names).not.toContain('revise_draft');
	});

	it('always wraps each definition in {type:"function", function:{...}}', () => {
		for (const opts of [{ composeOpen: false }, { composeOpen: true }]) {
			const wire = toolDefinitions(opts);
			for (const entry of wire) {
				expect(entry.type).toBe('function');
				expect(entry.function.name).toBeTypeOf('string');
				expect(entry.function.parameters).toBeTypeOf('object');
			}
		}
	});

	it('findTool resolves both names', () => {
		expect(findTool('create_draft')).toBeTruthy();
		expect(findTool('revise_draft')).toBeTruthy();
		expect(findTool('nope')).toBeUndefined();
	});
});

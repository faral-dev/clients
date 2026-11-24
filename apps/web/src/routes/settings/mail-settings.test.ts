import { describe, expect, it } from 'vitest';
import { signatureText } from '$lib/utils/signature-text.js';
import { ruleDefinition, signatureContent, signatureTemplates } from './mail-settings';

const full = {
	name: 'Ann Smith',
	title: 'Engineer',
	company: 'Smith & Sons',
	phone: '+31 20 123 4567',
	website: 'https://smith.test'
};
const empty = { name: 'Ann', title: '', company: '', phone: '', website: '' };

describe('signature templates', () => {
	it('offers four templates, minimal first', () => {
		expect(signatureTemplates.map((t) => t.id)).toEqual([
			'minimal',
			'professional',
			'card',
			'bold'
		]);
	});

	it.each(signatureTemplates.map((t) => [t.id, t] as const))(
		'%s escapes every value it renders',
		(_id, tpl) => {
			const html = tpl.render({
				name: '<img src=x onerror=alert(1)>',
				title: 'A & B',
				company: 'C "D"',
				phone: '<b>1</b>',
				website: 'https://x.test/"><script>'
			});
			expect(html).not.toContain('<img');
			expect(html).not.toContain('<script');
			expect(html).not.toContain('<b>');
			expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
			expect(html).not.toMatch(/href="[^"]*"[^ >]/);
		}
	);

	it.each(signatureTemplates.map((t) => [t.id, t] as const))(
		'%s leaves out the lines of empty fields',
		(_id, tpl) => {
			const text = signatureText(tpl.render(empty));
			expect(text).toBe('Ann');
		}
	);

	it('links the website in the templates that show it', () => {
		for (const id of ['professional', 'card']) {
			const html = signatureTemplates.find((t) => t.id === id)!.render(full);
			expect(html).toContain('<a href="https://smith.test"');
		}
	});

	it('joins title and company on one line in the card template', () => {
		const card = signatureTemplates.find((t) => t.id === 'card')!;
		expect(signatureText(card.render(full))).toContain('Engineer at Smith & Sons');
		expect(signatureText(card.render({ ...full, title: '' }))).toContain('Smith & Sons');
	});

	it('separates phone and website with a middle dot in the bold template', () => {
		const bold = signatureTemplates.find((t) => t.id === 'bold')!;
		expect(signatureText(bold.render(full))).toContain('+31 20 123 4567 · https://smith.test');
		expect(signatureText(bold.render({ ...full, website: '' }))).not.toContain('·');
	});
});

describe('signature content', () => {
	it('keeps the plain text the user wrote', () => {
		expect(signatureContent(' <p>Ann</p> ', ' Ann S. ')).toEqual({
			html: '<p>Ann</p>',
			text: 'Ann S.'
		});
	});

	it('derives the plain text from the HTML when none was written', () => {
		expect(signatureContent('<p>Ann</p><p>Engineer</p>', '  ')).toEqual({
			html: '<p>Ann</p><p>Engineer</p>',
			text: 'AnnEngineer'
		});
	});

	it('is empty for an empty signature', () => {
		expect(signatureContent('', '')).toEqual({ html: '', text: '' });
	});
});

describe('rule definition', () => {
	it('names an unnamed rule and enables it', () => {
		const def = ruleDefinition('   ', 'or', [], []);
		expect(def).toEqual({
			name: 'Untitled rule',
			enabled: true,
			logic: 'or',
			conditions: [],
			actions: []
		});
	});

	it('trims the name', () => {
		expect(ruleDefinition('  Newsletters ', 'and', [], []).name).toBe('Newsletters');
	});

	it('drops conditions without a value', () => {
		const def = ruleDefinition(
			'r',
			'and',
			[
				{ field: 'from', operator: 'contains', value: 'news@' },
				{ field: 'subject', operator: 'is', value: '   ' }
			],
			[]
		);
		expect(def.conditions).toEqual([{ field: 'from', operator: 'contains', value: 'news@' }]);
	});

	it('keeps mark-read and delete without a value, and drops other actions without one', () => {
		const def = ruleDefinition(
			'r',
			'and',
			[],
			[
				{ type: 'mark-read', value: '' },
				{ type: 'delete', value: '' },
				{ type: 'move', value: '' },
				{ type: 'forward', value: ' ' },
				{ type: 'keep', value: '' },
				{ type: 'move', value: 'Newsletters' }
			]
		);
		expect(def.actions.map((a) => a.type)).toEqual(['mark-read', 'delete', 'move']);
		expect(def.actions[2].value).toBe('Newsletters');
	});
});

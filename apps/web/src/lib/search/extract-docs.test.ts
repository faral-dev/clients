import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FaralDocument } from '$lib/api/types.js';

const h = vi.hoisted(() => ({ decryptDocContent: vi.fn() }));
vi.mock('$lib/vault/docs-crypto.js', () => ({ decryptDocContent: h.decryptDocContent }));

import { docToSearchDoc } from './extract-docs.js';

function doc(over: Partial<FaralDocument> = {}): FaralDocument {
	return {
		id: 'doc-1',
		tenant_id: 't',
		owner_id: 'u',
		title: 'Launch plan',
		content_json: { _encrypted: 'aes:ciphertext' },
		is_vault: false,
		created_at: '2026-01-01T00:00:00Z',
		updated_at: '2026-01-01T00:00:00Z',
		...over
	};
}

beforeEach(() => {
	h.decryptDocContent.mockReset();
});

describe('docToSearchDoc', () => {
	it('indexes the text of a decrypted TipTap document, nested nodes included', async () => {
		h.decryptDocContent.mockResolvedValue({
			type: 'doc',
			content: [
				{ type: 'heading', content: [{ type: 'text', text: 'Goals' }] },
				{
					type: 'bulletList',
					content: [
						{
							type: 'listItem',
							content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Ship v2' }] }]
						},
						{
							type: 'listItem',
							content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hire' }] }]
						}
					]
				},
				{ type: 'image', attrs: { src: 'x' } }
			]
		});

		const out = await docToSearchDoc(doc());

		expect(out).toEqual({ id: 'doc-1', title: 'Launch plan', content: 'Goals Ship v2 Hire' });
		expect(h.decryptDocContent).toHaveBeenCalledWith(
			'doc-1',
			{ _encrypted: 'aes:ciphertext' },
			null
		);
	});

	it('indexes spreadsheet sheet names and string and number cells', async () => {
		h.decryptDocContent.mockResolvedValue({
			sheets: [
				{
					name: 'Budget',
					rows: [
						{ cells: [{ value: 'Rent' }, { value: 1200 }, { value: null }, {}] },
						{ cells: [{ value: 'Travel' }, { value: 0 }] },
						{ notCells: true }
					]
				},
				{ rows: [] }
			]
		});

		const out = await docToSearchDoc(doc({ title: 'Q3 sheet' }));

		expect(out.content).toBe('Budget Rent 1200 Travel 0');
	});

	it('indexes the title only when the content cannot be decrypted', async () => {
		h.decryptDocContent.mockRejectedValue(new Error('content key unavailable'));
		const out = await docToSearchDoc(doc());
		expect(out).toEqual({ id: 'doc-1', title: 'Launch plan', content: '' });
	});

	it('does not try to decrypt a document without content', async () => {
		const out = await docToSearchDoc(doc({ content_json: undefined, title: '' }));
		expect(out).toEqual({ id: 'doc-1', title: '', content: '' });
		expect(h.decryptDocContent).not.toHaveBeenCalled();
	});

	it('ignores content that is not an object tree', async () => {
		h.decryptDocContent.mockResolvedValue('just a string');
		expect((await docToSearchDoc(doc())).content).toBe('');
	});

	it('caps the indexed content at 5,000 characters', async () => {
		h.decryptDocContent.mockResolvedValue({
			content: [{ type: 'text', text: 'word '.repeat(2_000) }]
		});
		expect((await docToSearchDoc(doc())).content).toHaveLength(5_000);
	});
});

// Extract searchable plaintext from Faral documents (TipTap JSON, encrypted).

import { decryptDocContent } from '$lib/vault/docs-crypto.js';
import type { FaralDocument } from '$lib/api/types.js';
import type { DocsSearchDoc } from './protocol.js';

/** Recursively extract text from TipTap JSON content nodes. */
function extractTipTapText(node: unknown): string {
	if (!node || typeof node !== 'object') return '';
	const n = node as Record<string, unknown>;

	let text = '';
	if (typeof n.text === 'string') text += n.text + ' ';
	if (Array.isArray(n.content)) {
		for (const child of n.content) {
			text += extractTipTapText(child);
		}
	}
	// Spreadsheet: extract cell values
	if (Array.isArray(n.sheets)) {
		for (const sheet of n.sheets) {
			const s = sheet as Record<string, unknown>;
			if (typeof s.name === 'string') text += s.name + ' ';
			if (Array.isArray(s.rows)) {
				for (const row of s.rows) {
					if (Array.isArray((row as Record<string, unknown>).cells)) {
						for (const cell of (row as Record<string, unknown>).cells as unknown[]) {
							const c = cell as Record<string, unknown>;
							if (typeof c.value === 'string') text += c.value + ' ';
							if (typeof c.value === 'number') text += String(c.value) + ' ';
						}
					}
				}
			}
		}
	}
	return text;
}

/**
 * Convert a FaralDocument into a DocsSearchDoc for indexing.
 * Decrypts AES-encrypted content and extracts plaintext.
 */
export async function docToSearchDoc(doc: FaralDocument): Promise<DocsSearchDoc> {
	let contentText = '';
	if (doc.content_json) {
		try {
			const fileId = doc.file_id;
			const decrypted = await decryptDocContent(
				doc.id,
				doc.content_json,
				fileId ? async () => (await import('$lib/api/drive.js')).getFile(fileId) : null
			);
			contentText = extractTipTapText(decrypted).trim();
		} catch {
			// Decryption failure is non-critical for search
		}
	}

	return {
		id: doc.id,
		title: doc.title || '',
		content: contentText.slice(0, 5000)
	};
}

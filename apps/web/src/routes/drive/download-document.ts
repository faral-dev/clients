import { translate as faralTranslate } from '@faral/i18n';
/**
 * Download of a Faral document or spreadsheet from Drive. Their stored content is the editor's
 * encrypted content, not a file to hand over, so a document downloads as a Word file, made like
 * File > Download > Word in the editor. A spreadsheet is exported from its editor.
 */

import { toast } from '$lib/stores/toast.svelte.js';
import { saveFile } from '$lib/utils/platform.js';

export function isFaralDocument(name: string, mimeType?: string | null): boolean {
	return mimeType === 'application/vnd.faral.doc' || name.toLowerCase().endsWith('.fdoc');
}

export function isFaralSpreadsheet(name: string, mimeType?: string | null): boolean {
	return mimeType === 'application/vnd.faral.sheet' || name.toLowerCase().endsWith('.fxls');
}

/**
 * Download a Faral document as a Word file, or say what to do for a spreadsheet. Returns false
 * for any other file, which downloads as it is stored.
 */
export async function downloadFaralFile(item: {
	id: string;
	name: string;
	mimeType?: string | null;
}): Promise<boolean> {
	if (isFaralSpreadsheet(item.name, item.mimeType)) {
		toast.info('Open the spreadsheet and use File > Download to save it as Excel or CSV.');
		return true;
	}
	if (!isFaralDocument(item.name, item.mimeType)) return false;
	try {
		const { exportDocumentFile, docxFileName } = await import('../docs/[id]/export-document.js');
		const { blob, missingImages } = await exportDocumentFile(item.id);
		const url = URL.createObjectURL(blob);
		saveFile(url, docxFileName(item.name));
		URL.revokeObjectURL(url);
		if (missingImages > 0) {
			toast.error(
				missingImages === 1
					? 'One image could not be added to the Word file.'
					: `${missingImages} images could not be added to the Word file.`
			);
		}
	} catch (err) {
		console.error('Document download failed', err);
		toast.error(faralTranslate('helper.2301b8f0b81db341'));
	}
	return true;
}

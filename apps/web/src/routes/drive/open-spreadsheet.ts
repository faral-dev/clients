import { translate as faralTranslate } from '@faral/i18n';
import { driveStore } from '$lib/stores/drive.svelte.js';
import { docsStore } from '$lib/stores/docs.svelte.js';
import { toast } from '$lib/stores/toast.svelte.js';
import { openWindow } from '$lib/utils/platform.js';
import { importSpreadsheet } from '../docs/[id]/sheet-import.js';

export function isSpreadsheetFile(name: string, mime?: string | null): boolean {
	return (
		/\.xlsx?$/i.test(name) ||
		mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
		mime === 'application/vnd.ms-excel'
	);
}

/** Parse before creating anything; initial content uses the store's encrypted save path. */
export async function openDriveSpreadsheet(item: {
	id: string;
	name: string;
	mimeType?: string | null;
}): Promise<void> {
	try {
		const file = await driveStore.fetchDecryptedFile(
			item.id,
			item.mimeType || 'application/octet-stream'
		);
		const content = await importSpreadsheet(await file.arrayBuffer());
		const title = item.name.replace(/\.xlsx?$/i, '');
		const doc = await docsStore.createDocument(title, false, 'spreadsheet', content);
		if (doc) openWindow(`/docs/${doc.id}`, { title });
	} catch (err) {
		console.error('Failed to open Drive spreadsheet:', err);
		toast.error(faralTranslate('helper.8ec842542b638952'));
	}
}

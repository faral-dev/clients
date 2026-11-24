/**
 * A Faral document downloaded from Drive, as a Word file. The stored content is decrypted with
 * the document file's key, as when it is opened, and converted like File > Download > Word in the
 * editor, images included.
 */

import { getSchema } from '@tiptap/core';
import { Node as PMNode } from '@tiptap/pm/model';
import * as docsApi from '$lib/api/docs.js';
import { decryptDocContent, registerDocFile } from '$lib/vault/docs-crypto.js';
import { documentExtensions } from './document-extensions.js';
import { documentToDocx, type DocxExport } from './docx-export.js';
import { imageForExport } from './encrypted-image.js';

/** The Word file of the document stored in Drive file `fileId`. */
export async function exportDocumentFile(fileId: string): Promise<DocxExport> {
	const { id } = await docsApi.getDocByFileID(fileId);
	const doc = await docsApi.getDocument(id);
	const { loadDriveRow } = await import('$lib/vault/drive-files.js');
	const file = doc.file_id ? await loadDriveRow(doc.file_id) : null;
	// The images decrypt with the file's key, found through this registration.
	if (file) registerDocFile(doc.id, file);
	const content = doc.content_json ? await decryptDocContent(doc.id, doc.content_json, file) : null;
	const json =
		content && typeof content === 'object' && 'type' in content
			? content
			: { type: 'doc', content: [] };
	const node = PMNode.fromJSON(getSchema(documentExtensions()), json);
	return documentToDocx(node, imageForExport);
}

/** The name of the Word file: the document's name with `.docx` in place of `.fdoc`. */
export function docxFileName(name: string): string {
	return `${name.replace(/\.fdoc$/i, '') || 'Document'}.docx`;
}

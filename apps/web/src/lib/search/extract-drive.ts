// Extract searchable data from drive items (filename-based indexing).

import type { DriveItem } from '$lib/api/types.js';
import type { DriveSearchDoc } from './protocol.js';

/**
 * Convert a DriveItem into a DriveSearchDoc for indexing.
 * Indexes the filename only. Content extraction (PDF, DOCX) is future work.
 */
export function driveItemToSearchDoc(item: DriveItem): DriveSearchDoc {
	return {
		id: item.id,
		name: item.name || '',
		content: ''
	};
}

import { describe, expect, it } from 'vitest';
import type { DriveItem } from '$lib/api/types.js';
import { driveItemToSearchDoc } from './extract-drive.js';

function item(over: Partial<DriveItem>): DriveItem {
	return {
		id: 'f1',
		name: 'Contract.pdf',
		mime_type: 'application/pdf',
		is_folder: false,
		size_bytes: 10,
		created_at: '2026-01-01T00:00:00Z',
		updated_at: '2026-01-01T00:00:00Z',
		is_vault: false,
		...over
	};
}

describe('driveItemToSearchDoc', () => {
	it('indexes the file name only', () => {
		expect(driveItemToSearchDoc(item({ s3_key: 'blobs/secret' }))).toEqual({
			id: 'f1',
			name: 'Contract.pdf',
			content: ''
		});
	});

	it('tolerates a missing name', () => {
		expect(driveItemToSearchDoc(item({ name: undefined as unknown as string })).name).toBe('');
	});
});

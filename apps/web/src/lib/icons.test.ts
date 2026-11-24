import { describe, expect, it } from 'vitest';
import {
	getFileIcon,
	getRoleIcon,
	ICON_ARCHIVE,
	ICON_CALENDAR_INVITE,
	ICON_DOCS,
	ICON_DRAFTS,
	ICON_FILE_ARCHIVE,
	ICON_FILE_AUDIO,
	ICON_FILE_CODE,
	ICON_FILE_GENERIC,
	ICON_FILE_IMAGE,
	ICON_FILE_PDF,
	ICON_FILE_PRESENTATION,
	ICON_FILE_SPREADSHEET,
	ICON_FILE_TEXT,
	ICON_FILE_VIDEO,
	ICON_FOLDER,
	ICON_INBOX,
	ICON_JUNK,
	ICON_SENT,
	ICON_SHEETS,
	ICON_TRASH
} from './icons';

describe('getFileIcon by MIME type', () => {
	it.each([
		['application/vnd.faral.doc', ICON_DOCS],
		['application/vnd.faral.sheet', ICON_SHEETS],
		['application/pdf', ICON_FILE_PDF],
		['image/png', ICON_FILE_IMAGE],
		['video/mp4', ICON_FILE_VIDEO],
		['audio/mpeg', ICON_FILE_AUDIO],
		['text/plain', ICON_FILE_TEXT],
		['text/plain; charset=utf-8', ICON_FILE_TEXT],
		['text/markdown', ICON_FILE_TEXT],
		['text/csv', ICON_FILE_SPREADSHEET],
		['application/vnd.ms-excel', ICON_FILE_SPREADSHEET],
		['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', ICON_FILE_SPREADSHEET],
		['application/vnd.oasis.opendocument.spreadsheet', ICON_FILE_SPREADSHEET],
		['application/zip', ICON_FILE_ARCHIVE],
		['application/x-tar', ICON_FILE_ARCHIVE],
		['application/gzip', ICON_FILE_ARCHIVE],
		['application/x-7z-compressed', ICON_FILE_ARCHIVE],
		['application/json', ICON_FILE_CODE],
		['application/xml', ICON_FILE_CODE],
		['text/javascript', ICON_FILE_CODE],
		['text/html', ICON_FILE_CODE],
		['text/x-go', ICON_FILE_CODE],
		['application/msword', ICON_FILE_TEXT],
		['application/vnd.openxmlformats-officedocument.wordprocessingml.document', ICON_FILE_TEXT],
		['application/vnd.oasis.opendocument.text', ICON_FILE_TEXT],
		['application/vnd.ms-powerpoint', ICON_FILE_PRESENTATION],
		// Office and OpenDocument presentations carry "document" in their MIME type too
		// ("officedocument", "opendocument"); they must still show as presentations.
		[
			'application/vnd.openxmlformats-officedocument.presentationml.presentation',
			ICON_FILE_PRESENTATION
		],
		['application/vnd.oasis.opendocument.presentation', ICON_FILE_PRESENTATION]
	])('%s', (mime, icon) => {
		expect(getFileIcon(mime).icon).toBe(icon);
	});

	it('gives every result a colour', () => {
		expect(getFileIcon('application/pdf')).toEqual({ icon: ICON_FILE_PDF, color: '#e53e3e' });
		expect(getFileIcon('image/webp').color).toBe('#38a169');
	});

	it('falls back to the extension when the MIME type says nothing useful', () => {
		expect(getFileIcon('application/octet-stream', 'report.PDF').icon).toBe(ICON_FILE_PDF);
		expect(getFileIcon('application/octet-stream', 'slides.pptx').icon).toBe(
			ICON_FILE_PRESENTATION
		);
	});
});

describe('getFileIcon by file name', () => {
	it.each([
		['notes.fdoc', ICON_DOCS],
		['budget.fxls', ICON_SHEETS],
		['letter.docx', ICON_FILE_TEXT],
		['README.md', ICON_FILE_TEXT],
		['data.CSV', ICON_FILE_SPREADSHEET],
		['deck.odp', ICON_FILE_PRESENTATION],
		['photo.jpeg', ICON_FILE_IMAGE],
		['clip.webm', ICON_FILE_VIDEO],
		['song.flac', ICON_FILE_AUDIO],
		['backup.tar.gz', ICON_FILE_ARCHIVE],
		['archive.7z', ICON_FILE_ARCHIVE],
		['main.go', ICON_FILE_CODE],
		['config.yml', ICON_FILE_CODE]
	])('%s', (name, icon) => {
		expect(getFileIcon(null, name).icon).toBe(icon);
		expect(getFileIcon(undefined, name).icon).toBe(icon);
	});

	it('uses the generic icon for unknown, missing or extension-less names', () => {
		const generic = { icon: ICON_FILE_GENERIC, color: 'var(--color-text-tertiary)' };
		expect(getFileIcon(null, 'mystery.xyz')).toEqual(generic);
		expect(getFileIcon(null, 'Makefile')).toEqual(generic);
		expect(getFileIcon(null, 'trailing.')).toEqual(generic);
		expect(getFileIcon()).toEqual(generic);
		expect(getFileIcon('', '')).toEqual(generic);
	});
});

describe('getRoleIcon', () => {
	it('maps every special mailbox role', () => {
		expect(getRoleIcon('inbox')).toBe(ICON_INBOX);
		expect(getRoleIcon('sent')).toBe(ICON_SENT);
		expect(getRoleIcon('drafts')).toBe(ICON_DRAFTS);
		expect(getRoleIcon('trash')).toBe(ICON_TRASH);
		expect(getRoleIcon('junk')).toBe(ICON_JUNK);
		expect(getRoleIcon('archive')).toBe(ICON_ARCHIVE);
	});

	it('shows the calendar-invite icon for the Invitations folder, whatever its case', () => {
		expect(getRoleIcon(null, 'Invitations')).toBe(ICON_CALENDAR_INVITE);
		expect(getRoleIcon(null, 'INVITATIONS')).toBe(ICON_CALENDAR_INVITE);
	});

	it('uses a plain folder for user folders and unknown roles', () => {
		expect(getRoleIcon(null)).toBe(ICON_FOLDER);
		expect(getRoleIcon(null, 'Projects')).toBe(ICON_FOLDER);
		expect(getRoleIcon('important', 'Important')).toBe(ICON_FOLDER);
	});
});

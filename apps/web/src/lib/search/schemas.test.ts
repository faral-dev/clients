import { describe, it, expect } from 'vitest';
import MiniSearch from 'minisearch';
import { schemas } from './schemas.js';
import { SCHEMA_VERSION } from './crypto.js';
import type { MailSearchDoc } from './protocol.js';

// Guard against the snippet→body class of bug: persisted snapshots are
// MiniSearch indexes serialized under whatever `fields` were current when
// written. Changing `fields` without bumping SCHEMA_VERSION leaves old
// snapshots hydrating under a mismatched field map, which silently breaks
// search. If this test fails because you intentionally changed a schema's
// fields, bump SCHEMA_VERSION in crypto.ts and update the expectations here.
describe('schema/version pinning', () => {
	it('current SCHEMA_VERSION matches the pinned field maps', () => {
		expect(SCHEMA_VERSION).toBe(0x04);
		expect(schemas.mail.fields).toEqual(['subject', 'from', 'to', 'body']);
		expect(schemas.drive.fields).toEqual(['name', 'content']);
		expect(schemas.docs.fields).toEqual(['title', 'content']);
		expect(schemas.chat.fields).toEqual(['sender', 'body']);
	});
});

// These tests pin the contract worker.ts depends on: the mail schema's
// storeFields must surface subject/from/body via getStoredFields so
// Amal's read_email and find_emails tools can pull body text without
// re-fetching encrypted mail.

describe('mail index schema', () => {
	const sampleDoc: MailSearchDoc = {
		id: 'm-1',
		subject: 'Q3 budget',
		from: 'alice@example.com',
		to: 'bob@example.com',
		body: 'Hey Bob, attached is the Q3 budget projection.'
	};

	function buildIndex() {
		return new MiniSearch({
			fields: schemas.mail.fields,
			storeFields: schemas.mail.storeFields
		});
	}

	it('stores id, subject, from, and body so getDoc returns useful content', () => {
		const idx = buildIndex();
		idx.add(sampleDoc);
		const stored = idx.getStoredFields('m-1');
		expect(stored).toBeDefined();
		expect(stored?.id).toBe('m-1');
		expect(stored?.subject).toBe('Q3 budget');
		expect(stored?.from).toBe('alice@example.com');
		expect(stored?.body).toContain('Q3 budget projection');
	});

	it('does not store the to field (kept narrow on purpose)', () => {
		const idx = buildIndex();
		idx.add(sampleDoc);
		const stored = idx.getStoredFields('m-1');
		// Asserting absence rather than "undefined" — if a future change
		// adds 'to' to storeFields we want this test to fail loud so
		// we revisit the snippet size budget.
		expect(stored).not.toHaveProperty('to');
	});

	it('returns undefined for an unknown id', () => {
		const idx = buildIndex();
		idx.add(sampleDoc);
		expect(idx.getStoredFields('nope')).toBeUndefined();
	});

	it('still searches the `to` field even though it is not stored', () => {
		const idx = buildIndex();
		idx.add(sampleDoc);
		const hits = idx.search('bob@example.com', schemas.mail.searchOptions);
		expect(hits.length).toBeGreaterThan(0);
		expect(hits[0].id).toBe('m-1');
	});

	it('round-trips through JSON serialization (snapshot/hydrate path)', () => {
		const idx = buildIndex();
		idx.add(sampleDoc);
		const serialized = JSON.stringify(idx.toJSON());
		const rehydrated = MiniSearch.loadJSON(serialized, {
			fields: schemas.mail.fields,
			storeFields: schemas.mail.storeFields
		});
		expect(rehydrated.getStoredFields('m-1')?.subject).toBe('Q3 budget');
		expect(rehydrated.getStoredFields('m-1')?.body).toContain('Q3 budget projection');
	});
});

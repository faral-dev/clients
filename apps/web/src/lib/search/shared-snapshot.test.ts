import { describe, expect, it } from 'vitest';
import { generateKey, type PrivateKey } from 'openpgp';
import {
	EXTRACTOR_VERSION,
	TOMBSTONE_TTL_MS,
	SnapshotUnreadableError,
	emptySnapshot,
	entryFromIndex,
	liveDocs,
	mergeInto,
	openSnapshot,
	parseSnapshotContent,
	preferEntry,
	pruneTombstones,
	putEntry,
	putTombstone,
	sealSnapshot,
	type SnapshotEntry
} from './shared-snapshot.js';

const R = 'res-1';

function entry(over: Partial<SnapshotEntry> = {}): SnapshotEntry {
	return {
		rev: 1000,
		x: EXTRACTOR_VERSION,
		body: 'decrypted',
		doc: { subject: 'Budget', from: 'Ann ann@example.com', to: '', body: 'numbers' },
		...over
	};
}

async function key(version: number): Promise<{ version: number; key: PrivateKey }> {
	const { privateKey } = await generateKey({
		type: 'ecc',
		curve: 'curve25519Legacy',
		userIDs: [{ email: `v${version}@resource.test` }],
		format: 'object'
	});
	return { version, key: privateKey };
}

describe('merge rules', () => {
	it('prefers a newer extractor, then a body it could read, then the later build', () => {
		const old = entry({ x: EXTRACTOR_VERSION - 1, rev: 9999 });
		const fresh = entry({ x: EXTRACTOR_VERSION, rev: 1 });
		expect(preferEntry(old, fresh)).toBe(fresh);

		// A member without the old key version must not blank out a body another member read.
		const readable = entry({ body: 'decrypted', rev: 1 });
		const failed = entry({
			body: 'failed',
			rev: 9999,
			doc: { subject: 'Budget', from: '', to: '', body: '' }
		});
		expect(preferEntry(readable, failed)).toBe(readable);
		expect(preferEntry(failed, readable)).toBe(readable);

		const earlier = entry({ rev: 1 });
		const later = entry({ rev: 2 });
		expect(preferEntry(earlier, later)).toBe(later);
		expect(preferEntry(later, earlier)).toBe(later);
	});

	it('lets a tombstone beat any entry, before or after it arrives', () => {
		const c = emptySnapshot(R);
		expect(putEntry(c, 'e1', entry())).toBe(true);
		expect(putTombstone(c, 'e1', 5)).toBe(true);
		expect(c.entries.e1).toBeUndefined();
		expect(putEntry(c, 'e1', entry({ rev: 99999 }))).toBe(false);
		expect(c.entries.e1).toBeUndefined();
	});

	it('merges both sides and reports what the local index must change', () => {
		const local = emptySnapshot(R);
		putEntry(local, 'keep', entry());
		putEntry(local, 'gone', entry());
		putEntry(local, 'stale', entry({ body: 'failed' }));

		const remote = emptySnapshot(R);
		putTombstone(remote, 'gone', 50);
		putEntry(
			remote,
			'stale',
			entry({ body: 'decrypted', doc: { subject: 's', from: '', to: '', body: 'better' } })
		);
		putEntry(remote, 'new', entry());
		putEntry(remote, 'keep', entry({ rev: 1 })); // older than ours: ours stays

		const { changed, removed } = mergeInto(local, remote);

		expect(removed).toEqual(['gone']);
		expect(changed.sort()).toEqual(['new', 'stale']);
		expect(Object.keys(local.entries).sort()).toEqual(['keep', 'new', 'stale']);
		expect(local.entries.stale.doc.body).toBe('better');
		expect(local.tombstones.gone).toBe(50);
	});

	it('forgets tombstones older than the retention window', () => {
		const c = emptySnapshot(R);
		const now = 10 * TOMBSTONE_TTL_MS;
		putTombstone(c, 'old', now - TOMBSTONE_TTL_MS - 1);
		putTombstone(c, 'recent', now - 1);
		pruneTombstones(c, now);
		expect(Object.keys(c.tombstones)).toEqual(['recent']);
	});

	it('turns an indexed email into an entry and back into a search document', () => {
		const e = entryFromIndex(
			{ doc: { id: 'e9', subject: 'Hi', from: 'x', to: 'y', body: 'z' }, body: 'plain' },
			42
		);
		expect(e).toEqual({
			rev: 42,
			x: EXTRACTOR_VERSION,
			body: 'plain',
			doc: { subject: 'Hi', from: 'x', to: 'y', body: 'z' }
		});
		const c = emptySnapshot(R);
		putEntry(c, 'e9', e);
		expect(liveDocs(c)).toEqual([{ id: 'e9', subject: 'Hi', from: 'x', to: 'y', body: 'z' }]);
	});
});

describe('parseSnapshotContent', () => {
	it('refuses another format, version or mailbox', () => {
		const ok = {
			format: 'faral.mail-search',
			version: 1,
			resourceId: R,
			entries: {},
			tombstones: {}
		};
		expect(parseSnapshotContent(ok, R).resourceId).toBe(R);
		expect(() => parseSnapshotContent({ ...ok, format: 'x' }, R)).toThrow(SnapshotUnreadableError);
		expect(() => parseSnapshotContent({ ...ok, version: 2 }, R)).toThrow(SnapshotUnreadableError);
		expect(() => parseSnapshotContent(ok, 'res-2')).toThrow(/another mailbox/);
		expect(() => parseSnapshotContent(null, R)).toThrow(SnapshotUnreadableError);
	});

	it('drops malformed entries, caps fields, and keeps tombstones winning', () => {
		const parsed = parseSnapshotContent(
			{
				format: 'faral.mail-search',
				version: 1,
				resourceId: R,
				entries: {
					good: entry(),
					long: entry({
						doc: { subject: 's'.repeat(10_000), from: '', to: '', body: 'b'.repeat(80_000) }
					}),
					noRev: { ...entry(), rev: 'x' },
					badBody: { ...entry(), body: 'stolen' },
					noDoc: { rev: 1, x: 1, body: 'plain' },
					deleted: entry()
				},
				tombstones: { deleted: 7, junk: 'x' }
			},
			R
		);
		expect(Object.keys(parsed.entries).sort()).toEqual(['good', 'long']);
		expect(parsed.entries.long.doc.subject).toHaveLength(4_000);
		expect(parsed.entries.long.doc.body).toHaveLength(50_000);
		expect(parsed.tombstones).toEqual({ deleted: 7 });
	});
});

describe('envelope', () => {
	it('round-trips, wrapped to the version it names, and opens with any held version', async () => {
		const [v1, v2] = await Promise.all([key(1), key(2)]);
		const content = emptySnapshot(R);
		putEntry(content, 'e1', entry());
		putTombstone(content, 'e2', 3);

		const sealed = await sealSnapshot(content, R, v2);
		expect(new TextDecoder().decode(sealed.slice(0, 4))).toBe('FMS1');

		expect(await openSnapshot(sealed, R, [v2, v1])).toEqual(content);
		await expect(openSnapshot(sealed, R, [v1])).rejects.toThrow(/key version 2/);
	});

	it('uses a new AES key for every save', async () => {
		const v1 = await key(1);
		const content = emptySnapshot(R);
		const a = await sealSnapshot(content, R, v1);
		const b = await sealSnapshot(content, R, v1);
		expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
	});

	it('cannot be replayed as another mailbox’s snapshot, or tampered with', async () => {
		const v1 = await key(1);
		const sealed = await sealSnapshot(emptySnapshot(R), R, v1);

		await expect(openSnapshot(sealed, 'res-2', [v1])).rejects.toThrow(SnapshotUnreadableError);

		const flipped = sealed.slice();
		flipped[flipped.length - 1] ^= 1;
		await expect(openSnapshot(flipped, R, [v1])).rejects.toThrow(/decryption failed/);

		// Claiming another key version breaks the additional data as well.
		const relabelled = sealed.slice();
		new DataView(relabelled.buffer).setUint32(4, 9);
		await expect(openSnapshot(relabelled, R, [{ ...v1, version: 9 }])).rejects.toThrow(
			SnapshotUnreadableError
		);

		await expect(openSnapshot(new Uint8Array([1, 2, 3]), R, [v1])).rejects.toThrow(
			/not a search snapshot/
		);
		await expect(openSnapshot(sealed.slice(0, 20), R, [v1])).rejects.toThrow(/truncated/);
	});
});

/** A hand-built envelope, to reach failures sealSnapshot never produces. */
async function envelope(
	v: { version: number; key: PrivateKey },
	resourceId: string,
	rawKey: Uint8Array,
	plaintext: Uint8Array
): Promise<Uint8Array> {
	const { createMessage, encrypt } = await import('openpgp');
	const wrapped = (await encrypt({
		message: await createMessage({ binary: rawKey }),
		encryptionKeys: v.key.toPublic(),
		format: 'binary'
	})) as Uint8Array;
	const u32 = (n: number) => {
		const b = new Uint8Array(4);
		new DataView(b.buffer).setUint32(0, n);
		return b;
	};
	const magic = new TextEncoder().encode('FMS1');
	const aad = new Uint8Array([
		...magic,
		...u32(v.version),
		...new TextEncoder().encode(resourceId)
	]);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const aes = await crypto.subtle.importKey(
		'raw',
		rawKey.length === 32 ? new Uint8Array(rawKey) : new Uint8Array(32),
		'AES-GCM',
		false,
		['encrypt']
	);
	const ct = new Uint8Array(
		await crypto.subtle.encrypt(
			{ name: 'AES-GCM', iv, additionalData: new Uint8Array(aad) },
			aes,
			new Uint8Array(plaintext)
		)
	);
	return new Uint8Array([
		...magic,
		...u32(v.version),
		...u32(wrapped.length),
		...wrapped,
		...iv,
		...ct
	]);
}

describe('envelope failures a writer could cause', () => {
	it('refuses a wrapped key of the wrong length', async () => {
		const v1 = await key(1);
		const bytes = await envelope(
			v1,
			R,
			crypto.getRandomValues(new Uint8Array(16)),
			new Uint8Array([1])
		);
		await expect(openSnapshot(bytes, R, [v1])).rejects.toThrow(/decryption failed/);
	});

	it('refuses content that decrypts but is not a gzip’d snapshot', async () => {
		const v1 = await key(1);
		const bytes = await envelope(
			v1,
			R,
			crypto.getRandomValues(new Uint8Array(32)),
			new TextEncoder().encode('not gzip')
		);
		await expect(openSnapshot(bytes, R, [v1])).rejects.toThrow(/corrupt content/);
	});
});

describe('tombstones', () => {
	it('keeps the later deletion time, and reports a change only when something changed', () => {
		const c = emptySnapshot(R);
		expect(putTombstone(c, 'e1', 100)).toBe(true);
		expect(putTombstone(c, 'e1', 50)).toBe(false);
		expect(c.tombstones.e1).toBe(100);
		expect(putTombstone(c, 'e1', 200)).toBe(true);
		expect(c.tombstones.e1).toBe(200);
	});
});

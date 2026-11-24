// The shared search snapshot of one shared mailbox (docs/designs/shared-mailbox-search.md,
// Phase 3).
//
// One snapshot per mailbox is stored on the server and shared by every member who can read the
// mailbox. It is a portable document set, not a serialized MiniSearch index: each platform builds
// its own local index from it. Members merge their changes into it rather than overwriting it,
// so the rules below decide, per email, which of two versions of an entry survives.
//
// Envelope (all integers big-endian):
//   "FMS1" | key version (u32) | wrapped-key length (u32) | wrapped key | IV (12) | ciphertext
// The AES-256 key is new for every save and is wrapped (OpenPGP) to the resource key version
// named in the header, the newest one the writer holds. When a member is removed, the resource
// key rotates and the next save is wrapped to the new version, which the removed member lacks.
// The ciphertext is AES-256-GCM over gzip'd JSON, with the magic, the key version and the
// resource id as additional data, so a snapshot cannot be replayed as another mailbox's.

import type { BodyState, MailIndexEntry, VersionedKey } from './extract.js';
import type { MailSearchDoc } from './protocol.js';

export const SNAPSHOT_FORMAT = 'faral.mail-search';
export const SNAPSHOT_VERSION = 1;

/** Bump when emailToSearchEntry extracts differently: an entry from a newer extractor wins. */
export const EXTRACTOR_VERSION = 1;

/**
 * How long a deletion is remembered. A design choice: long enough for every member's running
 * session to have merged it, after which the email is simply absent from the mailbox and so
 * never indexed again (JMAP does not reuse email ids).
 */
export const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** Field caps applied to snapshot input; a member could otherwise write anything. */
const MAX_HEADER_FIELD = 4_000;
const MAX_BODY = 50_000;

const MAGIC = new TextEncoder().encode('FMS1');

export interface SnapshotEntry {
	/** When the entry was built (ms since epoch). The later one wins a tie. */
	rev: number;
	/** The extractor version that built it. */
	x: number;
	body: BodyState;
	doc: Omit<MailSearchDoc, 'id'>;
}

export interface SnapshotContent {
	format: typeof SNAPSHOT_FORMAT;
	version: typeof SNAPSHOT_VERSION;
	resourceId: string;
	entries: Record<string, SnapshotEntry>;
	/** Deleted email ids and when they were deleted. A tombstone always beats an entry. */
	tombstones: Record<string, number>;
}

export class SnapshotUnreadableError extends Error {
	constructor(reason: string) {
		super(`The shared search snapshot cannot be read: ${reason}`);
		this.name = 'SnapshotUnreadableError';
	}
}

export function emptySnapshot(resourceId: string): SnapshotContent {
	return {
		format: SNAPSHOT_FORMAT,
		version: SNAPSHOT_VERSION,
		resourceId,
		entries: {},
		tombstones: {}
	};
}

export function entryFromIndex(entry: MailIndexEntry, now = Date.now()): SnapshotEntry {
	const { id: _id, ...doc } = entry.doc;
	return { rev: now, x: EXTRACTOR_VERSION, body: entry.body, doc };
}

export function docOf(id: string, entry: SnapshotEntry): MailSearchDoc {
	return { id, ...entry.doc };
}

/** Every email the snapshot holds as a search document. */
export function liveDocs(content: SnapshotContent): MailSearchDoc[] {
	return Object.entries(content.entries).map(([id, entry]) => docOf(id, entry));
}

const BODY_RANK: Record<BodyState, number> = { failed: 0, plain: 1, decrypted: 1 };

/** Which of two entries for the same email survives a merge. */
export function preferEntry(a: SnapshotEntry, b: SnapshotEntry): SnapshotEntry {
	if (a.x !== b.x) return a.x > b.x ? a : b;
	if (BODY_RANK[a.body] !== BODY_RANK[b.body]) return BODY_RANK[a.body] > BODY_RANK[b.body] ? a : b;
	return b.rev > a.rev ? b : a;
}

/** Record an entry unless the email was deleted or a better entry is held. True if it changed. */
export function putEntry(content: SnapshotContent, id: string, entry: SnapshotEntry): boolean {
	if (id in content.tombstones) return false;
	const current = content.entries[id];
	const winner = current ? preferEntry(current, entry) : entry;
	if (winner === current) return false;
	content.entries[id] = winner;
	return true;
}

/** Record a deletion. True if the snapshot changed. */
export function putTombstone(content: SnapshotContent, id: string, at = Date.now()): boolean {
	const hadEntry = id in content.entries;
	delete content.entries[id];
	const previous = content.tombstones[id];
	if (previous !== undefined && previous >= at) return hadEntry;
	content.tombstones[id] = at;
	return true;
}

/**
 * Merge `source` into `target`. Returns the ids whose entry in `target` changed (to re-index)
 * and the ids that were removed (to drop from the local index).
 */
export function mergeInto(
	target: SnapshotContent,
	source: SnapshotContent
): { changed: string[]; removed: string[] } {
	const changed: string[] = [];
	const removed: string[] = [];
	for (const [id, at] of Object.entries(source.tombstones)) {
		const hadEntry = id in target.entries;
		putTombstone(target, id, at);
		if (hadEntry) removed.push(id);
	}
	for (const [id, entry] of Object.entries(source.entries)) {
		if (putEntry(target, id, entry)) changed.push(id);
	}
	return { changed, removed };
}

/** Forget deletions older than the retention window. */
export function pruneTombstones(content: SnapshotContent, now = Date.now()): void {
	for (const [id, at] of Object.entries(content.tombstones)) {
		if (now - at > TOMBSTONE_TTL_MS) delete content.tombstones[id];
	}
}

// --- Validation -----------------------------------------------------------------------------

function str(v: unknown, max: number): string | null {
	return typeof v === 'string' ? v.slice(0, max) : null;
}

function finite(v: unknown): number | null {
	return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/**
 * Parse snapshot JSON written by any member. The shape is checked and fields are capped;
 * malformed entries are dropped rather than failing the whole snapshot.
 */
export function parseSnapshotContent(json: unknown, resourceId: string): SnapshotContent {
	if (!json || typeof json !== 'object') throw new SnapshotUnreadableError('not an object');
	const raw = json as Record<string, unknown>;
	if (raw.format !== SNAPSHOT_FORMAT) throw new SnapshotUnreadableError('unknown format');
	if (raw.version !== SNAPSHOT_VERSION) throw new SnapshotUnreadableError('unsupported version');
	if (raw.resourceId !== resourceId)
		throw new SnapshotUnreadableError('written for another mailbox');

	const content = emptySnapshot(resourceId);
	const tombstones = raw.tombstones && typeof raw.tombstones === 'object' ? raw.tombstones : {};
	for (const [id, at] of Object.entries(tombstones as Record<string, unknown>)) {
		const when = finite(at);
		if (id && when !== null) content.tombstones[id] = when;
	}
	const entries = raw.entries && typeof raw.entries === 'object' ? raw.entries : {};
	for (const [id, value] of Object.entries(entries as Record<string, unknown>)) {
		if (!id || id in content.tombstones || !value || typeof value !== 'object') continue;
		const e = value as Record<string, unknown>;
		const doc = (e.doc && typeof e.doc === 'object' ? e.doc : {}) as Record<string, unknown>;
		const rev = finite(e.rev);
		const x = finite(e.x);
		const body =
			e.body === 'plain' || e.body === 'decrypted' || e.body === 'failed' ? e.body : null;
		const subject = str(doc.subject, MAX_HEADER_FIELD);
		const from = str(doc.from, MAX_HEADER_FIELD);
		const to = str(doc.to, MAX_HEADER_FIELD);
		const text = str(doc.body, MAX_BODY);
		if (
			rev === null ||
			x === null ||
			body === null ||
			subject === null ||
			from === null ||
			to === null ||
			text === null
		) {
			continue;
		}
		content.entries[id] = { rev, x, body, doc: { subject, from, to, body: text } };
	}
	return content;
}

// --- Envelope -------------------------------------------------------------------------------

function u32(n: number): Uint8Array {
	const out = new Uint8Array(4);
	new DataView(out.buffer).setUint32(0, n);
	return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

function additionalData(keyVersion: number, resourceId: string): Uint8Array {
	return concat(MAGIC, u32(keyVersion), new TextEncoder().encode(resourceId));
}

async function gzip(bytes: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new CompressionStream('gzip'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([bytes as BlobPart])
		.stream()
		.pipeThrough(new DecompressionStream('gzip'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Encrypt a snapshot to a resource key version (normally the newest the writer holds). */
export async function sealSnapshot(
	content: SnapshotContent,
	resourceId: string,
	key: VersionedKey
): Promise<Uint8Array> {
	const plaintext = await gzip(new TextEncoder().encode(JSON.stringify(content)));
	const raw = crypto.getRandomValues(new Uint8Array(32));
	const aesKey = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt']);
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const ciphertext = new Uint8Array(
		await crypto.subtle.encrypt(
			{
				name: 'AES-GCM',
				iv,
				additionalData: additionalData(key.version, resourceId) as BufferSource
			},
			aesKey,
			plaintext as BufferSource
		)
	);

	const { createMessage, encrypt } = await import('openpgp');
	const wrapped = (await encrypt({
		message: await createMessage({ binary: raw }),
		encryptionKeys: key.key.toPublic(),
		format: 'binary'
	})) as Uint8Array;
	raw.fill(0);

	return concat(MAGIC, u32(key.version), u32(wrapped.length), wrapped, iv, ciphertext);
}

/** Decrypt a snapshot with whichever held key version it names. */
export async function openSnapshot(
	bytes: Uint8Array,
	resourceId: string,
	keyring: VersionedKey[]
): Promise<SnapshotContent> {
	if (bytes.length < 12 || !MAGIC.every((b, i) => bytes[i] === b)) {
		throw new SnapshotUnreadableError('not a search snapshot');
	}
	const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
	const keyVersion = view.getUint32(4);
	const wrappedLength = view.getUint32(8);
	const ivAt = 12 + wrappedLength;
	if (ivAt + 12 + 16 > bytes.length) throw new SnapshotUnreadableError('truncated');
	const key = keyring.find((k) => k.version === keyVersion);
	if (!key)
		throw new SnapshotUnreadableError(
			`encrypted to key version ${keyVersion}, which you do not hold`
		);

	let plaintext: Uint8Array;
	try {
		const { readMessage, decrypt } = await import('openpgp');
		const unwrapped = await decrypt({
			message: await readMessage({ binaryMessage: bytes.slice(12, ivAt) }),
			decryptionKeys: key.key,
			format: 'binary'
		});
		const raw = unwrapped.data as Uint8Array;
		if (raw.length !== 32) throw new Error('bad key length');
		const aesKey = await crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, [
			'decrypt'
		]);
		raw.fill(0);
		plaintext = new Uint8Array(
			await crypto.subtle.decrypt(
				{
					name: 'AES-GCM',
					iv: bytes.slice(ivAt, ivAt + 12) as BufferSource,
					additionalData: additionalData(keyVersion, resourceId) as BufferSource
				},
				aesKey,
				bytes.slice(ivAt + 12) as BufferSource
			)
		);
	} catch {
		throw new SnapshotUnreadableError('decryption failed');
	}

	let json: unknown;
	try {
		json = JSON.parse(new TextDecoder().decode(await gunzip(plaintext)));
	} catch {
		throw new SnapshotUnreadableError('corrupt content');
	}
	return parseSnapshotContent(json, resourceId);
}

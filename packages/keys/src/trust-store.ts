/**
 * Where an account keeps what it trusts: the identities it has pinned for other people, and
 * the marks "this organization's key was certified" and "a signed copy of this organization
 * key was used" (trust.ts, org-admin-key.ts).
 *
 * Pins in one browser's storage protect only that browser: a new browser, or the admin portal
 * on its own origin, would trust on first use again. So the entries are also kept in the
 * account, as one blob wrapped under the account root secret. The server stores it and can
 * neither read it nor make one. It can serve an older copy of it; that only loses the newest
 * entries on a browser that has none of its own, and never those the browser already holds,
 * because what is local is never dropped by a merge.
 *
 * Each app supplies its storage, how to reach the server, and how to wrap under the root.
 */

import { addressOfUserIDs } from './owner-address.js';

/** Storage keys that belong to the trust store. */
export const TRUST_PREFIXES = [
	'faral:key-pin:',
	'faral:org-key-certified:',
	// No longer written: the admin portal refuses every unsigned copy. Kept so that a stored
	// entry is still carried, not dropped as unknown.
	'faral:org-admin-copy-signed:',
	'faral:org-key-pin:',
	'faral:mailbox-key-certified:',
	'faral:key-checked:',
	'faral:key-pq:',
	'faral:mail-key-pq:',
	'faral:key-newest:',
	// The owner of an organization, as the admin portal remembers it (trust.ts
	// checkOwnershipKey). A store from before this entry has none; that reads as "no owner
	// remembered yet".
	'faral:org-owner:'
];

export type LocalStorageLike = Pick<Storage, 'getItem' | 'setItem' | 'key' | 'length'> &
	Partial<Pick<Storage, 'removeItem'>>;

/**
 * Marks whose entries a store holds: the account's own mark (`trustOwnerMark`). It is not a
 * trust entry. This browser's storage carries it, and so does the account's copy, next to the
 * entries.
 */
export const TRUST_OWNER_KEY = 'faral:trust-owner';

/**
 * The mark of an account: a generation number and the fingerprint of its Master key.
 *
 * Generation 2 (2026-11-18) is the first one the account's copy carries. A browser marked
 * with the bare fingerprint (generation 1) may have merged an unmarked copy that an earlier
 * account's browser wrote; its entries are discarded once, like those of another account.
 */
export function trustOwnerMark(owner: TrustStoreOwner): string {
	return `2:${owner.fingerprint.toLowerCase()}`;
}

/** The account that is signed in: its address and the fingerprint of its Master key. */
export interface TrustStoreOwner {
	address: string;
	fingerprint: string;
}

/** The owner a Master key stands for, or null when the key names no address. */
export function trustStoreOwnerOf(
	masterKey: { getUserIDs(): string[]; getFingerprint(): string } | null
): TrustStoreOwner | null {
	if (!masterKey) return null;
	const address = addressOfUserIDs(masterKey.getUserIDs());
	return address ? { address, fingerprint: masterKey.getFingerprint().toLowerCase() } : null;
}

/** Thrown by `save` when the stored blob changed since it was loaded. */
export class TrustStoreConflict extends Error {
	constructor() {
		super('The trust store was changed by another session');
		this.name = 'TrustStoreConflict';
	}
}

export interface TrustStoreDeps {
	/** This browser's storage; may throw or return null when storage is blocked. */
	local(): LocalStorageLike | null;
	/** The account's stored blob and its version, or null when there is none. */
	load(): Promise<{ body: Uint8Array; version: number } | null>;
	/** Store the blob if the stored version is still `version` (0: none). Returns the new version; throws TrustStoreConflict otherwise. */
	save(body: Uint8Array, version: number): Promise<number>;
	/** Wrap under the account root. Null while the account root is not in hand: nothing is synced. */
	seal(plaintext: Uint8Array): Promise<Uint8Array | null>;
	/** Open a blob wrapped under the account root. */
	open(blob: Uint8Array): Promise<Uint8Array>;
	/**
	 * The account that is signed in. With it, this browser's entries are kept only when its
	 * storage is marked for that account (`TRUST_OWNER_KEY`). Without it, or when it answers
	 * null, every entry in the browser is taken as this account's.
	 */
	owner?(): TrustStoreOwner | null;
}

export interface TrustStore {
	/** The storage to hand to `createKeyTrust`: reads and writes go through this store. */
	storage(): Pick<Storage, 'getItem' | 'setItem'>;
	/**
	 * Merge this browser's entries with the account's. Call once the account's keys are open.
	 * Never throws: when the account's copy cannot be reached or read, this browser's own
	 * entries are used alone.
	 */
	hydrate(): Promise<void>;
	/** Resolves when every pending write to the account has finished. */
	settled(): Promise<void>;
}

const tracked = (key: string) => TRUST_PREFIXES.some((p) => key.startsWith(p));

const OWN_PIN_PREFIX = 'faral:key-pin:';

/** The fingerprint an own-address pin names, lower case; '' when there is none or it is unreadable. */
function pinnedFingerprint(raw: string | null | undefined): string {
	if (!raw) return '';
	try {
		const pin = JSON.parse(raw) as { fingerprint?: unknown };
		return typeof pin.fingerprint === 'string' ? pin.fingerprint.toLowerCase() : '';
	} catch {
		return '';
	}
}

/**
 * Whether the account's stored copy was written for another account than `owner`.
 *
 * An account pins its own identity when its app looks up its own address. A copy that names a
 * different identity for the owner's own address was written by the browser of an earlier
 * account with that address: every identity in it is from that time.
 */
function copyOfAnotherAccount(ownPin: unknown, owner: TrustStoreOwner): boolean {
	const pinned = pinnedFingerprint(typeof ownPin === 'string' ? ownPin : null);
	return pinned !== '' && pinned !== owner.fingerprint.toLowerCase();
}

export function createTrustStore(deps: TrustStoreDeps): TrustStore {
	const entries = new Map<string, string>();
	let version = 0;
	let hydrated = false;
	let dirty = false;
	let queue: Promise<void> = Promise.resolve();

	function local(): LocalStorageLike | null {
		try {
			return deps.local();
		} catch {
			return null;
		}
	}

	function owner(): TrustStoreOwner | null {
		try {
			const who = deps.owner?.() ?? null;
			return who && who.address && who.fingerprint
				? { address: who.address.trim().toLowerCase(), fingerprint: who.fingerprint.toLowerCase() }
				: null;
		} catch {
			return null;
		}
	}

	// Set when this browser holds another account's entries that could not be removed: they
	// are then not read either.
	let ignoreLocal = false;

	/**
	 * Keep this browser's entries only when its storage is marked for the account that is
	 * signed in. Entries under another mark, or under none, are discarded: an address that was
	 * deleted and made again is a new account, and a browser can serve more than one account.
	 * Merging another account's entries would make this one refuse the current keys of
	 * everyone that account knew, and would copy them to the account and from there to every
	 * other browser. The account's own copy is merged afterwards, so a browser of the same
	 * account that was never marked loses nothing the account holds.
	 */
	function claimLocal(): void {
		const who = owner();
		const store = local();
		if (!who || !store) return;
		try {
			if ((store.getItem(TRUST_OWNER_KEY) ?? '').toLowerCase() !== trustOwnerMark(who)) {
				const stale: string[] = [];
				for (let i = 0; i < store.length; i++) {
					const key = store.key(i);
					if (key && tracked(key)) stale.push(key);
				}
				if (store.removeItem) for (const key of stale) store.removeItem(key);
				else ignoreLocal = stale.length > 0;
			}
			store.setItem(TRUST_OWNER_KEY, trustOwnerMark(who));
		} catch {
			// Storage that cannot be read or written: nothing is claimed, and nothing was read.
		}
	}

	function readLocal(): void {
		const store = local();
		if (!store || ignoreLocal) return;
		try {
			for (let i = 0; i < store.length; i++) {
				const key = store.key(i);
				if (!key || !tracked(key) || entries.has(key)) continue;
				const value = store.getItem(key);
				if (value !== null) entries.set(key, value);
			}
		} catch {
			// Storage that cannot be listed: what was read so far is used.
		}
	}

	/** Add entries of the account's copy that this browser does not have. Local entries stay. */
	function mergeRemote(remote: Record<string, unknown>): void {
		const who = owner();
		// Only a copy that carries this account's mark is merged. A copy under another mark,
		// or under none, was written by a browser that did not know whose entries it held (an
		// earlier account with this address, or a client from before the mark). So is a copy
		// that pins another identity for the account's own address. Nothing is taken from
		// such a copy, and the next write replaces it.
		if (
			who &&
			(remote[TRUST_OWNER_KEY] !== trustOwnerMark(who) ||
				copyOfAnotherAccount(remote[OWN_PIN_PREFIX + who.address], who))
		) {
			dirty = true;
			return;
		}
		const store = local();
		for (const [key, value] of Object.entries(remote)) {
			if (!tracked(key) || typeof value !== 'string') continue;
			if (entries.has(key)) continue;
			entries.set(key, value);
			try {
				store?.setItem(key, value);
			} catch {
				// Kept in memory for this session.
			}
		}
	}

	async function pull(): Promise<Record<string, unknown> | null> {
		const stored = await deps.load();
		if (!stored) {
			version = 0;
			return null;
		}
		version = stored.version;
		try {
			const parsed = JSON.parse(new TextDecoder().decode(await deps.open(stored.body))) as {
				v?: number;
				entries?: Record<string, unknown>;
			};
			return parsed && parsed.v === 1 && parsed.entries ? parsed.entries : {};
		} catch {
			// A blob this account cannot open is not its own. Nothing is taken from it.
			return {};
		}
	}

	async function push(): Promise<void> {
		for (let attempt = 0; attempt < 3; attempt++) {
			const who = owner();
			const written: Record<string, string> = Object.fromEntries(entries);
			if (who) written[TRUST_OWNER_KEY] = trustOwnerMark(who);
			const body = await deps.seal(
				new TextEncoder().encode(JSON.stringify({ v: 1, entries: written }))
			);
			if (!body) return; // no root: this account keeps its pins in the browser only
			try {
				version = await deps.save(body, version);
				dirty = false;
				return;
			} catch (err) {
				if (!(err instanceof TrustStoreConflict)) throw err;
				// Another browser wrote first. Take what it added, then write the union.
				const remote = await pull();
				if (remote) mergeRemote(remote);
			}
		}
	}

	function schedule(): void {
		dirty = true;
		if (!hydrated) return; // written by hydrate, once the account's copy has been merged
		queue = queue.then(() => (dirty ? push() : undefined)).catch(() => {});
	}

	return {
		storage() {
			return {
				getItem(key: string) {
					if (!tracked(key)) return local()?.getItem(key) ?? null;
					const held = entries.get(key);
					if (held !== undefined) return held;
					if (ignoreLocal) return null;
					try {
						return local()?.getItem(key) ?? null;
					} catch {
						return null;
					}
				},
				setItem(key: string, value: string) {
					if (!tracked(key)) {
						local()?.setItem(key, value);
						return;
					}
					if (entries.get(key) === value) return;
					entries.set(key, value);
					try {
						local()?.setItem(key, value);
					} catch {
						// Kept in memory, and in the account once it is written.
					}
					schedule();
				}
			};
		},
		hydrate() {
			queue = queue
				.then(async () => {
					claimLocal();
					readLocal();
					const before = entries.size;
					const remote = await pull();
					if (remote) mergeRemote(remote);
					hydrated = true;
					const remoteCount = remote ? Object.keys(remote).filter(tracked).length : 0;
					// Write when this browser holds something the account's copy does not.
					if (dirty || entries.size > remoteCount || (before > 0 && !remote)) await push();
				})
				.catch(() => {
					hydrated = true;
				});
			return queue;
		},
		settled() {
			return queue;
		}
	};
}

/**
 * What the /s/ page keeps for the tab it runs in, so a refresh returns to the same place: the
 * link's secret (taken from the URL fragment, which the page then removes from the address bar)
 * and the folders opened. Session storage only: it is gone when the tab closes, and never sent
 * anywhere.
 *
 * The ikm, which exists once the passphrase has been entered, is kept in memory only. The
 * secret is what the address already held; the ikm is more than that, because it also stands
 * for the passphrase. After a refresh the page asks for the passphrase again.
 */

import { fromBase64, toBase64 } from '$lib/vault/key-wrap.js';
import { secretFromFragment } from '$lib/vault/link-crypto.js';

const PREFIX = 'faral:link:';

export interface Crumb {
	id: string;
	name: string;
}

interface Saved {
	secret?: string;
	path?: Crumb[];
}

/** The ikm of each link, with the secret it was derived for. Memory only. */
const ikms = new Map<string, { secret: string | undefined; ikm: Uint8Array<ArrayBuffer> }>();

function read(linkId: string): Saved {
	try {
		const raw = sessionStorage.getItem(PREFIX + linkId);
		const parsed = raw ? JSON.parse(raw) : {};
		if (!parsed || typeof parsed !== 'object') return {};
		// An earlier version stored the ikm here. It is removed, not used.
		if ('ikm' in parsed) {
			delete parsed.ikm;
			write(linkId, parsed);
		}
		return parsed;
	} catch {
		return {};
	}
}

function write(linkId: string, saved: Saved): void {
	try {
		sessionStorage.setItem(PREFIX + linkId, JSON.stringify(saved));
	} catch {
		/* storage full or off: a refresh asks again */
	}
}

/**
 * Take the secret from the URL fragment, if there is one, into this tab's storage, and remove the
 * fragment from the address bar and history. Returns the secret this tab holds for the link.
 */
export function takeSecret(
	linkId: string,
	loc: Location = location,
	hist: History = history
): Uint8Array | null {
	if (loc.hash) {
		const fromHash = secretFromFragment(loc.hash);
		hist.replaceState(hist.state, '', loc.pathname + loc.search);
		if (fromHash) {
			const saved = read(linkId);
			// A different secret is a different link: forget what was kept for the old one.
			if (saved.secret !== toBase64(fromHash)) write(linkId, { secret: toBase64(fromHash) });
			return fromHash;
		}
	}
	const kept = read(linkId).secret;
	return kept ? fromBase64(kept) : null;
}

export function savedIkm(linkId: string): Uint8Array<ArrayBuffer> | null {
	const secret = read(linkId).secret; // also removes an ikm an earlier version stored
	const kept = ikms.get(linkId);
	// An ikm belongs to one secret: after another secret arrived for this link, it is gone.
	if (!kept || kept.secret !== secret) {
		ikms.delete(linkId);
		return null;
	}
	return kept.ikm;
}

export function saveIkm(linkId: string, ikm: Uint8Array): void {
	ikms.set(linkId, { secret: read(linkId).secret, ikm: new Uint8Array(ikm) });
}

/** Forget the ikm (a wrong or changed passphrase), keeping the secret. */
export function forgetIkm(linkId: string): void {
	ikms.delete(linkId);
}

/** The folders opened below the linked one, outermost first. */
export function savedPath(linkId: string): Crumb[] {
	const path = read(linkId).path;
	return Array.isArray(path)
		? path.filter((c) => typeof c?.id === 'string' && typeof c?.name === 'string')
		: [];
}

export function savePath(linkId: string, path: Crumb[]): void {
	write(linkId, { ...read(linkId), path });
}

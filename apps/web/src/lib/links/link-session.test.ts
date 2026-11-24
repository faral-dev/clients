import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetIkm, savedIkm, savedPath, saveIkm, savePath, takeSecret } from './link-session.js';
import { toBase64Url } from '$lib/vault/link-crypto.js';

// What the /s/ page keeps for its tab: the secret from the fragment (removed from the address
// bar), the ikm once the passphrase is in, and the folders opened.

const store = new Map<string, string>();
Object.defineProperty(globalThis, 'sessionStorage', {
	writable: true,
	value: {
		getItem: (k: string) => store.get(k) ?? null,
		setItem: (k: string, v: string) => void store.set(k, v),
		removeItem: (k: string) => void store.delete(k)
	}
});

const LINK = 'link-1';
const secret = new Uint8Array(32).fill(7);
const loc = (hash: string) => ({ hash, pathname: '/s/link-1/f', search: '?x=1' }) as Location;
const hist = () => ({ state: { s: 1 }, replaceState: vi.fn() }) as unknown as History;

beforeEach(() => store.clear());

describe('link session', () => {
	it('takes the secret from the fragment, removes it, and keeps it for a refresh', () => {
		const h = hist();
		expect(takeSecret(LINK, loc('#' + toBase64Url(secret)), h)).toEqual(secret);
		expect(h.replaceState).toHaveBeenCalledWith({ s: 1 }, '', '/s/link-1/f?x=1');
		// After a refresh there is no fragment: the kept secret.
		expect(takeSecret(LINK, loc(''), hist())).toEqual(secret);
		expect(takeSecret('other', loc(''), hist())).toBeNull();
	});

	it('removes a fragment that isn’t a secret too, and keeps what it had', () => {
		takeSecret(LINK, loc('#' + toBase64Url(secret)), hist());
		const h = hist();
		expect(takeSecret(LINK, loc('#garbage'), h)).toEqual(secret);
		expect(h.replaceState).toHaveBeenCalled();
	});

	it('forgets the ikm of an old secret when a new one arrives', () => {
		takeSecret(LINK, loc('#' + toBase64Url(secret)), hist());
		saveIkm(LINK, new Uint8Array([1, 2]));
		expect(savedIkm(LINK)).toEqual(new Uint8Array([1, 2]));
		takeSecret(LINK, loc('#' + toBase64Url(secret)), hist());
		expect(savedIkm(LINK), 'same secret: kept').toEqual(new Uint8Array([1, 2]));
		takeSecret(LINK, loc('#' + toBase64Url(new Uint8Array(32).fill(8))), hist());
		expect(savedIkm(LINK)).toBeNull();
	});

	it('keeps and forgets the ikm, keeps the folders, and ignores what it can’t read', () => {
		saveIkm(LINK, new Uint8Array([3]));
		savePath(LINK, [{ id: 'a', name: 'A' }]);
		forgetIkm(LINK);
		expect(savedIkm(LINK)).toBeNull();
		expect(savedPath(LINK)).toEqual([{ id: 'a', name: 'A' }]);
		store.set(
			'faral:link:' + LINK,
			JSON.stringify({ path: [{ id: 'a', name: 'A' }, { id: 1 }, null] })
		);
		expect(savedPath(LINK)).toEqual([{ id: 'a', name: 'A' }]);
		store.set('faral:link:' + LINK, '{broken');
		expect(savedPath(LINK)).toEqual([]);
		store.set('faral:link:' + LINK, 'null');
		expect(savedIkm(LINK)).toBeNull();
	});

	it('never writes the ikm to storage, and removes one an earlier version left', () => {
		takeSecret(LINK, loc('#' + toBase64Url(secret)), hist());
		saveIkm(LINK, new Uint8Array([9, 9, 9, 9]));
		const stored = JSON.parse(store.get('faral:link:' + LINK)!);
		expect(Object.keys(stored)).toEqual(['secret']);
		expect(JSON.stringify(stored)).not.toContain(toBase64Url(new Uint8Array([9, 9, 9, 9])));

		store.set(
			'faral:link:' + LINK,
			JSON.stringify({ secret: stored.secret, ikm: 'bGVnYWN5', path: [] })
		);
		forgetIkm(LINK);
		expect(savedIkm(LINK), 'a stored ikm is not used').toBeNull();
		expect(store.get('faral:link:' + LINK)).not.toContain('bGVnYWN5');
	});

	it('carries on when storage refuses', () => {
		const set = sessionStorage.setItem;
		sessionStorage.setItem = () => {
			throw new Error('quota');
		};
		expect(() => saveIkm(LINK, new Uint8Array([1]))).not.toThrow();
		sessionStorage.setItem = set;
	});
});

/**
 * Whether `target` is an origin on the same site as a page on `pageHostname`: an https origin
 * under the same parent domain (`app.faral.io` and `login.faral.io` are both under
 * `faral.io`), or, in development, localhost from localhost. The login frame uses it for the
 * page that asks: the app and the admin portal. The server decides which of them may redeem
 * a ticket (`vaultPortalAllowed`).
 */
export function isHandoffOrigin(target: string, pageHostname: string): boolean {
	let url: URL;
	try {
		url = new URL(target);
	} catch {
		return false;
	}
	const local = (h: string) => h === 'localhost' || h === '127.0.0.1';
	const page = pageHostname.toLowerCase(),
		host = url.hostname.toLowerCase();
	if (local(page)) return (url.protocol === 'http:' || url.protocol === 'https:') && local(host);
	const siteOf = (h: string) => h.split('.').slice(1).join('.');
	const site = siteOf(page);
	return url.protocol === 'https:' && site.includes('.') && host !== page && siteOf(host) === site;
}

/**
 * Whether `target` is the login frame a page on `pageHostname` may hand a ticket to: the https
 * origin `login.<site>` of the page's own site (`login.faral.io` for `app.faral.io` and
 * `admin.faral.io`), or, in development, localhost from localhost. The server names the
 * frame's address, so the client checks it. The frame answers with the keys the ticket
 * unlocks, so no other host is accepted, not even another host of the same site.
 */
export function isLoginOrigin(target: string, pageHostname: string): boolean {
	if (!isHandoffOrigin(target, pageHostname)) return false;
	const url = new URL(target),
		page = pageHostname.toLowerCase();
	if (page === 'localhost' || page === '127.0.0.1') return true;
	return (
		url.port === '' && url.hostname.toLowerCase() === `login.${page.split('.').slice(1).join('.')}`
	);
}

/** Origin-bound browser handoff. Tickets are sent only to the login frame of this page's own
 * site (isLoginOrigin); replies must match its window, exact origin and this request's nonce. */
export async function requestVaultHandoff(sessionToken: string): Promise<string | null> {
	if (!sessionToken || typeof window === 'undefined') return null;
	try {
		const response = await fetch('/api/vault/handoff', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessionToken}` },
			body: JSON.stringify({ origin: window.location.origin }),
			cache: 'no-store'
		});
		if (!response.ok) return null;
		const { ticket, broker_url } = await response.json();
		const url = new URL(broker_url);
		if (!ticket || !isLoginOrigin(url.href, window.location.hostname)) return null;
		return await new Promise<string | null>((resolve) => {
			const frame = document.createElement('iframe');
			frame.hidden = true;
			frame.title = 'Unlock personal vault';
			frame.referrerPolicy = 'no-referrer';
			const nonce = crypto.randomUUID();
			// finish() runs only after the timer below is set, so it can name it.
			const finish = (armor: string | null) => {
				clearTimeout(timer);
				window.removeEventListener('message', receive);
				frame.remove();
				resolve(armor);
			};
			const receive = (event: MessageEvent) => {
				if (event.origin !== url.origin || event.source !== frame.contentWindow) return;
				if (event.data?.type === 'faral-vault-ready') {
					frame.contentWindow?.postMessage(
						{ type: 'faral-vault-request', ticket, nonce },
						url.origin
					);
					return;
				}
				if (event.data?.type !== 'faral-vault-result' || event.data?.nonce !== nonce) return;
				finish(typeof event.data.armor === 'string' ? event.data.armor : null);
			};
			window.addEventListener('message', receive);
			frame.onerror = () => finish(null);
			const timer = setTimeout(() => finish(null), 8000);
			frame.src = url.href;
			document.body.append(frame);
		});
	} catch {
		return null;
	}
}

// Only the login origin uses this store. No raw key is placed in a cookie or
// localStorage. IndexedDB structured-clones a non-extractable AES CryptoKey.
const DB = 'faral-login-vault';
/** How long the login origin keeps the key at most: the server's limit (loginKeyLifetime). */
export const LOGIN_KEY_LIFETIME_MS = 24 * 60 * 60 * 1000;
type CachedKey = { email: string; key: CryptoKey; expiresAt: number };
async function database(): Promise<IDBDatabase> {
	return new Promise((resolve, reject) => {
		const req = indexedDB.open(DB, 1);
		req.onupgradeneeded = () => req.result.createObjectStore('keys', { keyPath: 'email' });
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}
export async function cacheLoginKey(
	email: string,
	key: CryptoKey,
	expiresAt: number
): Promise<void> {
	if (key.extractable || key.algorithm.name !== 'AES-GCM' || !key.usages.includes('decrypt'))
		throw new Error('Invalid vault wrapping key');
	const db = await database();
	try {
		await new Promise<void>((resolve, reject) => {
			const tx = db.transaction('keys', 'readwrite');
			// A new sign-in replaces the browser's previous unlocked identity.
			tx.objectStore('keys').clear();
			tx.objectStore('keys').put({
				email,
				key,
				expiresAt: Math.min(expiresAt, Date.now() + LOGIN_KEY_LIFETIME_MS)
			});
			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error);
			tx.onabort = () => reject(tx.error);
		});
	} finally {
		db.close();
	}
}
async function loadLoginKey(email: string): Promise<CryptoKey | null> {
	const db = await database();
	try {
		return await new Promise((resolve, reject) => {
			const tx = db.transaction('keys', 'readwrite');
			const store = tx.objectStore('keys');
			const req = store.get(email);
			let key: CryptoKey | null = null;
			req.onsuccess = () => {
				const entry = req.result as CachedKey | undefined;
				if (entry && entry.expiresAt > Date.now()) key = entry.key;
				else store.delete(email);
			};
			tx.oncomplete = () => resolve(key);
			tx.onerror = () => reject(tx.error);
			tx.onabort = () => reject(tx.error);
		});
	} finally {
		db.close();
	}
}
function decode(value: string): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}

/** Server revalidates the ticket's live session and recipient permissions. The
 * cached key alone is insufficient: logout/deletion removes server ciphertext. */
export async function redeemVaultHandoff(ticket: string, origin: string): Promise<string | null> {
	try {
		const response = await fetch('/api/auth/vault-handoff/redeem', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify({ ticket, origin }),
			cache: 'no-store'
		});
		if (!response.ok) return null;
		const blob = await response.json();
		const key = await loadLoginKey(blob.email);
		if (!key) return null;
		const plain = await crypto.subtle.decrypt(
			{ name: 'AES-GCM', iv: decode(blob.iv) },
			key,
			decode(blob.wrapped_key)
		);
		return new TextDecoder().decode(plain);
	} catch {
		return null;
	}
}

export function serveVaultHandoff(): () => void {
	let used = false;
	const receive = async (event: MessageEvent) => {
		// Only a page on this site may ask: the app and the admin portal. The frame-ancestors
		// header says the same; this holds when the header is missing.
		if (
			window.parent === window ||
			event.source !== window.parent ||
			event.origin === 'null' ||
			!isHandoffOrigin(event.origin, window.location.hostname) ||
			used ||
			event.data?.type !== 'faral-vault-request' ||
			typeof event.data.ticket !== 'string' ||
			typeof event.data.nonce !== 'string'
		)
			return;
		used = true;
		const nonce = event.data.nonce;
		const armor = await redeemVaultHandoff(event.data.ticket, event.origin);
		window.parent.postMessage({ type: 'faral-vault-result', nonce, armor }, event.origin);
	};
	window.addEventListener('message', receive);
	// Readiness carries no secret. The request/reply subsequently use exact origins.
	if (window.parent !== window) window.parent.postMessage({ type: 'faral-vault-ready' }, '*');
	return () => window.removeEventListener('message', receive);
}

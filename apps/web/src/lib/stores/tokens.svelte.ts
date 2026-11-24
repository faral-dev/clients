/**
 * Token store — manages session and KMS tokens.
 *
 * Storage strategy:
 * - Tauri (desktop): macOS Keychain via Rust IPC — shared with Faral Drive File Provider
 * - Browser: sessionStorage — tokens cleared on tab close (web security best practice)
 */

const SESSION_KEY = 'session-token';
const KMS_ACCESS_KEY = 'kms-access-token';
const KMS_REFRESH_KEY = 'kms-refresh-token';

const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

// Web fallback storage
const webStorage: Storage | null = typeof window !== 'undefined' ? sessionStorage : null;

// Lazy-loaded Tauri invoke
let invoke: ((cmd: string, args?: Record<string, unknown>) => Promise<unknown>) | null = null;

async function ensureInvoke() {
	if (invoke) return;
	if (!isTauri) return;
	try {
		const mod = await import('@tauri-apps/api/core');
		invoke = mod.invoke;
	} catch {
		/* not in Tauri */
	}
}

async function keychainGet(key: string): Promise<string | null> {
	await ensureInvoke();
	if (!invoke) return null;
	try {
		return (await invoke('keychain_get', { key })) as string | null;
	} catch {
		return null;
	}
}

async function keychainSet(key: string, value: string): Promise<void> {
	await ensureInvoke();
	if (!invoke) return;
	try {
		await invoke('keychain_set', { key, value });
	} catch (e) {
		console.error('[keychain] set failed:', e);
	}
}

async function keychainDelete(key: string): Promise<void> {
	await ensureInvoke();
	if (!invoke) return;
	try {
		await invoke('keychain_delete', { key });
	} catch {
		/* best effort */
	}
}

let sessionToken = $state<string | null>(null);
let kmsAccessToken = $state<string | null>(null);
let kmsRefreshToken = $state<string | null>(null);
let initialized = $state(false);

// Restore tokens on module load
if (isTauri) {
	// Keychain restore is async — load from localStorage as interim fallback,
	// then overwrite with Keychain values once available
	const ls = typeof window !== 'undefined' ? localStorage : null;
	sessionToken = ls?.getItem('faral:session_token') ?? null;
	kmsAccessToken = ls?.getItem('faral:kms_access_token') ?? null;
	kmsRefreshToken = ls?.getItem('faral:kms_refresh_token') ?? null;

	// Async Keychain restore
	(async () => {
		const [s, ka, kr] = await Promise.all([
			keychainGet(SESSION_KEY),
			keychainGet(KMS_ACCESS_KEY),
			keychainGet(KMS_REFRESH_KEY)
		]);
		if (s) sessionToken = s;
		if (ka) kmsAccessToken = ka;
		if (kr) kmsRefreshToken = kr;
		initialized = true;

		// Migrate: clear old localStorage tokens now that we use Keychain
		ls?.removeItem('faral:session_token');
		ls?.removeItem('faral:kms_access_token');
		ls?.removeItem('faral:kms_refresh_token');
	})();
} else if (webStorage) {
	sessionToken = webStorage.getItem(SESSION_KEY);
	kmsAccessToken = webStorage.getItem(KMS_ACCESS_KEY);
	kmsRefreshToken = webStorage.getItem(KMS_REFRESH_KEY);
	initialized = true;

	// A child window opened with window.open() gets a copy of this tab's sessionStorage, so it
	// starts with the same tokens. Tokens are never taken from the URL: a link that carried them
	// would sign a fresh tab into whoever made the link (session fixation).
}

function persistWeb() {
	if (!webStorage) return;
	if (sessionToken) webStorage.setItem(SESSION_KEY, sessionToken);
	else webStorage.removeItem(SESSION_KEY);
	if (kmsAccessToken) webStorage.setItem(KMS_ACCESS_KEY, kmsAccessToken);
	else webStorage.removeItem(KMS_ACCESS_KEY);
	if (kmsRefreshToken) webStorage.setItem(KMS_REFRESH_KEY, kmsRefreshToken);
	else webStorage.removeItem(KMS_REFRESH_KEY);
}

function persist() {
	if (isTauri) {
		// Fire-and-forget async Keychain writes
		if (sessionToken) keychainSet(SESSION_KEY, sessionToken);
		else keychainDelete(SESSION_KEY);
		if (kmsAccessToken) keychainSet(KMS_ACCESS_KEY, kmsAccessToken);
		else keychainDelete(KMS_ACCESS_KEY);
		if (kmsRefreshToken) keychainSet(KMS_REFRESH_KEY, kmsRefreshToken);
		else keychainDelete(KMS_REFRESH_KEY);
	} else {
		persistWeb();
	}
}

export const tokens = {
	get sessionToken() {
		return sessionToken;
	},
	get kmsAccessToken() {
		return kmsAccessToken;
	},
	get kmsRefreshToken() {
		return kmsRefreshToken;
	},
	get initialized() {
		return initialized;
	},

	setSession(token: string) {
		sessionToken = token;
		persist();
	},

	setKMS(accessToken: string, refreshToken: string) {
		kmsAccessToken = accessToken;
		kmsRefreshToken = refreshToken;
		persist();
	},

	updateKMSAccess(accessToken: string) {
		kmsAccessToken = accessToken;
		persist();
	},

	clear() {
		sessionToken = null;
		kmsAccessToken = null;
		kmsRefreshToken = null;
		persist();
		if (isTauri) {
			ensureInvoke().then(() => invoke?.('keychain_clear_all', {}));
		}
	}
};

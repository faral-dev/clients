import * as authApi from '$lib/api/auth.js';
import type { User } from '$lib/api/types.js';
import { tokens } from './tokens.svelte.js';

let user = $state<User | null>(null);
let loading = $state(true);
let error = $state<string | null>(null);
let vaultReady = $state(false);

// Listen for auth-code events from Tauri deep-link handler
if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
	import('@tauri-apps/api/event')
		.then(({ listen }) => {
			listen<string>('auth-code', async (event) => {
				try {
					const result = await authApi.exchangeAuthCode(event.payload);
					tokens.setSession(result.session_token);
					window.location.href = '/';
				} catch {
					// Code expired or invalid
				}
			});
		})
		.catch(() => {});
}

/** Where the browser goes to sign in; the server sends it on to the sign-in page and back here. */
export const SIGN_IN_URL = '/api/auth/oidc/login';

export const auth = {
	get user() {
		return user;
	},
	get loading() {
		return loading;
	},
	get error() {
		return error;
	},
	get isAuthenticated() {
		return user !== null;
	},
	get isOrganization() {
		return user?.tenantType === 'organization';
	},
	get vaultReady() {
		return vaultReady;
	},

	async checkSession() {
		loading = true;
		error = null;

		// Wait for Keychain initialization in Tauri before checking tokens
		if (!tokens.initialized && typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
			await new Promise<void>((resolve) => {
				const check = () => {
					if (tokens.initialized) resolve();
					else setTimeout(check, 50);
				};
				check();
			});
		}

		// If no session token, check for auth_code in URL (OIDC callback)
		if (!tokens.sessionToken && typeof window !== 'undefined') {
			const params = new URLSearchParams(window.location.search);
			const authCode = params.get('auth_code');
			if (authCode) {
				try {
					const result = await authApi.exchangeAuthCode(authCode);
					tokens.setSession(result.session_token);
					const url = new URL(window.location.href);
					url.searchParams.delete('auth_code');
					window.history.replaceState({}, '', url.pathname);
				} catch {
					// Code expired or invalid — fall through to login
				}
			}
		}

		if (!tokens.sessionToken) {
			user = null;
			loading = false;
			return;
		}

		try {
			user = await authApi.getSession();

			// If authenticated but vault is locked, try the origin-bound login handoff
			if (user) {
				const { vault } = await import('$lib/vault/vault.svelte.js');
				const ready = await vault.ensureReady();
				if (!ready) {
					await vault.unlockFromLogin();
				}
				vaultReady = true;
			}
		} catch {
			user = null;
			tokens.clear();
		} finally {
			loading = false;
		}
	},

	async logout() {
		try {
			// Clear session vault blob on server
			const headers: Record<string, string> = {};
			if (tokens.sessionToken) headers['Authorization'] = `Bearer ${tokens.sessionToken}`;
			await fetch('/api/vault/session-blob', {
				method: 'DELETE',
				headers,
				credentials: 'include'
			}).catch(() => {});
			await authApi.logout();
		} finally {
			user = null;
			tokens.clear();
			// Clear session key cookie
			document.cookie = 'faral_sk=; domain=.faral.io; path=/; max-age=0; secure; samesite=strict';
			document.cookie = 'faral_sk=; path=/; max-age=0; samesite=strict'; // localhost
		}
	},

	/**
	 * Sign out and go to the sign-in page, which comes back to this app.
	 *
	 * Never throws, and always leaves the page: a sign-out the server could not be told
	 * about (a session it had ended already, no network) used to clear this tab and leave it
	 * where it was, signed out and unusable. The server ends the account's other browser
	 * sessions too (the admin portal), so those go to the sign-in page at their next request.
	 */
	async signOut() {
		try {
			const { vault } = await import('$lib/vault/vault.svelte.js');
			await vault.lock();
		} catch {
			// The keys of this tab go with the page.
		}
		try {
			// The assistant's conversations, cached in this browser (encrypted). The account's copy
			// on the server stays.
			const { agentStore } = await import('$lib/stores/agent.svelte.js');
			await agentStore.wipeLocal();
		} catch {
			// Nothing cached, or storage blocked.
		}
		try {
			// Contact photos that were decrypted for display.
			(await import('$lib/stores/contact-photos.svelte.js')).clearContactPhotos();
		} catch {
			// Nothing was shown.
		}
		try {
			await this.logout();
		} catch {
			// The local session is gone either way (logout clears it in `finally`).
		}
		if (typeof window !== 'undefined') window.location.href = SIGN_IN_URL;
	}
};

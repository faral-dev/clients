import { API_URL } from '$lib/config.js';
import { tokens } from '$lib/stores/tokens.svelte.js';

const BASE = API_URL ? `${API_URL}/api` : '/api';

// Use Tauri HTTP plugin when running in Tauri (bypasses CORS entirely)
const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
let tauriFetch: typeof fetch | null = null;

if (isTauri) {
	try {
		import('@tauri-apps/plugin-http')
			.then((mod: any) => {
				tauriFetch = mod.fetch;
			})
			.catch(() => {});
	} catch {
		// Not in Tauri environment
	}
}

function doFetch(url: string | URL, options?: RequestInit): Promise<Response> {
	if (tauriFetch) return tauriFetch(url, options);
	return fetch(url, options);
}

export class APIError extends Error {
	constructor(
		public status: number,
		message: string
	) {
		super(message);
		this.name = 'APIError';
	}
}

export async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
	const headers: Record<string, string> = {
		'Content-Type': 'application/json',
		...(options.headers as Record<string, string>)
	};

	// Inject session token
	if (tokens.sessionToken && !headers['Authorization']) {
		headers['Authorization'] = `Bearer ${tokens.sessionToken}`;
	}

	const res = await doFetch(`${BASE}${path}`, {
		...options,
		headers
	});

	// Session expired — clear tokens and redirect to OIDC login
	if (res.status === 401 && tokens.sessionToken && !path.startsWith('/auth/')) {
		tokens.clear();
		if (typeof window !== 'undefined') {
			window.location.href = '/api/auth/oidc/login';
		}
	}

	if (!res.ok) {
		let message = res.statusText;
		try {
			const body = await res.json();
			message = body.error || message;
		} catch {
			// ignore parse error
		}
		throw new APIError(res.status, message);
	}

	// "Done, nothing to say" (204) has no body. Parsing it threw, so a write that the server
	// had carried out was reported as failed.
	if (res.status === 204) return undefined as T;
	return res.json();
}

/** Authenticated fetch — injects Bearer token. Use for raw fetch calls (blob downloads, file uploads). */
export function authFetch(url: string, options: RequestInit = {}): Promise<Response> {
	const headers: Record<string, string> = {
		...(options.headers as Record<string, string>)
	};
	if (tokens.sessionToken && !headers['Authorization']) {
		headers['Authorization'] = `Bearer ${tokens.sessionToken}`;
	}
	return doFetch(url, { ...options, headers });
}

export const api = {
	get: <T>(path: string) => request<T>(path),
	post: <T>(path: string, body?: unknown) =>
		request<T>(path, {
			method: 'POST',
			body: body ? JSON.stringify(body) : undefined
		}),
	put: <T>(path: string, body?: unknown) =>
		request<T>(path, {
			method: 'PUT',
			body: body ? JSON.stringify(body) : undefined
		}),
	patch: <T>(path: string, body?: unknown) =>
		request<T>(path, {
			method: 'PATCH',
			body: body ? JSON.stringify(body) : undefined
		}),
	delete: <T>(path: string) => request<T>(path, { method: 'DELETE' })
};

const BASE = '/api';

export async function request<T>(path: string, opts?: RequestInit): Promise<T> {
	const res = await fetch(`${BASE}${path}`, {
		...opts,
		headers: { 'Content-Type': 'application/json', ...opts?.headers },
		credentials: 'include'
	});
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		const err = new Error(body.error || res.statusText);
		(err as any).status = res.status;
		throw err;
	}
	// "Done, nothing to say" (204) has no body; parsing it would report a success as a failure.
	if (res.status === 204) return undefined as T;
	return res.json();
}

export const api = {
	get: <T>(path: string) => request<T>(path),
	post: <T>(path: string, body?: unknown) =>
		request<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined })
};

/** Make an authenticated POST request with a Bearer token. */
export async function authPost<T>(path: string, token: string, body?: unknown): Promise<T> {
	return request<T>(path, {
		method: 'POST',
		headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
		body: body ? JSON.stringify(body) : undefined
	});
}

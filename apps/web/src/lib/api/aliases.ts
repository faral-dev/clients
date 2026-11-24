import { translate as faralTranslate } from '@faral/i18n';
import { authFetch } from '$lib/api/client.js';

export interface Alias {
	id: string;
	alias: string;
	displayName: string;
	createdAt: string;
}

export async function listAliases(): Promise<Alias[]> {
	const resp = await authFetch('/api/aliases');
	if (!resp.ok) throw new Error('Failed to list aliases');
	return resp.json();
}

export async function createAlias(alias: string, displayName: string): Promise<Alias> {
	const resp = await authFetch('/api/aliases', {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ alias, displayName })
	});
	if (!resp.ok) {
		const data = await resp
			.json()
			.catch(() => ({ error: faralTranslate('helper.143b82162fbedc8d') }));
		throw new Error(data.error || 'Failed to create alias');
	}
	return resp.json();
}

export async function deleteAlias(id: string): Promise<void> {
	const resp = await authFetch(`/api/aliases/${encodeURIComponent(id)}`, { method: 'DELETE' });
	if (!resp.ok) throw new Error('Failed to delete alias');
}

/**
 * Domains the current tenant may take addresses on — the platform domain plus every verified
 * custom domain. The UI cannot infer this from the user's own address: a member still on
 * @faralmail.com may perfectly well take an alias on the tenant's custom domain.
 */
export async function listMailDomains(): Promise<string[]> {
	const resp = await authFetch('/api/mail-domains');
	if (!resp.ok) throw new Error('Failed to list mail domains');
	const data = await resp.json();
	return data.domains ?? [];
}

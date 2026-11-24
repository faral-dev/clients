/**
 * The domains this tenant may take an address on.
 *
 * The platform domain plus every custom domain the tenant has verified and had pushed to the
 * mail server. Any form that asks for an address offers this rather than free text: the
 * server refuses an address on a domain the tenant does not own, and a dropdown cannot
 * produce one.
 */

import { api } from '$lib/api.js';

export async function listMailDomains(): Promise<string[]> {
	const { domains } = await api.get<{ domains: string[] }>('/mail-domains');
	return domains ?? [];
}

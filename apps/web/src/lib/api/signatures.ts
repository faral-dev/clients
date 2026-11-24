import { authFetch } from '$lib/api/client.js';

export interface Signature {
	id: string;
	aliasId: string | null;
	encryptedData: string;
	createdAt: string;
	updatedAt: string;
}

export interface SignatureContent {
	html: string;
	text: string;
}

export async function listSignatures(): Promise<Signature[]> {
	const resp = await authFetch('/api/signatures');
	if (!resp.ok) throw new Error('Failed to list signatures');
	return resp.json();
}

export async function upsertSignature(
	aliasId: string | null,
	encryptedData: string
): Promise<Signature> {
	const resp = await authFetch('/api/signatures', {
		method: 'PUT',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ aliasId, encryptedData })
	});
	if (!resp.ok) throw new Error('Failed to save signature');
	return resp.json();
}

export async function deleteSignature(id: string): Promise<void> {
	const resp = await authFetch(`/api/signatures/${encodeURIComponent(id)}`, { method: 'DELETE' });
	if (!resp.ok) throw new Error('Failed to delete signature');
}

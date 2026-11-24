import { api } from './client.js';
import { API_URL } from '$lib/config.js';
import type {
	AddressBook,
	Contact,
	DirectoryEntry,
	ContactListResponse,
	CreateContactRequest,
	UpdateContactRequest,
	ContactChangesResponse
} from './types.js';

const BASE = API_URL ? `${API_URL}/api` : '/api';

export function getAddressBooks(): Promise<AddressBook[]> {
	return api.get<AddressBook[]>('/addressbooks');
}

/**
 * The other people in the user's organization or family.
 *
 * Served live rather than copied into the address book, so it is always current and nothing
 * has to be cleaned up when someone leaves. Empty for a personal tenant.
 */
export function getDirectory(): Promise<DirectoryEntry[]> {
	return api.get<DirectoryEntry[]>('/directory');
}

export function queryContacts(
	addressBookId?: string,
	search?: string,
	position = 0,
	limit = 500
): Promise<ContactListResponse> {
	const params = new URLSearchParams();
	if (addressBookId) params.set('addressBookId', addressBookId);
	if (search) params.set('search', search);
	params.set('position', String(position));
	params.set('limit', String(limit));
	return api.get<ContactListResponse>(`/contacts?${params}`);
}

export function getContact(id: string): Promise<Contact> {
	return api.get<Contact>(`/contacts/${encodeURIComponent(id)}`);
}

export function createContact(req: CreateContactRequest): Promise<{ id: string }> {
	return api.post<{ id: string }>('/contacts', req);
}

export function updateContact(id: string, req: UpdateContactRequest): Promise<{ status: string }> {
	return api.patch<{ status: string }>(`/contacts/${encodeURIComponent(id)}`, req);
}

export function deleteContact(id: string): Promise<{ status: string }> {
	return api.delete<{ status: string }>(`/contacts/${encodeURIComponent(id)}`);
}

export function batchDeleteContacts(
	ids: string[]
): Promise<{ destroyed: string[]; failed?: Record<string, string> }> {
	return api.post<{ destroyed: string[]; failed?: Record<string, string> }>(
		'/contacts/batch/delete',
		{ ids }
	);
}

export function getContactChanges(sinceState: string): Promise<ContactChangesResponse> {
	return api.get<ContactChangesResponse>(
		`/contacts/changes?sinceState=${encodeURIComponent(sinceState)}`
	);
}

export async function uploadContactPhoto(file: File): Promise<{ blobId: string }> {
	const formData = new FormData();
	formData.append('file', file, file.name);
	const { authFetch } = await import('./client.js');
	const res = await authFetch(`${BASE}/blobs/upload`, {
		method: 'POST',
		body: formData
	});
	if (!res.ok) throw new Error('Upload failed');
	return res.json();
}

export function contactPhotoUrl(blobId: string): string {
	return `${BASE}/blobs/${encodeURIComponent(blobId)}/photo`;
}

// Contact search for autocomplete
export interface ContactSearchResult {
	email: string;
	name: string;
	source: 'member' | 'contact';
}

export function searchContacts(q: string, limit = 5): Promise<ContactSearchResult[]> {
	return api.get<ContactSearchResult[]>(
		`/contacts/search?${new URLSearchParams({ q, limit: String(limit) })}`
	);
}

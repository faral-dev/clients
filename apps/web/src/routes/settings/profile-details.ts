import { authFetch } from '$lib/api/client.js';

export interface ProfileDetails {
	title: string;
	company: string;
	phone: string;
	website: string;
}

export function profileKeyRef(email: string | null | undefined): string | null {
	return email ? `profile:${email}` : null;
}

/** Read the profile first: a new account has no ciphertext and needs no KMS lookup. */
export async function loadProfileDetails(
	email: string | null | undefined
): Promise<ProfileDetails | null> {
	const ref = profileKeyRef(email);
	if (!ref) return null;
	const response = await authFetch('/api/profile/details');
	if (!response.ok) throw new Error('Could not load profile details');
	const data = await response.json();
	if (!data.encryptedData) return null;
	const { decryptContent } = await import('$lib/kms/content-crypto.js');
	return JSON.parse(await decryptContent(ref, data.encryptedData));
}

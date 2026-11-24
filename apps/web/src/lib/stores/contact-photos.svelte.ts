/**
 * Contact photos, decrypted for display.
 *
 * A photo is stored encrypted, so it cannot be shown by its address: it is fetched, decrypted
 * with the contacts key and shown as an object URL. `contactPhotoSrc` is read from a
 * template; it answers '' until the photo is ready and the template then renders again.
 */
import type { Contact } from '$lib/api/types.js';

let urls = $state<Record<string, string>>({});
// Not reactive on purpose: it is written while a template is being rendered.
const requested = new Set<string>();

/** The id of the stored photo of a contact, or null. The card names it as `blob:<id>`. */
export function contactPhotoBlobId(
	contact: Pick<Contact, 'media'> | null | undefined
): string | null {
	for (const m of Object.values(contact?.media ?? {})) {
		if (m.kind !== 'photo' || !m.uri) continue;
		const match = m.uri.match(/^blob:(.+)$/);
		if (match) return match[1];
	}
	return null;
}

async function load(blobId: string): Promise<void> {
	try {
		const [{ authFetch }, { contactPhotoUrl }, { decryptContactPhoto }] = await Promise.all([
			import('$lib/api/client.js'),
			import('$lib/api/contacts.js'),
			import('$lib/vault/contact-crypto.js')
		]);
		const res = await authFetch(contactPhotoUrl(blobId));
		if (!res.ok) throw new Error(`Photo request failed: ${res.status}`);
		const image = await decryptContactPhoto(await res.arrayBuffer());
		urls[blobId] = URL.createObjectURL(image);
	} catch (err) {
		// The contact shows its initials. Another try needs a reload.
		console.warn(
			'[contacts] A photo could not be shown:',
			err instanceof Error ? err.message : err
		);
	}
}

/** What to put in `src` for a contact's photo: an object URL once it is decrypted, '' before. */
export function contactPhotoSrc(contact: Pick<Contact, 'media'> | null | undefined): string {
	const blobId = contactPhotoBlobId(contact);
	if (!blobId) return '';
	if (!requested.has(blobId)) {
		requested.add(blobId);
		void load(blobId);
	}
	return urls[blobId] ?? '';
}

/** Forget every decrypted photo. Called on sign-out. */
export function clearContactPhotos(): void {
	for (const url of Object.values(urls)) URL.revokeObjectURL(url);
	urls = {};
	requested.clear();
}

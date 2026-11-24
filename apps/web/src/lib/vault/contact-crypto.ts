import { translate as faralTranslate } from '@faral/i18n';
/**
 * Contact E2EE: encrypt sensitive contact fields before storage.
 *
 * Uses AES-256-GCM content key per contact, wrapped with the Content Key
 * and stored in KMS. Falls back to direct PGP if Content Key is not available.
 *
 * Encrypted fields: phones, addresses, notes, anniversaries, links,
 * onlineServices, relatedTo, company, jobTitle, phone, media, organizations, titles
 *
 * Plaintext fields: firstName, lastName, displayName, email, emails,
 * categories, isFavorite, cryptoKeys
 */

import type { Contact, CreateContactRequest, UpdateContactRequest } from '$lib/api/types.js';
import { vault } from '$lib/vault/vault.svelte.js';
import { encryptContent, decryptContent } from '$lib/kms/content-crypto.js';
import { auth } from '$lib/stores/auth.svelte.js';

// Fields that are encrypted (everything sensitive).
// Includes both flat fields (company, jobTitle, phone) and their raw map
// equivalents (organizations, titles, phones) since the form may send either.
const ENCRYPTED_FIELDS = [
	'phones',
	'addresses',
	'notes',
	'anniversaries',
	'links',
	'onlineServices',
	'relatedTo',
	'company',
	'jobTitle',
	'phone',
	'media',
	'organizations',
	'titles'
] as const;

const MARKER_AES = '[FARAL_CONTACT_AES]';

/** Single AES content key ref for all contacts belonging to the current user. */
function contactsKeyRef(): string {
	return `contacts:${auth.user?.email}`;
}

interface EncryptedContactData {
	[key: string]: any;
}

/**
 * Encrypt sensitive contact fields before sending to API.
 * Uses a single AES-256-GCM content key for all contacts per user.
 */
export async function encryptContactFields(
	req: CreateContactRequest | UpdateContactRequest
): Promise<{ cleaned: typeof req; encryptedDetails?: string }> {
	await vault.ensureContentKey();
	if (!vault.contentPublicKey) {
		throw new Error('Encryption key not available. Please log out and log back in.');
	}

	const sensitive: EncryptedContactData = {};
	const cleaned = { ...req };

	for (const field of ENCRYPTED_FIELDS) {
		if (field in cleaned && (cleaned as any)[field]) {
			sensitive[field] = (cleaned as any)[field];
			(cleaned as any)[field] = null;
		}
	}

	if (Object.keys(sensitive).length === 0) return { cleaned };

	const plaintext = JSON.stringify(sensitive);
	const encrypted = await encryptContent(contactsKeyRef(), 'contact', plaintext);
	cleaned.notes = MARKER_AES + encrypted;
	return { cleaned, encryptedDetails: encrypted };
}

/**
 * Decrypt sensitive fields from a contact.
 */
export async function decryptContactFields(contact: Contact): Promise<Contact> {
	await vault.ensureContentKey();
	if (!vault.contentPrivateKey) {
		// Can't decrypt — return as-is with marker intact so UI shows it's encrypted
		return contact;
	}
	if (!contact.notes) return contact;

	if (contact.notes.startsWith(MARKER_AES)) {
		try {
			const data = contact.notes.slice(MARKER_AES.length);
			const plaintext = await decryptContent(contactsKeyRef(), data);
			const sensitive = JSON.parse(plaintext);
			return { ...contact, notes: '', ...sensitive };
		} catch (err) {
			console.error('Failed to decrypt contact:', err);
			return { ...contact, notes: faralTranslate('helper.9538f749358a3bab') };
		}
	}

	return contact;
}

/**
 * Decrypt a list of contacts.
 */
export async function decryptContactList(contacts: Contact[]): Promise<Contact[]> {
	await vault.ensureReady();
	if (!vault.privateKey) return contacts;
	return Promise.all(contacts.map(decryptContactFields));
}

// --- Contact photos ---

/** Marks a stored photo as encrypted. A photo from before 2026-11-20 is a plain image file. */
const PHOTO_MAGIC = 'FCP1:';

function toBase64(bytes: Uint8Array): string {
	let binary = '';
	for (let i = 0; i < bytes.length; i += 0x8000)
		binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

/** JPEG, PNG, GIF or WebP, by the first bytes of the file. */
function isRasterImage(bytes: Uint8Array): boolean {
	const starts = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
	return (
		starts(0xff, 0xd8, 0xff) ||
		starts(0x89, 0x50, 0x4e, 0x47) ||
		starts(0x47, 0x49, 0x46, 0x38) ||
		(starts(0x52, 0x49, 0x46, 0x46) &&
			bytes[8] === 0x57 &&
			bytes[9] === 0x45 &&
			bytes[10] === 0x42 &&
			bytes[11] === 0x50)
	);
}

/**
 * Encrypt a contact photo for upload, with the key that encrypts the contact's other details.
 * Throws when the key is not available: a photo is never uploaded as it is.
 */
export async function encryptContactPhoto(image: Uint8Array): Promise<Blob> {
	const encrypted = await encryptContent(contactsKeyRef(), 'contact', toBase64(image));
	return new Blob([PHOTO_MAGIC + encrypted], { type: 'application/octet-stream' });
}

/**
 * Open a stored contact photo. A photo stored before photos were encrypted is a plain image
 * and is returned as it is; anything else that does not decrypt is refused.
 */
export async function decryptContactPhoto(stored: ArrayBuffer): Promise<Blob> {
	const bytes = new Uint8Array(stored);
	const head = new TextDecoder().decode(bytes.subarray(0, PHOTO_MAGIC.length));
	if (head !== PHOTO_MAGIC) {
		if (isRasterImage(bytes)) return new Blob([bytes]);
		throw new Error('This is not a contact photo');
	}
	const image = fromBase64(
		await decryptContent(
			contactsKeyRef(),
			new TextDecoder().decode(bytes.subarray(PHOTO_MAGIC.length))
		)
	);
	if (!isRasterImage(image)) throw new Error('This is not a contact photo');
	return new Blob([image]);
}

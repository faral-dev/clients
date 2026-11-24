import { describe, it, expect, vi, beforeEach } from 'vitest';

// Vault API: contact-crypto uses ensureContentKey()/contentPublicKey/contentPrivateKey
// for field encryption, and ensureReady()/privateKey for the list gate.
vi.mock('$lib/vault/vault.svelte.js', () => ({
	vault: {
		ensureContentKey: async () => true,
		ensureReady: async () => true,
		contentPublicKey: null,
		contentPrivateKey: null,
		privateKey: null
	}
}));

// Production encrypts via the AES content-key layer, not raw openpgp.
vi.mock('$lib/kms/content-crypto.js', () => ({
	encryptContent: async () => 'base64-aes-encrypted',
	decryptContent: async () => '{"phone":"0612345678","company":"Acme"}'
}));

vi.mock('$lib/stores/auth.svelte.js', () => ({
	auth: { user: { email: 'me@example.com' } }
}));

import { vault } from '$lib/vault/vault.svelte.js';
import {
	encryptContactFields,
	decryptContactFields,
	decryptContactList
} from './contact-crypto.js';
import type { Contact, CreateContactRequest } from '$lib/api/types.js';

// Production marker for AES-encrypted contact details.
const MARKER_AES = '[FARAL_CONTACT_AES]';

describe('encryptContactFields', () => {
	beforeEach(() => {
		(vault as any).contentPublicKey = null;
	});

	it('throws when no content key is available (vault locked)', async () => {
		const req: CreateContactRequest = { firstName: 'Alice', phone: '0612345678' };
		// Must refuse rather than emit sensitive fields as plaintext.
		await expect(encryptContactFields(req)).rejects.toThrow('Encryption key not available');
	});

	it('encrypts sensitive fields when vault is unlocked', async () => {
		(vault as any).contentPublicKey = {} as any;
		const req: CreateContactRequest = {
			firstName: 'Alice',
			email: 'alice@example.com',
			phone: '0612345678',
			company: 'Acme',
			notes: 'VIP client'
		};
		const { cleaned } = await encryptContactFields(req);

		// Sensitive fields stripped (set to null) from cleaned request
		expect(cleaned.phone).toBeNull();
		expect(cleaned.company).toBeNull();

		// Plaintext fields preserved
		expect(cleaned.firstName).toBe('Alice');
		expect(cleaned.email).toBe('alice@example.com');

		// Encrypted blob stored in notes under the AES marker
		expect(cleaned.notes).toContain(MARKER_AES);
	});

	it('does not encrypt when no sensitive fields present', async () => {
		(vault as any).contentPublicKey = {} as any;
		const req: CreateContactRequest = { firstName: 'Bob', email: 'bob@example.com' };
		const { cleaned, encryptedDetails } = await encryptContactFields(req);
		expect(cleaned.firstName).toBe('Bob');
		expect(cleaned.email).toBe('bob@example.com');
		expect(encryptedDetails).toBeUndefined();
	});
});

describe('decryptContactFields', () => {
	beforeEach(() => {
		(vault as any).contentPrivateKey = null;
	});

	it('returns unchanged contact when vault is locked', async () => {
		const contact = { id: '1', notes: `${MARKER_AES}data` } as Contact;
		const result = await decryptContactFields(contact);
		expect(result.notes).toBe(`${MARKER_AES}data`);
	});

	it('returns unchanged contact when notes is not encrypted', async () => {
		(vault as any).contentPrivateKey = {} as any;
		const contact = { id: '1', notes: 'Regular notes' } as Contact;
		const result = await decryptContactFields(contact);
		expect(result.notes).toBe('Regular notes');
	});

	it('decrypts and merges sensitive fields when vault is unlocked', async () => {
		(vault as any).contentPrivateKey = {} as any;
		const contact = { id: '1', firstName: 'Alice', notes: `${MARKER_AES}aes-data` } as Contact;
		const result = await decryptContactFields(contact);

		expect(result.firstName).toBe('Alice');
		expect(result.phone).toBe('0612345678');
		expect(result.company).toBe('Acme');
		expect(result.notes).toBe(''); // encrypted marker cleared
	});
});

describe('decryptContactList', () => {
	it('returns unchanged list when vault is locked', async () => {
		(vault as any).privateKey = null;
		const contacts = [{ id: '1', notes: `${MARKER_AES}data` } as Contact];
		const result = await decryptContactList(contacts);
		expect(result[0].notes).toBe(`${MARKER_AES}data`);
	});

	it('decrypts all contacts when vault is unlocked', async () => {
		(vault as any).privateKey = {} as any;
		(vault as any).contentPrivateKey = {} as any;
		const contacts = [
			{ id: '1', notes: `${MARKER_AES}data1` } as Contact,
			{ id: '2', notes: 'plain notes' } as Contact
		];
		const result = await decryptContactList(contacts);
		expect(result[0].phone).toBe('0612345678');
		expect(result[1].notes).toBe('plain notes');
	});
});

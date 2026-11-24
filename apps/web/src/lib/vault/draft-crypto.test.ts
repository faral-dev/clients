import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as pgp from 'openpgp';
const h = vi.hoisted(() => ({
	keys: [] as pgp.PrivateKey[],
	ensure: vi.fn(),
	publicKey: vi.fn(),
	versions: vi.fn(),
	driveEncrypt: vi.fn(),
	driveDecrypt: vi.fn()
}));
vi.mock('./vault.svelte.js', () => ({
	vault: {
		get mailPrivateKey() {
			return h.keys[0] ?? null;
		},
		get mailPrivateKeys() {
			return h.keys;
		},
		ensureMailKey: h.ensure
	}
}));
vi.mock('./drive-crypto.js', () => ({ encryptData: h.driveEncrypt, decryptData: h.driveDecrypt }));
vi.mock('$lib/api/vault.js', () => ({ getPublicKey: h.publicKey }));
vi.mock('$lib/kms/resource-crypto.js', () => ({
	fetchResourceKeys: h.versions,
	fetchCurrentResourceKey: async () => {
		const versions = await h.versions();
		return versions.length
			? versions.reduce((a: any, b: any) => (a.version > b.version ? a : b))
			: null;
	}
}));
import {
	encryptMailboxDraft,
	decryptMailboxDraft,
	encryptMailboxDraftAttachment,
	decryptMailboxDraftAttachment,
	mailboxCopyKeys,
	mailboxSigningKey,
	ownCopyKeys
} from './draft-crypto.js';
import { clearSharedMailboxKeys } from './shared-mailbox-crypto.js';
async function pair(email: string) {
	return pgp.generateKey({
		type: 'ecc',
		curve: 'curve25519Legacy',
		userIDs: [{ email }],
		format: 'object'
	});
}
async function open(ciphertext: string, key: pgp.PrivateKey) {
	return (
		await pgp.decrypt({
			message: await pgp.readMessage({ armoredMessage: ciphertext }),
			decryptionKeys: key
		})
	).data;
}
beforeEach(() => {
	vi.clearAllMocks();
	h.keys = [];
	h.ensure.mockResolvedValue(true);
	clearSharedMailboxKeys();
});
describe('mailbox draft encryption', () => {
	it('lets a second member open a shared draft with the mailbox key', async () => {
		const author = await pair('author@example.test');
		const member = await pair('member@example.test');
		const mailbox = await pair('shared@example.test');
		h.keys = [author.privateKey];
		h.publicKey.mockResolvedValue({ publicKeyArmor: author.publicKey.armor() });
		h.versions.mockResolvedValue([{ version: 2, privateKeyArmor: mailbox.privateKey.armor() }]);
		const ciphertext = await encryptMailboxDraft('<p>Team draft</p>', 'shared');
		expect(await open(ciphertext, mailbox.privateKey)).toBe('<p>Team draft</p>');
		await expect(open(ciphertext, author.privateKey)).rejects.toThrow();
		h.keys = [member.privateKey];
		expect(await decryptMailboxDraft(ciphertext, 'shared')).toBe('<p>Team draft</p>');
	});
});

it('keeps primary-inbox drafts personal and does not fetch resource keys', async () => {
	const personal = await pair('reader@example.test');
	h.keys = [personal.privateKey];
	const ciphertext = await encryptMailboxDraft('Personal draft', null);
	expect(await decryptMailboxDraft(ciphertext, null)).toBe('Personal draft');
	expect(h.versions).not.toHaveBeenCalled();
});
it('uses the newest mailbox version after rotation', async () => {
	const author = await pair('author@example.test');
	const old = await pair('old@example.test');
	const current = await pair('current@example.test');
	h.keys = [author.privateKey];
	h.versions.mockResolvedValue([{ version: 1, privateKeyArmor: old.privateKey.armor() }]);
	const first = await encryptMailboxDraft('Before rotation', 'shared');
	expect(await open(first, old.privateKey)).toBe('Before rotation');
	h.versions.mockResolvedValue([
		{ version: 1, privateKeyArmor: old.privateKey.armor() },
		{ version: 2, privateKeyArmor: current.privateKey.armor() }
	]);
	const second = await encryptMailboxDraft('After rotation', 'shared');
	expect(await open(second, current.privateKey)).toBe('After rotation');
	await expect(open(second, old.privateKey)).rejects.toThrow();
});
it('retains access to an author-only legacy draft without giving it to another member', async () => {
	const author = await pair('author@example.test');
	const other = await pair('other@example.test');
	const mailbox = await pair('shared@example.test');
	h.keys = [author.privateKey];
	const legacy = await encryptMailboxDraft('Legacy draft', null);
	h.versions.mockResolvedValue([{ version: 1, privateKeyArmor: mailbox.privateKey.armor() }]);
	expect(await decryptMailboxDraft(legacy, 'shared')).toBe('Legacy draft');
	h.keys = [other.privateKey];
	await expect(decryptMailboxDraft(legacy, 'shared')).rejects.toThrow(
		'No decryption key packets found'
	);
});
it('rejects a missing mailbox key rather than encrypting personally or returning plaintext', async () => {
	const author = await pair('author@example.test');
	h.keys = [author.privateKey];
	h.versions.mockResolvedValue([]);
	await expect(encryptMailboxDraft('Private text', 'shared')).rejects.toThrow('do not have a key');
	h.versions.mockRejectedValue(new Error('KMS unavailable'));
	await expect(encryptMailboxDraft('Private text', 'shared')).rejects.toThrow('KMS unavailable');
});
it('fails closed while the personal vault is locked', async () => {
	h.ensure.mockResolvedValue(false);
	await expect(encryptMailboxDraft('Private text', null)).rejects.toThrow('Unlock your vault');
	await expect(decryptMailboxDraft('ciphertext', 'shared')).rejects.toThrow('Unlock your vault');
});

it('lets another member decrypt a binary draft attachment using the resource key', async () => {
	const mailbox = await pair('shared@example.test');
	const other = await pair('other@example.test');
	h.versions.mockResolvedValue([{ version: 1, privateKeyArmor: mailbox.privateKey.armor() }]);
	const bytes = new Uint8Array([0, 255, 17, 0, 128]);
	const blob = await encryptMailboxDraftAttachment(bytes, 'shared');
	h.keys = [other.privateKey];
	expect(await decryptMailboxDraftAttachment(await blob.arrayBuffer(), 'shared')).toEqual(bytes);
	await expect(decryptMailboxDraftAttachment(await blob.arrayBuffer(), null)).rejects.toThrow(
		'Select the mailbox'
	);
	clearSharedMailboxKeys();
	h.versions.mockResolvedValue([{ version: 1, privateKeyArmor: other.privateKey.armor() }]);
	await expect(
		decryptMailboxDraftAttachment(await blob.arrayBuffer(), 'unrelated')
	).rejects.toThrow('No decryption key packets found');
});
it('does not emit a shared attachment when KMS cannot provide its key', async () => {
	h.versions.mockRejectedValue(new Error('KMS unavailable'));
	await expect(encryptMailboxDraftAttachment(new Uint8Array([1, 2]), 'shared')).rejects.toThrow(
		'KMS unavailable'
	);
});

it('preserves the personal attachment format and legacy author-only attachments', async () => {
	const data = new Uint8Array([4, 3, 2]);
	const encrypted = new Blob([new Uint8Array([9, 8, 7])]);
	h.driveEncrypt.mockResolvedValue(encrypted);
	h.driveDecrypt.mockResolvedValue(data);
	expect(await encryptMailboxDraftAttachment(data, null)).toBe(encrypted);
	expect(h.driveEncrypt).toHaveBeenCalledWith(data);
	expect(await decryptMailboxDraftAttachment(await encrypted.arrayBuffer(), null)).toEqual(data);
	expect(await decryptMailboxDraftAttachment(await encrypted.arrayBuffer(), 'shared')).toEqual(
		data
	);
	expect(h.versions).not.toHaveBeenCalled();
});
it('does not try personal AES decryption when a shared PGP attachment is malformed', async () => {
	const mailbox = await pair('shared@example.test');
	h.versions.mockResolvedValue([{ version: 1, privateKeyArmor: mailbox.privateKey.armor() }]);
	const data = await new Blob(['-----BEGIN PGP MESSAGE-----\ninvalid']).arrayBuffer();
	await expect(decryptMailboxDraftAttachment(data, 'shared')).rejects.toThrow();
	expect(h.driveDecrypt).not.toHaveBeenCalled();
});

describe('sender copy keys', () => {
	async function sealTo(keys: pgp.PublicKey[]) {
		return (await pgp.encrypt({
			message: await pgp.createMessage({ text: 'Sent reply' }),
			encryptionKeys: keys,
			format: 'armored'
		})) as string;
	}

	it('lets every member of a shared mailbox read the sent copy, and keeps the author able to read it', async () => {
		const author = await pair('author@example.test');
		const member = await pair('member@example.test');
		const mailbox = await pair('hello@example.test');
		h.versions.mockResolvedValue([{ version: 1, privateKeyArmor: mailbox.privateKey.armor() }]);
		const keys = await mailboxCopyKeys(author.publicKey, 'shared');
		const ciphertext = await sealTo(keys);
		expect(await open(ciphertext, mailbox.privateKey)).toBe('Sent reply');
		expect(await open(ciphertext, author.privateKey)).toBe('Sent reply');
		await expect(open(ciphertext, member.privateKey)).rejects.toThrow();
	});

	it('uses the current mailbox key after a rotation', async () => {
		const author = await pair('author@example.test');
		const old = await pair('old@example.test');
		const current = await pair('current@example.test');
		h.versions.mockResolvedValue([
			{ version: 1, privateKeyArmor: old.privateKey.armor() },
			{ version: 2, privateKeyArmor: current.privateKey.armor() }
		]);
		const ciphertext = await sealTo(await mailboxCopyKeys(author.publicKey, 'shared'));
		expect(await open(ciphertext, current.privateKey)).toBe('Sent reply');
		await expect(open(ciphertext, old.privateKey)).rejects.toThrow();
	});

	it('keeps personal-mailbox copies on the personal key only, without fetching mailbox keys', async () => {
		const author = await pair('author@example.test');
		const keys = await mailboxCopyKeys(author.publicKey, null);
		expect(keys.map((k) => k.getFingerprint())).toEqual([author.publicKey.getFingerprint()]);
		expect(h.versions).not.toHaveBeenCalled();
	});

	it('refuses to send from a shared mailbox the sender has no key for, instead of falling back to the personal key', async () => {
		const author = await pair('author@example.test');
		h.versions.mockResolvedValue([]);
		await expect(mailboxCopyKeys(author.publicKey, 'shared')).rejects.toThrow(
			'You do not have a key for this mailbox'
		);
	});
});

describe("the sender's own copy keys", () => {
	it('come from the unlocked private key, not from the key the server serves', async () => {
		const author = await pair('author@example.test');
		const planted = await pair('author@example.test');
		h.keys = [author.privateKey];
		h.publicKey.mockResolvedValue({ publicKeyArmor: planted.publicKey.armor() });
		const keys = await ownCopyKeys(null);
		expect(keys.map((k) => k.getFingerprint())).toEqual([author.publicKey.getFingerprint()]);
		expect(h.publicKey).not.toHaveBeenCalled();
	});

	it('add the mailbox key in a shared mailbox', async () => {
		const author = await pair('author@example.test');
		const mailbox = await pair('hello@example.test');
		h.keys = [author.privateKey];
		h.versions.mockResolvedValue([{ version: 1, privateKeyArmor: mailbox.privateKey.armor() }]);
		const keys = await ownCopyKeys('shared');
		expect(keys.map((k) => k.getFingerprint())).toEqual([
			mailbox.publicKey.getFingerprint(),
			author.publicKey.getFingerprint()
		]);
	});

	it('refuse to send from a locked vault', async () => {
		await expect(ownCopyKeys(null)).rejects.toThrow('Unlock your vault before sending');
	});
});

// A reader checks a signature against the key of the From address. For mail sent as a shared
// mailbox that is the mailbox key, so that key signs, never the member's own.
describe('the key that signs mail sent as a mailbox', () => {
	it('is the current key of the mailbox, and a message signed with it verifies with the mailbox key', async () => {
		const author = await pair('author@example.test');
		const old = await pair('hello@example.test');
		const mailbox = await pair('hello@example.test');
		h.keys = [author.privateKey];
		h.versions.mockResolvedValue([
			{ version: 1, privateKeyArmor: old.privateKey.armor() },
			{ version: 2, privateKeyArmor: mailbox.privateKey.armor() }
		]);
		const signingKey = await mailboxSigningKey('shared');
		expect(signingKey.getFingerprint()).toBe(mailbox.publicKey.getFingerprint());

		const armored = (await pgp.encrypt({
			message: await pgp.createMessage({ text: 'hello' }),
			encryptionKeys: mailbox.publicKey,
			signingKeys: signingKey
		})) as string;
		const check = async (verificationKeys: pgp.PublicKey) => {
			const result = await pgp.decrypt({
				message: await pgp.readMessage({ armoredMessage: armored }),
				decryptionKeys: mailbox.privateKey,
				verificationKeys
			});
			return result.signatures[0].verified.then(
				() => true,
				() => false
			);
		};
		expect(await check(mailbox.publicKey)).toBe(true);
		expect(await check(author.publicKey)).toBe(false);
	});

	it('is refused for a mailbox the sender has no key for', async () => {
		h.versions.mockResolvedValue([]);
		await expect(mailboxSigningKey('shared')).rejects.toThrow(
			'You do not have a key for this mailbox'
		);
	});
});

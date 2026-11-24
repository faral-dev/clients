import { beforeEach, expect, it, vi } from 'vitest';
const h = vi.hoisted(() => ({ fetch: vi.fn(), decrypt: vi.fn() }));
vi.mock('$lib/api/client.js', () => ({ authFetch: h.fetch }));
vi.mock('$lib/kms/content-crypto.js', () => ({ decryptContent: h.decrypt }));
import { loadProfileDetails, profileKeyRef } from './profile-details.js';
beforeEach(() => vi.resetAllMocks());
it.each([null, undefined, ''])(
	'does not request a profile before an email exists: %s',
	async (email) => {
		expect(profileKeyRef(email)).toBeNull();
		expect(await loadProfileDetails(email)).toBeNull();
		expect(h.fetch).not.toHaveBeenCalled();
		expect(h.decrypt).not.toHaveBeenCalled();
	}
);
it('does not look up a content key for an empty profile', async () => {
	h.fetch.mockResolvedValue(new Response(JSON.stringify({ encryptedData: '' })));
	expect(await loadProfileDetails('person@example.test')).toBeNull();
	expect(h.decrypt).not.toHaveBeenCalled();
});
it('decrypts an existing profile using the captured email', async () => {
	const details = { title: 'Developer', company: 'Example', phone: '', website: '' };
	h.fetch.mockResolvedValue(new Response(JSON.stringify({ encryptedData: 'ciphertext' })));
	h.decrypt.mockResolvedValue(JSON.stringify(details));
	expect(await loadProfileDetails('person@example.test')).toEqual(details);
	expect(h.decrypt).toHaveBeenCalledWith('profile:person@example.test', 'ciphertext');
});
it('does not decrypt a failed response', async () => {
	h.fetch.mockResolvedValue(new Response('', { status: 503 }));
	await expect(loadProfileDetails('person@example.test')).rejects.toThrow('Could not load');
	expect(h.decrypt).not.toHaveBeenCalled();
});

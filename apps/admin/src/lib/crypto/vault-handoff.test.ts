import { beforeEach, expect, it, vi } from 'vitest';

// The timing of the login hand-off: what happens when the vault is locked while the keys are
// on their way. The key parser is a stand-in so a test can hold it; real keys are in vault.test.ts.
const mocks = vi.hoisted(() => ({ request: vi.fn(), parse: vi.fn() }));
vi.mock('@faral/keys/handoff', () => ({ requestVaultHandoff: mocks.request }));
vi.mock('openpgp', () => ({ readPrivateKey: mocks.parse }));
vi.mock('$lib/api.js', () => ({ api: { get: vi.fn() } }));
import { vault } from './vault.svelte.js';

/** What the login page hands over: the Master key and the root secret. */
const PAYLOAD = JSON.stringify({
	v: 2,
	root: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))),
	master: 'armor'
});
/** A parsed Master key, of the kind an account has (version 6, ML-DSA-65 with Ed25519). */
const masterKey = (fingerprint: string) => ({
	getFingerprint: () => fingerprint,
	keyPacket: { version: 6, algorithm: 'pqc_mldsa_ed25519' }
});

beforeEach(() => {
	vault.lock();
	vi.resetAllMocks();
	vi.spyOn(console, 'error').mockImplementation(() => {});
});

it('unlocks the personal admin vault after a valid handoff', async () => {
	const key = masterKey('fixture');
	mocks.request.mockResolvedValue(PAYLOAD);
	mocks.parse.mockResolvedValue(key);
	expect(await vault.unlockFromLogin('session')).toBe(true);
	expect(vault.unlocked).toBe(true);
	expect(vault.privateKey).toBe(key);
	expect(mocks.request).toHaveBeenCalledWith('session');
	expect(mocks.parse).toHaveBeenCalledWith({ armoredKey: 'armor' });
});

it('leaves the password fallback available when the broker has no key', async () => {
	mocks.request.mockResolvedValue(null);
	expect(await vault.unlockFromLogin('session')).toBe(false);
	expect(vault.unlocked).toBe(false);
	expect(vault.unlocking).toBe(false);
});

it('never restores a key from a handoff that completes after locking/sign-out', async () => {
	let finish: (value: string) => void = () => {};
	mocks.request.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
	const pending = vault.unlockFromLogin('old-session');
	await vi.waitFor(() => expect(mocks.request).toHaveBeenCalled());
	vault.lock();
	finish(PAYLOAD);
	expect(await pending).toBe(false);
	expect(vault.unlocked).toBe(false);
	expect(mocks.parse).not.toHaveBeenCalled();
});

it('does not restore access if sign-out happens while the handed-off key is being parsed', async () => {
	let finish: (value: unknown) => void = () => {};
	mocks.request.mockResolvedValue(PAYLOAD);
	mocks.parse.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
	const pending = vault.unlockFromLogin('old-session');
	await vi.waitFor(() => expect(mocks.parse).toHaveBeenCalled());
	vault.lock();
	finish(masterKey('old-key'));
	expect(await pending).toBe(false);
	expect(vault.privateKey).toBeNull();
	expect(vault.unlocking).toBe(false);
});

it('keeps the admin vault locked when a handed-off key cannot be parsed', async () => {
	mocks.request.mockResolvedValue(PAYLOAD);
	mocks.parse.mockRejectedValue(new Error('Invalid key'));
	expect(await vault.unlockFromLogin('session')).toBe(false);
	expect(vault.privateKey).toBeNull();
	expect(vault.unlocking).toBe(false);
});

it('keeps the admin vault locked when the handed-off Master key is not of the kind an account has', async () => {
	mocks.request.mockResolvedValue(PAYLOAD);
	mocks.parse.mockResolvedValue({
		getFingerprint: () => 'old',
		keyPacket: { version: 4, algorithm: 'eddsaLegacy' }
	});
	expect(await vault.unlockFromLogin('session')).toBe(false);
	expect(vault.privateKey).toBeNull();
	expect(vault.unlocking).toBe(false);
});

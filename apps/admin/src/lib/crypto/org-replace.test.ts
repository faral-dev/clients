import { beforeEach, describe, expect, it, vi } from 'vitest';

// The steps of a key replacement have their own tests (org-rotation, org-certify, access).
// These are about their order, about who is left out, and about what happens when the change
// that follows fails.
const h = vi.hoisted(() => ({
	order: [] as string[],
	bundle: vi.fn(),
	rotate: vi.fn(),
	build: vi.fn(),
	certify: vi.fn(),
	statements: vi.fn(),
	rekey: vi.fn(),
	refreshPhrase: vi.fn()
}));
vi.mock('$lib/stores/org-ownership.svelte.js', () => ({
	orgOwnership: { refresh: h.refreshPhrase }
}));
vi.mock('$lib/api/org-key.js', () => ({ getOrgRotationBundle: h.bundle, rotateOrgKey: h.rotate }));
vi.mock('./org-rotation.js', () => ({ buildOrgRotation: h.build }));
vi.mock('./org-certify.js', () => ({
	certifyOrgKey: h.certify,
	storeMailboxStatements: h.statements
}));
vi.mock('./access.js', () => ({ rekeySharedResources: h.rekey }));

import { afterReplacingKeyWithout, needsKeyReplacement, replaceOrgKey } from './org-replace.js';
import type { OrgRotationBundle } from './org-rotation.js';

const bundle = {
	org_id: 'org-1',
	new_admins: [{ email: 'owner@acme.test' }]
} as unknown as OrgRotationBundle;
const step =
	<T>(name: string, value: T) =>
	async () => {
		h.order.push(name);
		return value;
	};

beforeEach(() => {
	vi.clearAllMocks();
	h.order.length = 0;
	h.bundle.mockImplementation(step('bundle', bundle));
	h.build.mockImplementation(
		step('build', {
			payload: {
				public_key: 'NEW-PUB',
				admins: [{ email: 'owner@acme.test', encrypted_org_private_key: 'x' }]
			},
			counts: { admins: 1, members: 3, resourceVersions: 2 },
			mailboxStatements: [{ resource_id: 'mbx-kept' }, { resource_id: 'mbx-rekeyed' }],
			mailboxStatementsLost: ['mbx-lost', 'mbx-rekeyed']
		})
	);
	h.rotate.mockImplementation(step('rotate', { status: 'rotated', admins: 1 }));
	h.certify.mockImplementation(step('certify', { status: 'certified' }));
	h.rekey.mockImplementation(step('rekey', { replaced: ['mbx-rekeyed'], failed: [] }));
	h.statements.mockImplementation(step('statements', { stored: 1, failed: 1 }));
});

describe('replacing the organization key', () => {
	it('wraps again, stores, vouches, gives shared resources new keys, then confirms the mailboxes that kept theirs', async () => {
		const done = await replaceOrgKey(bundle, 'Acme');
		expect(h.order).toEqual(['build', 'rotate', 'certify', 'rekey', 'statements']);
		expect(h.rotate.mock.calls[0][0]).not.toHaveProperty('exclude');
		expect(h.certify).toHaveBeenCalledWith('org-1', 'NEW-PUB');
		// A mailbox that got a new key was confirmed with it already.
		expect(h.statements).toHaveBeenCalledWith([{ resource_id: 'mbx-kept' }]);
		expect(done.counts).toEqual({ admins: 1, members: 3, resourceVersions: 2 });
		// One statement could not be stored, one could not be made; the re-keyed one does not count.
		expect(done.mailboxesUnconfirmed).toBe(2);
	});

	it('names who is left out, so the server can refuse a copy for them', async () => {
		await replaceOrgKey(bundle, 'Acme', ['user-bob']);
		expect(h.rotate.mock.calls[0][0]).toMatchObject({
			public_key: 'NEW-PUB',
			exclude: ['user-bob']
		});
	});

	it('reads the status of the recovery phrase again once the key is stored', async () => {
		await replaceOrgKey(bundle, 'Acme');
		expect(h.refreshPhrase).toHaveBeenCalledTimes(1);

		h.refreshPhrase.mockClear();
		h.rotate.mockRejectedValue(new Error('refused'));
		await expect(replaceOrgKey(bundle, 'Acme')).rejects.toThrow('refused');
		expect(h.refreshPhrase).not.toHaveBeenCalled();
	});

	it('sends the recovery copy with the rotation, with and without people left out', async () => {
		const copy = { ownership_key_version: 2, encrypted_org_private_key: 'COPY' };
		const built = await h.build();
		h.build.mockResolvedValue({ ...built, payload: { ...built.payload, ownership_copy: copy } });

		await replaceOrgKey(bundle, 'Acme');
		expect(h.rotate.mock.calls[0][0].ownership_copy).toEqual(copy);
		await replaceOrgKey(bundle, 'Acme', ['user-bob']);
		expect(h.rotate.mock.calls[1][0]).toMatchObject({
			ownership_copy: copy,
			exclude: ['user-bob']
		});
	});

	it('sends no field for a recovery copy when the organization has no phrase', async () => {
		await replaceOrgKey(bundle, 'Acme');
		await replaceOrgKey(bundle, 'Acme', ['user-bob']);
		for (const [sent] of h.rotate.mock.calls) expect(sent).not.toHaveProperty('ownership_copy');
	});

	it('stores nothing when the new key cannot be made', async () => {
		h.build.mockRejectedValue(new Error('Unlock your keys to replace the organization key'));
		await expect(replaceOrgKey(bundle, 'Acme')).rejects.toThrow('Unlock your keys');
		expect(h.rotate).not.toHaveBeenCalled();
		expect(h.rekey).not.toHaveBeenCalled();
	});
});

describe('removing an administrator', () => {
	it('asks for a bundle without them, replaces the key, and only then makes the change', async () => {
		const change = vi.fn(step('change', 'suspended'));
		const { result, replaced } = await afterReplacingKeyWithout('user-bob', 'Acme', change);
		expect(h.bundle).toHaveBeenCalledWith(['user-bob']);
		expect(h.order).toEqual([
			'bundle',
			'build',
			'rotate',
			'certify',
			'rekey',
			'statements',
			'change'
		]);
		expect(h.rotate.mock.calls[0][0].exclude).toEqual(['user-bob']);
		expect(result).toBe('suspended');
		expect(replaced.rekeyed.replaced).toEqual(['mbx-rekeyed']);
	});

	it('makes no change when the key was not replaced', async () => {
		h.rotate.mockRejectedValue(new Error('the new key must go to the owner'));
		const change = vi.fn();
		await expect(afterReplacingKeyWithout('user-bob', 'Acme', change)).rejects.toThrow(
			'must go to the owner'
		);
		expect(change).not.toHaveBeenCalled();
	});

	it('is refused before anything is made when the server will not leave the person out', async () => {
		h.bundle.mockRejectedValue(new Error('the owner always holds the organization key'));
		const change = vi.fn();
		await expect(afterReplacingKeyWithout('user-owner', 'Acme', change)).rejects.toThrow(
			'the owner always holds'
		);
		expect(h.build).not.toHaveBeenCalled();
		expect(change).not.toHaveBeenCalled();
	});

	it('reports the failed change itself: the key is replaced, and the change can be made again', async () => {
		const change = vi.fn(async () => {
			throw new Error('failed to suspend member');
		});
		await expect(afterReplacingKeyWithout('user-bob', 'Acme', change)).rejects.toThrow(
			'failed to suspend member'
		);
		expect(h.rotate).toHaveBeenCalledTimes(1);
	});
});

describe('the answer that asks for a replacement', () => {
	it('is told by its code, not by its text', () => {
		expect(
			needsKeyReplacement(
				Object.assign(new Error('anything'), { status: 409, code: 'rotation_required' })
			)
		).toBe(true);
		expect(needsKeyReplacement(Object.assign(new Error('Replace the key'), { status: 409 }))).toBe(
			false
		);
		expect(needsKeyReplacement(new Error('rotation_required'))).toBe(false);
		expect(needsKeyReplacement(null)).toBe(false);
		expect(needsKeyReplacement('rotation_required')).toBe(false);
	});
});

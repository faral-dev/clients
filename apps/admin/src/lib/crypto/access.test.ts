import { beforeEach, describe, expect, it, vi } from 'vitest';
// Member keys are checked against published identities before a wrap (key-trust.ts). These
// tests are about the wraps; the check is a stand-in here and has its own tests.
const trustCheck = vi.hoisted(() => ({
	one: vi.fn(async () => {}),
	many: vi.fn(async () => {}),
	org: vi.fn(async () => {}),
	resource: vi.fn(async (..._a: unknown[]) => {})
}));
vi.mock('./key-trust.js', () => ({
	checkPeerWrappingKey: trustCheck.one,
	checkWrappingTargets: trustCheck.many,
	checkOrgKey: trustCheck.org,
	checkResourceKey: trustCheck.resource
}));
const h = vi.hoisted(() => ({
	post: vi.fn(),
	org: vi.fn(),
	get: vi.fn(),
	vault: { unlocked: true }
}));
vi.mock('$lib/api.js', () => ({ api: { post: h.post, get: h.get } }));
vi.mock('./org-rotation.js', () => ({ loadOrgPrivateKey: h.org }));
vi.mock('./vault.svelte.js', () => ({ vault: h.vault }));
// The statement the organization makes about a replaced mailbox key has its own tests.
const certify = vi.hoisted(() => ({ mailbox: vi.fn(async () => ({ status: 'certified' })) }));
vi.mock('./org-certify.js', () => ({ certifyMailboxKey: certify.mailbox }));
import {
	applyAccessPlan,
	rekeyNote,
	rekeySharedResources,
	replaceResourceKey,
	unconfirmedNote
} from './access.js';
import { wrapForMember } from './resource-crypto.js';
import type { AccessPlan } from '$lib/api/access.js';
import { readPrivateKey, readMessage, decrypt } from 'openpgp';
import { generateOrgKeyPair } from '@faral/keys/keygen';
import { generateMailKeyPair, generatePostQuantumKeyPair } from '@faral/keys/post-quantum';
// Keys of the kinds the roles have: an organization key, a Content key and a calendar key are
// version 6 post-quantum keys; a Mail key and a mailbox key have a classical and an ML-KEM subkey.
const shaped = (k: { publicKeyArmor: string; privateKeyArmor: string }) => ({
	publicKey: k.publicKeyArmor,
	privateKey: k.privateKeyArmor
});
const orgKey = async () => shaped(await generateOrgKeyPair('Org', 'org@example.com'));
const contentKey = async () => shaped(await generatePostQuantumKeyPair('Test', 'test@example.com'));
const key = async () => shaped(await generateMailKeyPair('Test', 'test@example.com'));
const keyFor = (type: 'mailbox' | 'calendar') => (type === 'mailbox' ? key() : contentKey());
async function unwrap(blob: string, privateKey: string) {
	return (
		await decrypt({
			message: await readMessage({
				binaryMessage: Uint8Array.from(atob(blob), (c) => c.charCodeAt(0))
			}),
			decryptionKeys: await readPrivateKey({ armoredKey: privateKey }),
			format: 'utf8'
		})
	).data;
}
beforeEach(() => {
	vi.clearAllMocks();
	h.vault.unlocked = true;
	h.get.mockResolvedValue({});
	h.post.mockResolvedValue({ operation: { id: 'op', status: 'completed' } });
});
describe('access key provisioning', () => {
	it.each(['mailbox', 'calendar'] as const)(
		'wraps all %s history to the planned recipient key without sending plaintext',
		async (type) => {
			const [org, member, v1, v2] = await Promise.all([
				orgKey(),
				keyFor(type),
				keyFor(type),
				keyFor(type)
			]);
			h.org.mockResolvedValue(await readPrivateKey({ armoredKey: org.privateKey }));
			const plan = {
				revision: 'r',
				change: { kind: 'group_member' },
				org_public_key: org.publicKey,
				resources: [
					{
						resource: {
							id: 'resource',
							name: 'Team',
							type,
							...(type === 'mailbox' ? { address: 'team@example.com' } : {})
						},
						added: [{ user_id: 'member' }],
						removed: [],
						after: [{ user_id: 'member' }],
						rotate: false,
						targets: [
							{
								user_id: 'member',
								email: 'member@example.com',
								wrapping_public_key: member.publicKey
							}
						],
						history: [
							{
								version: 1,
								org_encrypted_private_key: await wrapForMember(v1.privateKey, {
									email: 'member@acme.test',
									wrapping_public_key: org.publicKey
								})
							},
							{
								version: 2,
								certification: 'c3RtdA==',
								org_encrypted_private_key: await wrapForMember(v2.privateKey, {
									email: 'member@acme.test',
									wrapping_public_key: org.publicKey
								})
							}
						]
					}
				]
			} as unknown as AccessPlan;
			await applyAccessPlan(plan, 'tenant');
			expect(h.org).toHaveBeenCalledWith('tenant');
			// Only the current key is checked, against the statement that came with it and the
			// organization key this administrator holds.
			expect(trustCheck.resource).toHaveBeenCalledTimes(1);
			expect(trustCheck.resource).toHaveBeenCalledWith(
				type === 'mailbox'
					? { kind: 'mailbox', address: 'team@example.com' }
					: { kind: 'calendar', resourceId: 'resource' },
				(await readPrivateKey({ armoredKey: v2.privateKey })).toPublic().armor(),
				{
					org_id: 'tenant',
					org_public_key: (await readPrivateKey({ armoredKey: org.privateKey })).toPublic().armor(),
					certification: 'c3RtdA=='
				}
			);
			const payload = h.post.mock.calls[0][1];
			expect(payload.material[0].history).toHaveLength(2);
			expect(
				await unwrap(payload.material[0].history[0].encrypted_private_key, member.privateKey)
			).toBe(v1.privateKey);
			expect(
				await unwrap(payload.material[0].history[1].encrypted_private_key, member.privateKey)
			).toBe(v2.privateKey);
			expect(JSON.stringify(payload)).not.toContain('PRIVATE KEY');
			expect(payload.material[0]).not.toHaveProperty('privateKeyArmor');
		}
	);
	// The server plants a key of its own as the current escrow copy. It is not the key the
	// organization signed for, so it is wrapped to nobody and nothing is submitted.
	it('gives a planted current key to nobody', async () => {
		const [org, member, planted] = await Promise.all([orgKey(), contentKey(), contentKey()]);
		h.org.mockResolvedValue(await readPrivateKey({ armoredKey: org.privateKey }));
		trustCheck.resource.mockRejectedValueOnce(new Error('not the one your organization certified'));
		const plan = {
			revision: 'r',
			change: { kind: 'group_member' },
			org_public_key: org.publicKey,
			resources: [
				{
					resource: { id: 'cal', name: 'Team', type: 'calendar' },
					added: [{ user_id: 'member' }],
					removed: [],
					after: [{ user_id: 'member' }],
					rotate: false,
					targets: [
						{
							user_id: 'member',
							email: 'member@example.com',
							wrapping_public_key: member.publicKey
						}
					],
					history: [
						{
							version: 1,
							org_encrypted_private_key: await wrapForMember(planted.privateKey, {
								email: 'member@acme.test',
								wrapping_public_key: org.publicKey
							})
						}
					]
				}
			]
		} as unknown as AccessPlan;
		await expect(applyAccessPlan(plan, 'tenant')).rejects.toThrow(
			'not the one your organization certified'
		);
		expect(trustCheck.resource.mock.calls[0][2]).toMatchObject({ certification: undefined });
		expect(h.post).not.toHaveBeenCalled();
	});
	it('refuses a key of a resource that has no statement kind', async () => {
		const [org, member, k] = await Promise.all([orgKey(), key(), key()]);
		h.org.mockResolvedValue(await readPrivateKey({ armoredKey: org.privateKey }));
		const plan = {
			resources: [
				{
					resource: { id: 'r', name: 'Box', type: 'mailbox' },
					added: [{ user_id: 'member' }],
					rotate: false,
					targets: [
						{ user_id: 'member', email: 'm@example.com', wrapping_public_key: member.publicKey }
					],
					history: [
						{
							version: 1,
							org_encrypted_private_key: await wrapForMember(k.privateKey, {
								email: 'member@acme.test',
								wrapping_public_key: org.publicKey
							})
						}
					]
				}
			]
		} as unknown as AccessPlan;
		await expect(applyAccessPlan(plan, 'tenant')).rejects.toThrow('cannot be checked');
		expect(h.post).not.toHaveBeenCalled();
	});
	it('rotates only to remaining people and keeps organization recovery', async () => {
		const [org, remaining] = await Promise.all([orgKey(), key()]);
		const plan = {
			revision: 'r',
			change: { kind: 'group_member', remove: true },
			org_public_key: org.publicKey,
			resources: [
				{
					resource: { id: 'r', name: 'Team', type: 'mailbox', address: 'team@example.com' },
					rotate: true,
					added: [],
					removed: [{ user_id: 'departed' }],
					after: [{ user_id: 'remaining' }],
					targets: [
						{
							user_id: 'remaining',
							email: 'r@example.com',
							wrapping_public_key: remaining.publicKey
						}
					],
					history: []
				}
			]
		} as unknown as AccessPlan;
		await applyAccessPlan(plan, 'tenant');
		const m = h.post.mock.calls[0][1].material[0];
		expect(m.members.map((x: { user_id: string }) => x.user_id)).toEqual(['remaining']);
		const privateArmor = await unwrap(m.members[0].encrypted_private_key, remaining.privateKey);
		expect(await unwrap(m.org_encrypted_private_key, org.privateKey)).toBe(privateArmor);
		expect(m.public_key).toContain('PUBLIC KEY');
		expect(h.org).not.toHaveBeenCalled();
		expect(JSON.stringify(m)).not.toContain('PRIVATE KEY');
	});
	// A mailbox or a calendar whose key was replaced is signed for again, with the key this
	// browser just made: a mailbox by its address, a calendar (which has none) by its id. A
	// mailbox that kept its key needs nothing.
	it('signs for every replaced key after the change is applied, and for nothing else', async () => {
		const [org, remaining] = await Promise.all([orgKey(), key()]);
		const targets = [
			{ user_id: 'remaining', email: 'r@example.com', wrapping_public_key: remaining.publicKey }
		];
		const plan = {
			revision: 'r',
			change: { kind: 'group_member', remove: true },
			org_public_key: org.publicKey,
			resources: [
				{
					resource: { id: 'mbx', name: 'Team', type: 'mailbox', address: 'team@example.com' },
					rotate: true,
					added: [],
					removed: [{ user_id: 'departed' }],
					after: [{ user_id: 'remaining' }],
					targets,
					history: []
				},
				{
					resource: { id: 'cal', name: 'Cal', type: 'calendar' },
					rotate: true,
					added: [],
					removed: [{ user_id: 'departed' }],
					after: [{ user_id: 'remaining' }],
					targets,
					history: []
				},
				{
					resource: { id: 'kept', name: 'Kept', type: 'mailbox', address: 'kept@example.com' },
					rotate: false,
					added: [],
					removed: [],
					after: [{ user_id: 'remaining' }],
					targets,
					history: []
				}
			]
		} as unknown as AccessPlan;
		await applyAccessPlan(plan, 'tenant');
		const sent = h.post.mock.calls[0][1].material[0];
		const material = h.post.mock.calls[0][1].material;
		expect(certify.mailbox).toHaveBeenCalledTimes(2);
		expect(certify.mailbox).toHaveBeenCalledWith({
			orgId: 'tenant',
			resourceId: 'mbx',
			address: 'team@example.com',
			publicKeyArmor: sent.public_key,
			orgPrivateKey: undefined
		});
		expect(certify.mailbox).toHaveBeenCalledWith({
			orgId: 'tenant',
			resourceId: 'cal',
			address: undefined,
			publicKeyArmor: material[1].public_key,
			orgPrivateKey: undefined
		});
		// Only after the server accepted the change.
		expect(h.post.mock.invocationCallOrder[0]).toBeLessThan(
			certify.mailbox.mock.invocationCallOrder[0]
		);
	});
	// Members' apps refuse a key the organization did not sign. Signing needs the administrator's
	// unlocked keys, so with locked keys no key is replaced at all: not a mailbox's, not a
	// calendar's, whether or not it was signed before.
	it('replaces no key while the keys are locked', async () => {
		const [org, remaining] = await Promise.all([orgKey(), key()]);
		const targets = [
			{ user_id: 'remaining', email: 'r@example.com', wrapping_public_key: remaining.publicKey }
		];
		const planFor = (resource: object) =>
			({
				revision: 'r',
				change: { kind: 'group_member', remove: true },
				org_public_key: org.publicKey,
				resources: [
					{
						resource,
						rotate: true,
						added: [],
						removed: [{ user_id: 'departed' }],
						after: [{ user_id: 'remaining' }],
						targets,
						history: []
					}
				]
			}) as unknown as AccessPlan;
		h.vault.unlocked = false;
		await expect(
			applyAccessPlan(
				planFor({ id: 'mbx', name: 'Team', type: 'mailbox', address: 'team@example.com' }),
				'tenant'
			)
		).rejects.toThrow('Unlock your keys first. The new key of team@example.com must be signed');
		await expect(
			applyAccessPlan(planFor({ id: 'cal', name: 'Planning', type: 'calendar' }), 'tenant')
		).rejects.toThrow('Unlock your keys first. The new key of Planning must be signed');
		expect(h.post).not.toHaveBeenCalled();

		// With unlocked keys the change goes through, and nothing is looked up first.
		h.vault.unlocked = true;
		h.get.mockClear();
		await applyAccessPlan(
			planFor({ id: 'mbx', name: 'Team', type: 'mailbox', address: 'team@example.com' }),
			'tenant'
		);
		expect(h.get).not.toHaveBeenCalled();
		expect(h.post).toHaveBeenCalledTimes(1);
	});
	// The statement is made without asking for anything, so it can be skipped (locked keys) or
	// fail. The administrator must hear that; silence reads as "confirmed".
	it('reports a mailbox whose new key could not be confirmed', async () => {
		const [org, remaining] = await Promise.all([orgKey(), key()]);
		const targets = [
			{ user_id: 'remaining', email: 'r@example.com', wrapping_public_key: remaining.publicKey }
		];
		const plan = {
			revision: 'r',
			change: { kind: 'group_member', remove: true },
			org_public_key: org.publicKey,
			resources: [
				{
					resource: { id: 'mbx', name: 'Team', type: 'mailbox', address: 'team@example.com' },
					rotate: true,
					added: [],
					removed: [{ user_id: 'departed' }],
					after: [{ user_id: 'remaining' }],
					targets,
					history: []
				}
			]
		} as unknown as AccessPlan;
		const confirmed = await applyAccessPlan(plan, 'tenant');
		expect(confirmed).toEqual({ id: 'op', status: 'completed', unconfirmed: [] });
		expect(unconfirmedNote(confirmed.unconfirmed)).toBe('');
		expect(unconfirmedNote(undefined)).toBe('');

		certify.mailbox.mockResolvedValueOnce({
			status: 'skipped',
			reason: 'Your keys are locked'
		} as never);
		const skipped = await applyAccessPlan(plan, 'tenant');
		expect(skipped.unconfirmed).toEqual([
			{ address: 'team@example.com', reason: 'Your keys are locked' }
		]);
		const note = unconfirmedNote(skipped.unconfirmed);
		expect(note).toContain(
			'team@example.com is not signed by your organization (Your keys are locked)'
		);
		expect(note).toContain('Use "Replace key"');
	});
	// After an organization key rotation every shared mailbox and calendar gets a new key,
	// through the same path as a member change, and nobody's access changes.
	it('replaces the key of every shared mailbox and calendar, one after the other', async () => {
		const [org, member] = await Promise.all([orgKey(), key()]);
		const targets = [
			{ user_id: 'm', email: 'm@example.com', wrapping_public_key: member.publicKey }
		];
		const resources = [
			{ id: 'mbx', name: 'Support', type: 'mailbox', address: 'support@example.com' },
			{ id: 'cal', name: 'Team', type: 'calendar' },
			{ id: 'mine', name: 'Own', type: 'mailbox', address: 'own@example.com', owner_user_id: 'u1' },
			{ id: 'drv', name: 'Files', type: 'drive' },
			{ id: 'bad', name: 'Broken', type: 'calendar' },
			{ id: 'slow', name: 'Pending', type: 'calendar' },
			{ id: 'locked', name: 'Sales', type: 'mailbox', address: 'sales@example.com' }
		];
		h.get.mockImplementation(async (path: string) =>
			path === '/admin/access/directory' ? { directory: { resources }, operation: null } : {}
		);
		const planFor = (id: string) => {
			const r = resources.find((x) => x.id === id)!;
			return {
				revision: 'r',
				change: { kind: 'rekey', resource_id: id },
				org_public_key: org.publicKey,
				resources: [
					{
						resource: r,
						rotate: true,
						added: [],
						removed: [],
						after: [{ user_id: 'm' }],
						targets,
						history: []
					}
				]
			};
		};
		h.post.mockImplementation(
			async (path: string, body: { resource_id?: string; change?: { resource_id: string } }) => {
				if (path === '/admin/access/plan') {
					if (body.resource_id === 'bad')
						throw new Error('provision the affected resources before changing access');
					return planFor(body.resource_id!);
				}
				return {
					operation: {
						id: 'op',
						status: body.change!.resource_id === 'slow' ? 'needs_attention' : 'completed'
					}
				};
			}
		);
		(
			certify.mailbox as unknown as {
				mockImplementation(f: (o: { resourceId: string }) => Promise<unknown>): void;
			}
		).mockImplementation(async (o) =>
			o.resourceId === 'locked'
				? { status: 'skipped', reason: 'Your keys are locked' }
				: { status: 'certified' }
		);

		const outcome = await rekeySharedResources('tenant');
		expect(outcome.replaced).toEqual(['mbx', 'cal']);
		expect(outcome.failed).toEqual([
			{
				id: 'bad',
				name: 'Broken',
				reason: 'provision the affected resources before changing access'
			},
			{
				id: 'slow',
				name: 'Pending',
				reason: 'the change is not complete; use Retry on the access page'
			},
			{ id: 'locked', name: 'Sales', reason: 'its new key is not signed (Your keys are locked)' }
		]);
		// A member's own mailbox and a shared drive are not touched.
		const planned = h.post.mock.calls.filter((c) => c[0] === '/admin/access/plan').map((c) => c[1]);
		expect(planned).toEqual(
			['mbx', 'cal', 'bad', 'slow', 'locked'].map((id) => ({ kind: 'rekey', resource_id: id }))
		);
		// Each is a rotation for the people who already have access: a new key, wrapped to them.
		const applied = h.post.mock.calls
			.filter((c) => c[0] === '/admin/access/apply')
			.map((c) => c[1]);
		expect(applied).toHaveLength(4);
		expect(applied[0].material[0].public_key).toContain('BEGIN PGP PUBLIC KEY BLOCK');
		expect(applied[0].material[0].members.map((x: { user_id: string }) => x.user_id)).toEqual([
			'm'
		]);
		expect(applied[0].material[0].history).toEqual([]);

		expect(rekeyNote(outcome)).toBe(
			' 2 shared mailboxes and calendars got new keys. Broken still has its old key: provision the affected resources before changing access. Pending still has its old key: the change is not complete; use Retry on the access page. Sales still has its old key: its new key is not signed (Your keys are locked).'
		);
		expect(rekeyNote({ replaced: ['a'], failed: [] })).toBe(
			' 1 shared mailbox or calendar got a new key.'
		);
		expect(rekeyNote({ replaced: [], failed: [] })).toBe('');
		// One resource at a time, as the "Replace key" button does: null when the new key is in use
		// and signed, the reason when it is not.
		expect(await replaceResourceKey('tenant', 'cal')).toBeNull();
		expect(await replaceResourceKey('tenant', 'bad')).toContain('provision the affected resources');
		expect(await replaceResourceKey('tenant', 'locked')).toBe(
			'its new key is not signed (Your keys are locked)'
		);
	});
	it('reports it when the shared resources cannot be listed, and replaces nothing', async () => {
		h.get.mockRejectedValue(new Error('offline'));
		expect(await rekeySharedResources('tenant')).toEqual({
			replaced: [],
			failed: [{ id: '', name: 'the shared mailboxes and calendars', reason: 'offline' }]
		});
		expect(h.post).not.toHaveBeenCalled();
	});
	it('does not submit membership when organization recovery cannot be unlocked', async () => {
		h.org.mockRejectedValue(new Error('Locked'));
		await expect(
			applyAccessPlan(
				{ resources: [{ added: [{ user_id: 'new' }] }] } as unknown as AccessPlan,
				'tenant'
			)
		).rejects.toThrow('Locked');
		expect(h.post).not.toHaveBeenCalled();
	});
});

it('does not submit historical grants when recovery returns no key', async () => {
	h.org.mockResolvedValue(null);
	const plan = {
		resources: [{ resource: { id: 'r' }, added: [{ user_id: 'new' }], rotate: false }]
	} as unknown as AccessPlan;
	await expect(applyAccessPlan(plan, 'tenant')).rejects.toThrow(
		'Unlock organization recovery keys'
	);
	expect(h.post).not.toHaveBeenCalled();
});

it('does not publish membership when a historical recipient lacks a wrapping key', async () => {
	const [org, historical] = await Promise.all([orgKey(), key()]);
	h.org.mockResolvedValue(await readPrivateKey({ armoredKey: org.privateKey }));
	const plan = {
		resources: [
			{
				resource: { id: 'r', type: 'calendar' },
				rotate: false,
				added: [{ user_id: 'new', email: 'new@example.com' }],
				targets: [],
				history: [
					{
						version: 1,
						org_encrypted_private_key: await wrapForMember(historical.privateKey, {
							email: 'member@acme.test',
							wrapping_public_key: org.publicKey
						})
					}
				]
			}
		]
	} as unknown as AccessPlan;
	await expect(applyAccessPlan(plan, 'tenant')).rejects.toThrow(
		'No encryption key for new@example.com'
	);
	expect(h.post).not.toHaveBeenCalled();
});

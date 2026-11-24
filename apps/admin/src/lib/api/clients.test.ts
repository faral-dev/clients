import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as groups from './groups.js';
import * as sharedResources from './shared-resources.js';
import * as orgKey from './org-key.js';
import * as personalMailboxes from './personal-mailboxes.js';
import { listMailDomains } from './mail-domains.js';

/**
 * The admin portal's resource clients, checked on the wire through the real HTTP client.
 *
 * Most of these carry key material (wrapped member keys, rotations, escrow), and a path is a
 * string nothing type-checks: a request to the wrong route, with the wrong verb, or with an id
 * spliced in raw is how a key change silently goes nowhere or lands on another resource.
 */

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
	fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) }));
	vi.stubGlobal('fetch', fetchMock);
	vi.stubGlobal('sessionStorage', { getItem: () => null });
});
afterEach(() => vi.unstubAllGlobals());

function sent(): { url: string; method: string; body: unknown } {
	const [url, init] = fetchMock.mock.calls.at(-1)!;
	return {
		url,
		method: init.method ?? 'GET',
		body: init.body === undefined ? undefined : JSON.parse(init.body)
	};
}

const wrapped = [{ user_id: 'u1', encrypted_private_key: 'b64' }];
const rotation = { public_key: 'PUB', org_encrypted_private_key: 'ORG', members: wrapped };

type Case = [string, () => Promise<unknown>, string, string, unknown];

const cases: Case[] = [
	// Groups
	['listGroups', () => groups.listGroups(), 'GET', '/api/admin/groups', undefined],
	['getGroup', () => groups.getGroup('g1'), 'GET', '/api/admin/groups/g1', undefined],
	[
		'createGroup',
		() => groups.createGroup({ name: 'Sales', type: 'security' }),
		'POST',
		'/api/admin/groups',
		{ name: 'Sales', type: 'security' }
	],
	['deleteGroup', () => groups.deleteGroup('g1'), 'DELETE', '/api/admin/groups/g1', undefined],
	[
		'getGroupKeyPlan',
		() => groups.getGroupKeyPlan('g1', 'remove', 'u1'),
		'GET',
		'/api/admin/groups/g1/key-plan?action=remove&user=u1',
		undefined
	],
	[
		'addGroupMember',
		() =>
			groups.addGroupMember('g1', {
				user_id: 'u1',
				resource_keys: [{ resource_id: 'r1', encrypted_private_key: 'b64' }]
			}),
		'POST',
		'/api/admin/groups/g1/members',
		{ user_id: 'u1', resource_keys: [{ resource_id: 'r1', encrypted_private_key: 'b64' }] }
	],
	[
		'removeGroupMember',
		() => groups.removeGroupMember('g1', 'u1', { rotations: [{ resource_id: 'r1', ...rotation }] }),
		'POST',
		'/api/admin/groups/g1/members/u1/remove',
		{ rotations: [{ resource_id: 'r1', ...rotation }] }
	],
	[
		'grantResourceToGroup',
		() =>
			groups.grantResourceToGroup('r1', {
				group_id: 'g1',
				permissions: ['read'],
				members: wrapped
			}),
		'POST',
		'/api/admin/shared-resources/r1/groups',
		{ group_id: 'g1', permissions: ['read'], members: wrapped }
	],
	[
		'revokeResourceFromGroup',
		() => groups.revokeResourceFromGroup('r1', 'g1', rotation),
		'POST',
		'/api/admin/shared-resources/r1/groups/g1/remove',
		rotation
	],
	['listCustomRoles', () => groups.listCustomRoles(), 'GET', '/api/admin/roles', undefined],
	[
		'createCustomRole',
		() => groups.createCustomRole({ name: 'Billing', permissions: ['billing.read'] }),
		'POST',
		'/api/admin/roles',
		{ name: 'Billing', permissions: ['billing.read'] }
	],
	[
		'deleteCustomRole',
		() => groups.deleteCustomRole('role1'),
		'DELETE',
		'/api/admin/roles/role1',
		undefined
	],
	[
		'assignCustomRole',
		() => groups.assignCustomRole('role1', 'u1'),
		'POST',
		'/api/admin/roles/role1/assign/u1',
		{}
	],
	[
		'unassignCustomRole',
		() => groups.unassignCustomRole('role1', 'u1'),
		'DELETE',
		'/api/admin/roles/role1/assign/u1',
		undefined
	],

	// Shared resources
	[
		'getShareCandidates default',
		() => sharedResources.getShareCandidates(),
		'GET',
		'/api/admin/shared-resources/candidates?type=calendar',
		undefined
	],
	[
		'getShareCandidates mailbox',
		() => sharedResources.getShareCandidates('mailbox'),
		'GET',
		'/api/admin/shared-resources/candidates?type=mailbox',
		undefined
	],
	[
		'listSharedResources',
		() => sharedResources.listSharedResources(),
		'GET',
		'/api/admin/shared-resources',
		undefined
	],
	[
		'getSharedResource',
		() => sharedResources.getSharedResource('r1'),
		'GET',
		'/api/admin/shared-resources/r1',
		undefined
	],
	[
		'getRotationPlan',
		() => sharedResources.getRotationPlan('r1'),
		'GET',
		'/api/admin/shared-resources/r1/rotation-plan',
		undefined
	],
	[
		'getRotationPlan excluding a leaver',
		() => sharedResources.getRotationPlan('r1', 'u1'),
		'GET',
		'/api/admin/shared-resources/r1/rotation-plan?exclude=u1',
		undefined
	],
	[
		'createSharedResource',
		() =>
			sharedResources.createSharedResource({
				type: 'mailbox',
				name: 'Support',
				address: 'support@acme.test',
				...rotation
			}),
		'POST',
		'/api/admin/shared-resources',
		{ type: 'mailbox', name: 'Support', address: 'support@acme.test', ...rotation }
	],
	[
		'addSharedResourceMember',
		() =>
			sharedResources.addSharedResourceMember('r1', {
				user_id: 'u1',
				permissions: ['read'],
				encrypted_private_key: 'b64',
				key_version: 2
			}),
		'POST',
		'/api/admin/shared-resources/r1/members',
		{ user_id: 'u1', permissions: ['read'], encrypted_private_key: 'b64', key_version: 2 }
	],
	[
		'removeSharedResourceMember',
		() => sharedResources.removeSharedResourceMember('r1', 'u1', rotation),
		'POST',
		'/api/admin/shared-resources/r1/members/u1/remove',
		rotation
	],
	[
		'provisionSharedResource',
		() => sharedResources.provisionSharedResource('r1'),
		'POST',
		'/api/admin/shared-resources/r1/provision',
		{}
	],
	[
		'deleteSharedResource',
		() => sharedResources.deleteSharedResource('r1'),
		'DELETE',
		'/api/admin/shared-resources/r1',
		undefined
	],

	// Org key
	['getOrgKeyStatus', () => orgKey.getOrgKeyStatus(), 'GET', '/api/admin/org/key', undefined],
	[
		'getOrgRotationBundle',
		() => orgKey.getOrgRotationBundle(),
		'GET',
		'/api/admin/org/rotation-bundle',
		undefined
	],
	[
		'rotateOrgKey',
		() =>
			orgKey.rotateOrgKey({
				public_key: 'PUB',
				rotation_count: 4,
				admins: [{ email: 'owner@acme.test', encrypted_org_private_key: 'b64' }],
				recovery_keys: [{ user_id: 'u1', org_encrypted_private_key: 'b64' }],
				resource_keys: [{ resource_id: 'r1', version: 2, org_encrypted_private_key: 'b64' }]
			}),
		'POST',
		'/api/admin/org/rotate-key',
		{
			public_key: 'PUB',
			rotation_count: 4,
			admins: [{ email: 'owner@acme.test', encrypted_org_private_key: 'b64' }],
			recovery_keys: [{ user_id: 'u1', org_encrypted_private_key: 'b64' }],
			resource_keys: [{ resource_id: 'r1', version: 2, org_encrypted_private_key: 'b64' }]
		}
	],
	[
		'provisionOrgKey',
		() =>
			orgKey.provisionOrgKey({
				public_key: 'PUB',
				encrypted_org_private_key: 'mine',
				org_encrypted_private_key: 'escrow'
			}),
		'POST',
		'/api/admin/org/key',
		{ public_key: 'PUB', encrypted_org_private_key: 'mine', org_encrypted_private_key: 'escrow' }
	],

	// Personal mailboxes
	[
		'listPersonalMailboxes',
		() => personalMailboxes.listPersonalMailboxes(),
		'GET',
		'/api/admin/personal-mailboxes',
		undefined
	],
	[
		'createPersonalMailbox',
		() =>
			personalMailboxes.createPersonalMailbox({
				owner_user_id: 'u1',
				name: 'Private',
				address: 'jan.private@acme.test',
				public_key: 'PUB',
				owner_encrypted_private_key: 'rec',
				encrypted_private_key: 'work'
			}),
		'POST',
		'/api/admin/personal-mailboxes',
		{
			owner_user_id: 'u1',
			name: 'Private',
			address: 'jan.private@acme.test',
			public_key: 'PUB',
			owner_encrypted_private_key: 'rec',
			encrypted_private_key: 'work'
		}
	],
	[
		'deletePersonalMailbox',
		() => personalMailboxes.deletePersonalMailbox('pm1'),
		'DELETE',
		'/api/admin/personal-mailboxes/pm1',
		undefined
	]
];

describe('admin resource clients', () => {
	it.each(cases)(
		'%s sends the right method, path and body',
		async (_name, call, method, url, body) => {
			await call();

			const req = sent();
			expect(req.url).toBe(url);
			expect(req.method).toBe(method);
			expect(req.body).toEqual(body);
		}
	);

	it('escapes every id it puts in a path, so one cannot address a different route', async () => {
		const hostile = '../members/x?purge=true';
		const escaped = encodeURIComponent(hostile);
		const calls: [() => Promise<unknown>, string][] = [
			[() => groups.getGroup(hostile), `/api/admin/groups/${escaped}`],
			[
				() => groups.removeGroupMember(hostile, hostile, { rotations: [] }),
				`/api/admin/groups/${escaped}/members/${escaped}/remove`
			],
			[
				() => groups.getGroupKeyPlan('g1', 'add', 'a&action=remove'),
				'/api/admin/groups/g1/key-plan?action=add&user=a%26action%3Dremove'
			],
			[
				() => groups.assignCustomRole(hostile, hostile),
				`/api/admin/roles/${escaped}/assign/${escaped}`
			],
			[
				() => sharedResources.deleteSharedResource(hostile),
				`/api/admin/shared-resources/${escaped}`
			],
			[
				() => sharedResources.getRotationPlan('r1', 'a&b'),
				'/api/admin/shared-resources/r1/rotation-plan?exclude=a%26b'
			],
			[
				() => sharedResources.removeSharedResourceMember(hostile, hostile, rotation),
				`/api/admin/shared-resources/${escaped}/members/${escaped}/remove`
			],
			[
				() => personalMailboxes.deletePersonalMailbox(hostile),
				`/api/admin/personal-mailboxes/${escaped}`
			]
		];
		for (const [call, url] of calls) {
			await call();
			expect(sent().url).toBe(url);
		}
	});

	it('passes a server refusal through to the caller', async () => {
		fetchMock.mockResolvedValueOnce({
			ok: false,
			status: 409,
			statusText: 'Conflict',
			json: async () => ({ error: 'the organization already has a key' })
		});

		await expect(
			orgKey.provisionOrgKey({
				public_key: 'P',
				encrypted_org_private_key: 'a',
				org_encrypted_private_key: 'b'
			})
		).rejects.toThrow('the organization already has a key');
	});
});

describe('listMailDomains', () => {
	it('returns the domains the tenant may take an address on', async () => {
		fetchMock.mockResolvedValueOnce({
			ok: true,
			status: 200,
			json: async () => ({ domains: ['acme.test', 'faral.io'] })
		});

		expect(await listMailDomains()).toEqual(['acme.test', 'faral.io']);
		expect(sent().url).toBe('/api/mail-domains');
	});

	it('returns an empty list, not null, when the server has none', async () => {
		fetchMock.mockResolvedValueOnce({
			ok: true,
			status: 200,
			json: async () => ({ domains: null })
		});

		expect(await listMailDomains()).toEqual([]);
	});
});

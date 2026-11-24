import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as apps from './app-registrations.js';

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

type Case = [string, () => Promise<unknown>, string, string, unknown];

const cases: Case[] = [
	['listAppRegistrations', () => apps.listAppRegistrations(), 'GET', '/api/admin/apps', undefined],
	[
		'createAppRegistration',
		() =>
			apps.createAppRegistration({
				name: 'Grafana',
				client_type: 'confidential',
				redirect_uris: ['https://grafana.example/cb'],
				scopes: ['openid', 'email'],
				audience_mode: 'assigned'
			}),
		'POST',
		'/api/admin/apps',
		{
			name: 'Grafana',
			client_type: 'confidential',
			redirect_uris: ['https://grafana.example/cb'],
			scopes: ['openid', 'email'],
			audience_mode: 'assigned'
		}
	],
	[
		'getAppRegistration',
		() => apps.getAppRegistration('a/1'),
		'GET',
		'/api/admin/apps/a%2F1',
		undefined
	],
	[
		'updateAppRegistration',
		() => apps.updateAppRegistration('a1', { name: 'Grafana 2' }),
		'PATCH',
		'/api/admin/apps/a1',
		{ name: 'Grafana 2' }
	],
	[
		'deleteAppRegistration',
		() => apps.deleteAppRegistration('a1'),
		'DELETE',
		'/api/admin/apps/a1',
		undefined
	],
	[
		'disableAppRegistration',
		() => apps.disableAppRegistration('a1'),
		'POST',
		'/api/admin/apps/a1/disable',
		undefined
	],
	[
		'enableAppRegistration',
		() => apps.enableAppRegistration('a1'),
		'POST',
		'/api/admin/apps/a1/enable',
		undefined
	],
	[
		'rotateAppSecret',
		() => apps.rotateAppSecret('a1'),
		'POST',
		'/api/admin/apps/a1/secret/rotate',
		undefined
	],
	[
		'listAppAssignments',
		() => apps.listAppAssignments('a1'),
		'GET',
		'/api/admin/apps/a1/assignments',
		undefined
	],
	[
		'addAppAssignment',
		() => apps.addAppAssignment('a1', 'group', 'g1'),
		'POST',
		'/api/admin/apps/a1/assignments',
		{ principal_type: 'group', principal_id: 'g1' }
	],
	[
		'removeAppAssignment',
		() => apps.removeAppAssignment('a1', 'user', 'u/1'),
		'DELETE',
		'/api/admin/apps/a1/assignments/user/u%2F1',
		undefined
	],
	[
		'listAppMembers',
		() => apps.listAppMembers('a1'),
		'GET',
		'/api/admin/apps/a1/members',
		undefined
	],
	[
		'revokeAppConsents',
		() => apps.revokeAppConsents('a1'),
		'POST',
		'/api/admin/apps/a1/revoke',
		undefined
	]
];

it.each(cases)('%s: %s %s', async (_name, call, method, path, body) => {
	await call();
	expect(sent()).toEqual({ url: path, method, body });
});

it('passes the server error through', async () => {
	fetchMock.mockResolvedValueOnce({
		ok: false,
		status: 409,
		statusText: 'Conflict',
		json: async () => ({ error: 'an app registration with that name already exists' })
	});
	await expect(
		apps.createAppRegistration({
			name: 'x',
			client_type: 'public',
			redirect_uris: ['https://x/cb'],
			scopes: ['openid'],
			audience_mode: 'assigned'
		})
	).rejects.toThrow('an app registration with that name already exists');
});

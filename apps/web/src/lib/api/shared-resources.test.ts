import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('./client.js', () => ({ api: { get: h.get } }));

import {
	getSharedMailboxEmail,
	listMySharedResources,
	listSharedMailboxEmails,
	listSharedMailboxFolders
} from './shared-resources.js';
import { listPersonalMailboxes } from './personal-mailboxes.js';

beforeEach(() => h.get.mockReset().mockResolvedValue([]));

// Members only read shared resources here; every path is under the member API, never /admin.
describe('shared resources API (member view)', () => {
	it('lists the shared resources and the personal mailboxes the user can open', async () => {
		const res = [{ id: 'r1', type: 'mailbox', permissions: ['read'] }];
		h.get.mockResolvedValueOnce(res);
		expect(await listMySharedResources()).toBe(res);
		expect(h.get).toHaveBeenLastCalledWith('/shared-resources');

		await listPersonalMailboxes();
		expect(h.get).toHaveBeenLastCalledWith('/personal-mailboxes');
	});

	it('scopes folder, list and message reads to one resource, with ids kept in their segment', async () => {
		await listSharedMailboxFolders('r/1');
		expect(h.get).toHaveBeenLastCalledWith('/shared-resources/r%2F1/mailboxes');

		await getSharedMailboxEmail('r1', 'e/../2');
		expect(h.get).toHaveBeenLastCalledWith('/shared-resources/r1/emails/e%2F..%2F2');
	});

	it('pages a shared folder, sending only the options given', async () => {
		await listSharedMailboxEmails('r1');
		expect(h.get).toHaveBeenLastCalledWith('/shared-resources/r1/emails');

		await listSharedMailboxEmails('r1', { mailboxId: 'mb&x', position: 0, limit: 25 });
		expect(h.get).toHaveBeenLastCalledWith(
			'/shared-resources/r1/emails?mailboxId=mb%26x&position=0&limit=25'
		);

		await listSharedMailboxEmails('r1', { position: 50 });
		expect(h.get).toHaveBeenLastCalledWith('/shared-resources/r1/emails?position=50');
	});

	it('nothing here touches the admin API', async () => {
		await listMySharedResources();
		await listSharedMailboxFolders('r1');
		await listSharedMailboxEmails('r1', { mailboxId: 'm' });
		await getSharedMailboxEmail('r1', 'e1');
		await listPersonalMailboxes();
		for (const [path] of h.get.mock.calls) expect(path).not.toMatch(/^\/admin/);
	});
});

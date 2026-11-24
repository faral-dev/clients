import { afterEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	get: vi.fn().mockResolvedValue({}),
	post: vi.fn().mockResolvedValue({}),
	put: vi.fn().mockResolvedValue({}),
	del: vi.fn().mockResolvedValue({}),
	authFetch: vi.fn()
}));

vi.mock('./client.js', () => ({
	api: { get: h.get, post: h.post, put: h.put, delete: h.del },
	authFetch: h.authFetch
}));

import * as mailApi from './mail.js';

afterEach(() => {
	mailApi.setMailAccount(null);
	vi.clearAllMocks();
});

// `?account=` is what lets one set of mail endpoints serve the user's own mailbox, an extra
// personal one and a shared one. The two things that matter: it is attached everywhere when
// an account is selected, and it is attached NOWHERE when one is not — the default path has
// to stay exactly what it was.
describe('mail account scoping', () => {
	it('sends no account parameter for the user’s own mailbox', async () => {
		await mailApi.getMailboxes();
		await mailApi.queryEmails('mb-1', 0, 50);
		await mailApi.getEmail('e-1');

		for (const call of h.get.mock.calls) {
			expect(call[0]).not.toContain('account=');
		}
	});

	it('scopes reads to the selected account', async () => {
		mailApi.setMailAccount('res-1');

		await mailApi.getMailboxes();
		expect(h.get).toHaveBeenLastCalledWith('/mailboxes?account=res-1');

		await mailApi.getEmail('e-1');
		expect(h.get).toHaveBeenLastCalledWith('/emails/e-1?account=res-1');
	});

	// A path that already carries a query string needs & rather than a second ?.
	it('appends to an existing query string', async () => {
		mailApi.setMailAccount('res-1');

		await mailApi.queryEmails('mb-1', 0, 50);

		const [path] = h.get.mock.calls.at(-1)!;
		expect(path).toContain('mailboxId=mb-1');
		expect(path).toContain('&account=res-1');
		expect(path.match(/\?/g)).toHaveLength(1);
	});

	it('scopes writes too — moving, deleting and sending act on the selected account', async () => {
		mailApi.setMailAccount('res-1');

		await mailApi.sendEmail({} as never);
		expect(h.post.mock.calls.at(-1)![0]).toBe('/emails/send?account=res-1');

		await mailApi.batchMoveEmails({} as never);
		expect(h.post.mock.calls.at(-1)![0]).toBe('/emails/batch/move?account=res-1');

		await mailApi.updateEmail('e-1', {} as never);
		expect(h.put.mock.calls.at(-1)![0]).toBe('/emails/e-1?account=res-1');

		await mailApi.deleteEmail('e-1');
		expect(h.del.mock.calls.at(-1)![0]).toBe('/emails/e-1?account=res-1');

		await mailApi.createMailbox({} as never);
		expect(h.post.mock.calls.at(-1)![0]).toBe('/mailboxes?account=res-1');
	});

	// Each mailbox has its own search index. The index calls name their account explicitly,
	// so a build that runs for minutes keeps reading the mailbox it started on.
	it('scopes the search-index endpoints to the account they are given, not the selected one', async () => {
		mailApi.setMailAccount('res-1');

		await mailApi.queryAllEmailsForIndex('res-2', 0, 50);
		expect(h.get.mock.calls.at(-1)![0]).toBe('/search/emails?position=0&limit=50&account=res-2');
		await mailApi.queryAllEmailsForIndex(null, 0, 50);
		expect(h.get.mock.calls.at(-1)![0]).toBe('/search/emails?position=0&limit=50');

		await mailApi.getEmailIndexCount('res-2');
		expect(h.get.mock.calls.at(-1)![0]).toBe('/search/emails/count?account=res-2');
		await mailApi.getEmailIndexCount(null);
		expect(h.get.mock.calls.at(-1)![0]).toBe('/search/emails/count');

		await mailApi.getEmailInAccount('res-2', 'e/1');
		expect(h.get.mock.calls.at(-1)![0]).toBe('/emails/e%2F1?account=res-2');
		await mailApi.getEmailInAccount(null, 'e-1');
		expect(h.get.mock.calls.at(-1)![0]).toBe('/emails/e-1');
	});

	it('builds attachment download paths for a named account', () => {
		expect(mailApi.attachmentDownloadPath('res-2', 'b/1', 'a b.asc')).toBe(
			'/api/emails/attachments/download/b%2F1/a%20b.asc?account=res-2'
		);
		expect(mailApi.attachmentDownloadPath(null, 'b1', 'x.asc')).toBe(
			'/api/emails/attachments/download/b1/x.asc'
		);
	});

	it('reports which account is selected', () => {
		expect(mailApi.getMailAccount()).toBeNull();
		mailApi.setMailAccount('res-1');
		expect(mailApi.getMailAccount()).toBe('res-1');
	});

	it('url-encodes the account id', async () => {
		mailApi.setMailAccount('a b');
		await mailApi.getMailboxes();
		expect(h.get).toHaveBeenLastCalledWith('/mailboxes?account=a%20b');
	});

	// Every remaining call, own account and shared, so a new endpoint added without scoped() shows
	// up here as the odd one out.
	const scopedCalls: [string, () => Promise<unknown>, 'get' | 'post' | 'put' | 'del', string][] = [
		['getEmailSource', () => mailApi.getEmailSource('e/1'), 'get', '/emails/e%2F1/source'],
		['getThread', () => mailApi.getThread('t 1'), 'get', '/threads/t%201'],
		['getIdentities', () => mailApi.getIdentities(), 'get', '/identities'],
		['createDraft', () => mailApi.createDraft({} as never), 'post', '/emails'],
		['sendUnified', () => mailApi.sendUnified({} as never), 'post', '/emails/send-unified'],
		['emptyMailTrash', () => mailApi.emptyMailTrash(), 'del', '/emails/trash'],
		[
			'batchDeleteEmails',
			() => mailApi.batchDeleteEmails({} as never),
			'post',
			'/emails/batch/delete'
		],
		[
			'batchMarkReadEmails',
			() => mailApi.batchMarkReadEmails({} as never),
			'post',
			'/emails/batch/mark-read'
		],
		[
			'batchMarkUnreadEmails',
			() => mailApi.batchMarkUnreadEmails({} as never),
			'post',
			'/emails/batch/mark-unread'
		],
		[
			'batchMoveThreads',
			() => mailApi.batchMoveThreads({} as never),
			'post',
			'/threads/batch/move'
		],
		[
			'batchDeleteThreads',
			() => mailApi.batchDeleteThreads({} as never),
			'post',
			'/threads/batch/delete'
		],
		[
			'batchMarkReadThreads',
			() => mailApi.batchMarkReadThreads({} as never),
			'post',
			'/threads/batch/mark-read'
		],
		[
			'batchMarkUnreadThreads',
			() => mailApi.batchMarkUnreadThreads({} as never),
			'post',
			'/threads/batch/mark-unread'
		],
		['updateMailbox', () => mailApi.updateMailbox('mb/1', {}), 'put', '/mailboxes/mb%2F1'],
		['deleteMailbox', () => mailApi.deleteMailbox('mb/1'), 'del', '/mailboxes/mb%2F1']
	];

	it.each(scopedCalls)(
		'%s goes to its endpoint, scoped to the selected account',
		async (_name, call, method, path) => {
			const fn = h[method];
			await call();
			expect(fn.mock.calls.at(-1)![0]).toBe(path);

			mailApi.setMailAccount('res-1');
			await call();
			expect(fn.mock.calls.at(-1)![0]).toBe(
				`${path}${path.includes('?') ? '&' : '?'}account=res-1`
			);
		}
	);

	it('queries a mailbox page with position and limit, or the whole account without a mailbox', async () => {
		await mailApi.queryEmails(undefined, 100, 25);
		expect(h.get).toHaveBeenLastCalledWith('/emails?position=100&limit=25');
		await mailApi.queryEmails();
		expect(h.get).toHaveBeenLastCalledWith('/emails?position=0&limit=50');
		await mailApi.queryAllEmailsForIndex(null);
		expect(h.get).toHaveBeenLastCalledWith('/search/emails?position=0&limit=50');
	});
});

describe('attachment upload', () => {
	const file = () => new File(['hello'], 'hello.txt', { type: 'text/plain' });

	it('uploads the file as multipart form data to the selected account', async () => {
		h.authFetch.mockResolvedValueOnce(
			new Response(JSON.stringify({ blobId: 'b1', size: 5 }), { status: 200 })
		);
		mailApi.setMailAccount('res-1');

		expect(await mailApi.uploadAttachment(file())).toEqual({ blobId: 'b1', size: 5 });

		const [url, init] = h.authFetch.mock.calls.at(-1)!;
		expect(url).toBe('/api/emails/attachments/upload?account=res-1');
		expect(init.method).toBe('POST');
		expect((init.body as FormData).get('file')).toBeInstanceOf(File);
	});

	it('shows the server’s reason for a refused upload, else the HTTP status', async () => {
		h.authFetch.mockResolvedValueOnce(
			new Response(JSON.stringify({ error: 'file too large' }), { status: 413 })
		);
		await expect(mailApi.uploadAttachment(file())).rejects.toThrow('file too large');

		h.authFetch.mockResolvedValueOnce(new Response('<html>bad gateway</html>', { status: 502 }));
		await expect(mailApi.uploadAttachment(file())).rejects.toThrow('HTTP 502');

		h.authFetch.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 500 }));
		await expect(mailApi.uploadAttachment(file())).rejects.toThrow('HTTP 500');
	});
});

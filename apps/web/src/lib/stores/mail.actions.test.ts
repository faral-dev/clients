import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import type { Email, Mailbox, MailDeltaMessage } from '$lib/api/types.js';

// The mail store against a small in-memory mail server.
//
// Every `$lib/api/mail.js` call is served by `h.srv`, which behaves like the backend where it
// matters to the store: the per-mailbox list is collapsed to one row per thread (newest first,
// with `threadCounts`), moving a message replaces its mailboxIds, deleting from Trash or Drafts
// destroys it, and batch calls report what they did. That lets these tests assert what the user
// sees (list, selection, unread state, what survives a refresh) after each action, instead of
// asserting that a mock was called.

vi.mock('$app/env', () => ({ browser: true }));

Object.defineProperty(globalThis, 'window', {
	writable: true,
	value: { __CONFIG__: {}, addEventListener() {}, removeEventListener() {}, location: { href: '' } }
});

const storage = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
	writable: true,
	value: {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => storage.set(k, v),
		removeItem: (k: string) => storage.delete(k),
		clear: () => storage.clear()
	}
});

const h = vi.hoisted(() => {
	const API_NAMES = [
		'getMailAccount',
		'getMailboxes',
		'queryEmails',
		'queryAllEmailsForIndex',
		'getEmailIndexCount',
		'getEmail',
		'getEmailInAccount',
		'getEmailSource',
		'getThread',
		'getIdentities',
		'createDraft',
		'sendEmail',
		'sendUnified',
		'uploadAttachment',
		'updateEmail',
		'deleteEmail',
		'batchMoveEmails',
		'batchDeleteEmails',
		'batchMarkReadEmails',
		'batchMarkUnreadEmails',
		'batchMoveThreads',
		'batchDeleteThreads',
		'batchMarkReadThreads',
		'batchMarkUnreadThreads',
		'createMailbox',
		'updateMailbox',
		'deleteMailbox'
	] as const;

	type Rec = Record<string, unknown>;
	interface FakeEmail {
		id: string;
		threadId: string;
		mailboxIds: Record<string, boolean>;
		keywords: Record<string, boolean>;
		receivedAt: string;
		subject: string;
		from: { name: string; email: string }[];
		[k: string]: unknown;
	}

	const srv = {
		mailboxes: [] as Rec[],
		emails: new Map<string, FakeEmail>(),
		account: null as string | null,
		identities: [] as Rec[]
	};

	const clone = <T>(x: T): T => structuredClone(x);
	const byNewest = (a: FakeEmail, b: FakeEmail) =>
		Date.parse(b.receivedAt) - Date.parse(a.receivedAt);
	const inMailbox = (mb: string) =>
		[...srv.emails.values()].filter((e) => e.mailboxIds[mb]).sort(byNewest);
	const roleId = (role: string) =>
		srv.mailboxes.find((m) => m.role === role)?.id as string | undefined;
	const threadEmailsIn = (threadIds: string[], mb: string) =>
		[...srv.emails.values()]
			.filter((e) => threadIds.includes(e.threadId) && e.mailboxIds[mb])
			.map((e) => e.id);

	function destroyOrTrash(ids: string[]) {
		const trash = roleId('trash');
		const drafts = roleId('drafts');
		const movedToTrash: string[] = [];
		const destroyed: string[] = [];
		const failed: Record<string, string> = {};
		for (const id of ids) {
			const e = srv.emails.get(id);
			if (!e) {
				failed[id] = 'notFound';
				continue;
			}
			if ((trash && e.mailboxIds[trash]) || (drafts && e.mailboxIds[drafts]) || !trash) {
				srv.emails.delete(id);
				destroyed.push(id);
			} else {
				e.mailboxIds = { [trash]: true };
				movedToTrash.push(id);
			}
		}
		return { movedToTrash, destroyed, failed };
	}

	function setKeyword(ids: string[], kw: string, on: boolean) {
		const updated: string[] = [];
		const failed: Record<string, string> = {};
		for (const id of ids) {
			const e = srv.emails.get(id);
			if (!e) {
				failed[id] = 'notFound';
				continue;
			}
			const next = { ...e.keywords };
			if (on) next[kw] = true;
			else delete next[kw];
			e.keywords = next;
			updated.push(id);
		}
		return { updated, failed };
	}

	function move(ids: string[], target: string) {
		const updated: string[] = [];
		const failed: Record<string, string> = {};
		for (const id of ids) {
			const e = srv.emails.get(id);
			if (!e) {
				failed[id] = 'notFound';
				continue;
			}
			e.mailboxIds = { [target]: true };
			updated.push(id);
		}
		return { updated, failed };
	}

	function impl(): Record<string, (...a: any[]) => any> {
		return {
			getMailAccount: () => srv.account,
			getMailboxes: async () =>
				srv.mailboxes.map((mb) => {
					const list = inMailbox(mb.id as string);
					return {
						...mb,
						totalEmails: list.length,
						unreadEmails: list.filter((e) => !e.keywords.$seen).length
					};
				}),
			// Collapsed-thread list, newest first, total 0 like the real per-mailbox query.
			queryEmails: async (mb: string, position = 0, limit = 50) => {
				const counts: Record<string, number> = {};
				const rows: FakeEmail[] = [];
				for (const e of inMailbox(mb)) {
					counts[e.threadId] = (counts[e.threadId] ?? 0) + 1;
					if (counts[e.threadId] === 1) rows.push(e);
				}
				const page = rows.slice(position, position + limit);
				const threadCounts: Record<string, number> = {};
				for (const e of page) threadCounts[e.threadId] = counts[e.threadId];
				return { emails: page.map(clone), total: 0, position, threadCounts };
			},
			queryAllEmailsForIndex: async () => ({ emails: [], total: 0, position: 0 }),
			getEmailIndexCount: async () => ({ total: srv.emails.size }),
			getEmail: async (id: string) => {
				const e = srv.emails.get(id);
				if (!e) throw new Error('not found');
				return clone(e);
			},
			getEmailInAccount: async (_account: string | null, id: string) => {
				const e = srv.emails.get(id);
				if (!e) throw new Error('not found');
				return clone(e);
			},
			getEmailSource: async (id: string) => ({ headers: [], raw: `source of ${id}` }),
			getThread: async (tid: string) => {
				const list = [...srv.emails.values()]
					.filter((e) => e.threadId === tid)
					.sort(byNewest)
					.reverse();
				if (!list.length) throw new Error('thread not found');
				return { thread: { id: tid, emailIds: list.map((e) => e.id) }, emails: list.map(clone) };
			},
			getIdentities: async () => clone(srv.identities),
			createDraft: async () => ({ id: 'draft-new', blobId: 'b', size: 1 }),
			sendEmail: async () => ({ emailId: 'sent-1', submissionId: 'sub-1' }),
			sendUnified: async () => ({ emailId: 'sent-2', submissionId: 'sub-2' }),
			uploadAttachment: async () => ({ blobId: 'blob-1', size: 3, type: 'text/plain' }),
			updateEmail: async (
				id: string,
				req: { mailboxIds?: Record<string, boolean>; keywords?: Record<string, boolean> }
			) => {
				const e = srv.emails.get(id);
				if (!e) throw new Error('not found');
				if (req.mailboxIds) e.mailboxIds = { ...req.mailboxIds };
				if (req.keywords) e.keywords = { ...req.keywords };
				return { status: 'ok' };
			},
			deleteEmail: async (id: string) => {
				if (!srv.emails.delete(id)) throw new Error('not found');
				return { status: 'ok' };
			},
			batchMoveEmails: async (req: { emailIds: string[]; mailboxId: string }) =>
				move(req.emailIds, req.mailboxId),
			batchDeleteEmails: async (req: { emailIds: string[] }) => destroyOrTrash(req.emailIds),
			batchMarkReadEmails: async (req: { emailIds: string[] }) =>
				setKeyword(req.emailIds, '$seen', true),
			batchMarkUnreadEmails: async (req: { emailIds: string[] }) =>
				setKeyword(req.emailIds, '$seen', false),
			batchMoveThreads: async (req: {
				threadIds: string[];
				mailboxId: string;
				targetMailboxId: string;
			}) => move(threadEmailsIn(req.threadIds, req.mailboxId), req.targetMailboxId),
			batchDeleteThreads: async (req: { threadIds: string[]; mailboxId: string }) =>
				destroyOrTrash(threadEmailsIn(req.threadIds, req.mailboxId)),
			batchMarkReadThreads: async (req: { threadIds: string[]; mailboxId: string }) =>
				setKeyword(threadEmailsIn(req.threadIds, req.mailboxId), '$seen', true),
			batchMarkUnreadThreads: async (req: { threadIds: string[]; mailboxId: string }) =>
				setKeyword(threadEmailsIn(req.threadIds, req.mailboxId), '$seen', false),
			createMailbox: async (req: { name: string; parentId: string | null }) => {
				const id = `mb-${req.name.toLowerCase()}`;
				srv.mailboxes.push({ id, name: req.name, parentId: req.parentId, role: null });
				return { id };
			},
			updateMailbox: async (id: string, req: Rec) => {
				const mb = srv.mailboxes.find((m) => m.id === id);
				if (!mb) throw new Error('not found');
				Object.assign(mb, req);
				return { status: 'ok' };
			},
			deleteMailbox: async (id: string) => {
				srv.mailboxes = srv.mailboxes.filter((m) => m.id !== id);
				return { status: 'ok' };
			}
		};
	}

	const api: Record<string, Mock> = {};
	function resetApi() {
		for (const [name, fn] of Object.entries(impl())) api[name] = vi.fn(fn);
	}
	resetApi();

	return {
		API_NAMES,
		srv,
		api,
		resetApi,
		expanded: new Set<string>(),
		user: { email: 'me@faral.test' } as { email: string } | null,
		reconnect: null as null | (() => Promise<void> | void),
		hits: [] as { id: string }[],
		searchState: { ready: false, indexing: false, error: null as string | null },
		toast: { undo: vi.fn(), error: vi.fn(), success: vi.fn(), show: vi.fn() },
		ui: {
			clearThreadSelection: vi.fn((..._a: unknown[]) => {}),
			clearExpandedThreads: vi.fn((..._a: unknown[]) => {})
		},
		search: {
			search: vi.fn(),
			indexDocs: vi.fn(),
			removeDocs: vi.fn(),
			initMailIndex: vi.fn(async (..._a: unknown[]) => {}),
			rebuildMailIndex: vi.fn(async (..._a: unknown[]) => {}),
			setActiveMailIndex: vi.fn((..._a: unknown[]) => {}),
			hasMailIndex: vi.fn((..._a: unknown[]) => true),
			destroy: vi.fn()
		}
	};
});

vi.mock('$lib/api/mail.js', () =>
	Object.fromEntries(
		h.API_NAMES.map((name) => [name, (...args: unknown[]) => h.api[name](...args)])
	)
);
vi.mock('$lib/stores/realtime.svelte.js', () => ({
	realtime: {
		onReconnect: (cb: () => Promise<void>) => {
			h.reconnect = cb;
		},
		connected: true
	}
}));
vi.mock('$lib/stores/ui.svelte.js', () => ({
	ui: {
		clearThreadSelection: (...a: unknown[]) => h.ui.clearThreadSelection(...a),
		clearExpandedThreads: (...a: unknown[]) => h.ui.clearExpandedThreads(...a),
		isThreadExpanded: (id: string) => h.expanded.has(id)
	}
}));
vi.mock('$lib/stores/auth.svelte.js', () => ({
	auth: {
		get user() {
			return h.user;
		}
	}
}));
vi.mock('$lib/stores/toast.svelte.js', () => ({ toast: h.toast }));
vi.mock('$lib/search/orchestrator.js', () => ({
	get searchState() {
		return h.searchState;
	},
	search: async (index: string, q: string) => {
		h.search.search(q, index);
		return h.hits;
	},
	indexDocs: (...a: unknown[]) => h.search.indexDocs(...a),
	removeDocs: (...a: unknown[]) => h.search.removeDocs(...a),
	// Mail goes through the entry API; the spies see the documents it indexes.
	indexMailEntries: (index: string, entries: { doc: unknown }[]) =>
		h.search.indexDocs(
			index,
			entries.map((e) => e.doc)
		),
	removeMail: (...a: unknown[]) => h.search.removeDocs(...a),
	initMailIndex: (...a: unknown[]) => h.search.initMailIndex(...a),
	rebuildMailIndex: (...a: unknown[]) => h.search.rebuildMailIndex(...a),
	setActiveMailIndex: (...a: unknown[]) => h.search.setActiveMailIndex(...a),
	hasMailIndex: (...a: unknown[]) => h.search.hasMailIndex(...a),
	destroy: () => h.search.destroy()
}));
vi.mock('$lib/stores/accounts.svelte.js', () => ({
	mailSourceFor: (account: string | null) => ({ account, keys: async () => [] })
}));
vi.mock('$lib/search/extract.js', () => ({
	emailToSearchEntry: async (e: Email) => ({ doc: { id: e.id, subject: e.subject }, body: 'plain' })
}));

// --- fixtures ---------------------------------------------------------------------------------

const ME = { name: 'Me', email: 'me@faral.test' };
const ALICE = { name: 'Alice', email: 'alice@example.com' };
const BOB = { name: 'Bob', email: 'bob@example.com' };

const MAILBOXES: Partial<Mailbox>[] = [
	{ id: 'mb-inbox', name: 'Inbox', role: 'inbox', parentId: null },
	{ id: 'mb-drafts', name: 'Drafts', role: 'drafts', parentId: null },
	{ id: 'mb-sent', name: 'Sent', role: 'sent', parentId: null },
	{ id: 'mb-trash', name: 'Trash', role: 'trash', parentId: null },
	{ id: 'mb-archive', name: 'Archive', role: 'archive', parentId: null },
	{ id: 'mb-junk', name: 'Junk', role: 'junk', parentId: null },
	{ id: 'mb-work', name: 'Work', role: null, parentId: null }
];

let clock = Date.parse('2026-05-01T08:00:00Z');
function addEmail(over: Partial<Email> & { id: string }): Email {
	clock += 60_000;
	const email = {
		threadId: `t-${over.id}`,
		mailboxIds: { 'mb-inbox': true },
		keywords: {},
		receivedAt: new Date(clock).toISOString(),
		subject: `Subject ${over.id}`,
		from: [ALICE],
		to: [ME],
		cc: [],
		preview: '',
		...over
	} as Email;
	h.srv.emails.set(email.id, structuredClone(email) as never);
	return email;
}

function delta(over: Partial<MailDeltaMessage>): MailDeltaMessage {
	return {
		type: 'mail.delta',
		eventId: `evt-${Math.random().toString(36).slice(2)}`,
		eventType: 'mail.updated',
		occurredAt: new Date().toISOString(),
		...over
	};
}

type MailStore = (typeof import('./mail.svelte.js'))['mail'];

async function importStore(): Promise<MailStore> {
	vi.resetModules();
	const mod = await import('./mail.svelte.js');
	return mod.mail;
}

/** Mount sequence of the mail route: mailboxes, then the selected mailbox's list. */
async function mount(): Promise<MailStore> {
	const mail = await importStore();
	await mail.loadMailboxes();
	await mail.loadEmails();
	await settle();
	return mail;
}

/** Let fire-and-forget work (`void this.loadMailboxes…`, queued deltas) finish. */
async function settle() {
	for (let i = 0; i < 20; i++) await Promise.resolve();
	await new Promise((r) => setTimeout(r, 0));
	for (let i = 0; i < 20; i++) await Promise.resolve();
}

const ids = (list: { id: string }[]) => list.map((e) => e.id);

beforeEach(() => {
	storage.clear();
	h.srv.mailboxes = structuredClone(MAILBOXES) as never;
	h.srv.emails.clear();
	h.srv.account = null;
	h.srv.identities = [{ id: 'id-1', name: 'Me', email: ME.email }];
	h.resetApi();
	h.expanded.clear();
	h.user = { email: ME.email };
	h.hits = [];
	h.searchState.ready = false;
	h.searchState.indexing = false;
	h.searchState.error = null;
	vi.clearAllMocks();
	h.search.hasMailIndex.mockImplementation(() => true);
});

afterEach(() => {
	vi.useRealTimers();
});

// --- mount, refresh persistence ---------------------------------------------------------------

describe('mail store — mount and refresh persistence', () => {
	it('opens the inbox on first visit and lists one row per thread, newest first', async () => {
		addEmail({ id: 'a1', threadId: 't-a' });
		addEmail({ id: 'b1' });
		addEmail({ id: 'a2', threadId: 't-a' });
		addEmail({ id: 'w1', mailboxIds: { 'mb-work': true } });

		const mail = await mount();

		expect(mail.selectedMailboxId).toBe('mb-inbox');
		expect(storage.get('faral:mailboxId')).toBeUndefined(); // nothing chosen yet, nothing saved
		expect(ids(mail.emails)).toEqual(['a2', 'b1']);
		const groups = mail.threadedEmails;
		expect(groups.map((g) => g.threadId)).toEqual(['t-a', 't-b1']);
		expect(groups[0].messageCount).toBe(2); // from the server's thread count, not the 1 row loaded
		expect(mail.mailboxes.find((m) => m.id === 'mb-inbox')?.unreadEmails).toBe(3);
	});

	it('returns to the folder that was open before a refresh', async () => {
		addEmail({ id: 'w1', mailboxIds: { 'mb-work': true } });
		storage.set('faral:mailboxId', 'mb-work');

		const mail = await mount();

		expect(mail.selectedMailboxId).toBe('mb-work');
		expect(ids(mail.emails)).toEqual(['w1']);
	});

	it('falls back to the inbox when the saved folder no longer exists', async () => {
		addEmail({ id: 'i1' });
		storage.set('faral:mailboxId', 'mb-deleted');

		const mail = await mount();

		expect(mail.selectedMailboxId).toBe('mb-inbox');
		expect(ids(mail.emails)).toEqual(['i1']);
	});

	it('ignores a corrupt saved scroll depth instead of fetching a huge list', async () => {
		for (let i = 0; i < 60; i++) addEmail({ id: `m${i}` });
		storage.set('faral:mailboxId', 'mb-inbox');
		storage.set('faral:mailLoadedCount', 'not-a-number');

		const mail = await mount();

		expect(mail.emails).toHaveLength(50);
		expect(h.api.queryEmails).toHaveBeenCalledTimes(1);
	});

	it('caps a restored scroll depth at 300 rows', async () => {
		for (let i = 0; i < 400; i++) addEmail({ id: `m${i}` });
		storage.set('faral:mailboxId', 'mb-inbox');
		storage.set('faral:mailLoadedCount', '100000');

		const mail = await mount();

		expect(mail.emails).toHaveLength(300);
	});

	it('reopens the thread that was open before a refresh', async () => {
		addEmail({ id: 'a1', threadId: 't-a', keywords: { $seen: true } });
		addEmail({ id: 'a2', threadId: 't-a', keywords: { $seen: true } });
		const mail = await mount();
		await mail.selectThread('t-a');
		expect(storage.get('faral:threadId')).toBe('t-a');
		expect(storage.get('faral:emailId')).toBe('a2');

		const reloaded = await mount();
		await reloaded.restoreSelection();

		expect(reloaded.selectedThread?.thread.id).toBe('t-a');
		expect(reloaded.selectedEmail?.id).toBe('a2'); // the latest message is the active one
	});

	it('falls back to the saved message when the saved thread is gone', async () => {
		addEmail({ id: 'b1', threadId: 't-b', keywords: { $seen: true } });
		storage.set('faral:threadId', 't-gone');
		storage.set('faral:emailId', 'b1');

		const mail = await mount();
		await mail.restoreSelection();

		expect(mail.selectedEmail?.id).toBe('b1');
		expect(mail.selectedThread?.thread.id).toBe('t-b');
		expect(storage.get('faral:threadId')).toBe('t-b'); // replaced by the thread actually shown
	});

	it('forgets a saved selection that no longer exists', async () => {
		storage.set('faral:threadId', 't-gone');
		storage.set('faral:emailId', 'e-gone');

		const mail = await mount();
		await mail.restoreSelection();

		expect(mail.selectedEmail).toBeNull();
		expect(storage.has('faral:threadId')).toBe(false);
		expect(storage.has('faral:emailId')).toBe(false);
	});

	it('clearSelection closes the reader and forgets it across a refresh', async () => {
		addEmail({ id: 'a1', keywords: { $seen: true } });
		const mail = await mount();
		await mail.selectEmail('a1');
		expect(storage.get('faral:emailId')).toBe('a1');

		mail.clearSelection();

		expect(mail.selectedEmail).toBeNull();
		expect(mail.selectedThread).toBeNull();
		expect(storage.has('faral:emailId')).toBe(false);
		expect(storage.has('faral:threadId')).toBe(false);
	});

	it('switching folders saves the folder and drops the open message', async () => {
		addEmail({ id: 'a1', keywords: { $seen: true } });
		addEmail({ id: 'w1', mailboxIds: { 'mb-work': true } });
		const mail = await mount();
		await mail.selectEmail('a1');

		await mail.selectMailbox('mb-work');

		expect(mail.selectedEmail).toBeNull();
		expect(ids(mail.emails)).toEqual(['w1']);
		expect(storage.get('faral:mailboxId')).toBe('mb-work');
		expect(storage.has('faral:emailId')).toBe(false);
		expect(h.ui.clearThreadSelection).toHaveBeenCalled();
		expect(h.ui.clearExpandedThreads).toHaveBeenCalled();
	});

	it('switching account wipes the previous account’s state and opens the new inbox', async () => {
		addEmail({ id: 'own-1', keywords: { $seen: true } });
		const mail = await mount();
		await mail.selectMailbox('mb-work');
		await mail.selectEmail('own-1');
		await mail.search('anything');

		// The picker points the API at the shared mailbox, which has its own folders and mail.
		h.srv.account = 'res-shared';
		h.srv.mailboxes = [{ id: 'sh-inbox', name: 'Inbox', role: 'inbox', parentId: null }] as never;
		h.srv.emails.clear();
		addEmail({ id: 'sh-1', mailboxIds: { 'sh-inbox': true } });

		await mail.switchAccount();

		expect(mail.selectedMailboxId).toBe('sh-inbox');
		expect(ids(mail.emails)).toEqual(['sh-1']);
		expect(mail.selectedEmail).toBeNull();
		expect(mail.searchQuery).toBe('');
		expect(storage.has('faral:emailId')).toBe(false);
		expect(storage.has('faral:mailboxId')).toBe(false);
		expect(mail.identities).toEqual([{ id: 'id-1', name: 'Me', email: ME.email }]);
	});

	it('loads identities, and treats a failure as having none', async () => {
		const mail = await importStore();
		await mail.loadIdentities();
		expect(mail.identities).toHaveLength(1);

		h.api.getIdentities.mockRejectedValueOnce(new Error('boom'));
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		await mail.loadIdentities();
		expect(mail.identities).toEqual([]);
	});

	it('does nothing when asked to load emails before a folder is chosen', async () => {
		const mail = await importStore();
		await mail.loadEmails();
		expect(h.api.queryEmails).not.toHaveBeenCalled();
	});

	it('shows the spinner only for a non-silent load', async () => {
		addEmail({ id: 'a1' });
		const mail = await mount();
		let release!: () => void;
		h.api.queryEmails.mockImplementationOnce(
			() => new Promise((r) => (release = () => r({ emails: [], total: 0, position: 0 })))
		);
		const loading = mail.loadEmails();
		expect(mail.emailsLoading).toBe(true);
		release();
		await loading;
		expect(mail.emailsLoading).toBe(false);
	});
});

// --- threading ---------------------------------------------------------------------------------

describe('mail store — thread grouping', () => {
	it('puts flagged threads first, then the newest; shows the latest message from someone else', async () => {
		addEmail({ id: 'old-flagged', keywords: { $flagged: true, $seen: true } });
		addEmail({ id: 'x1', threadId: 't-x', from: [BOB], keywords: { $seen: true } });
		addEmail({ id: 'x2', threadId: 't-x', from: [ME], keywords: { $seen: true } });
		addEmail({ id: 'newest' });
		const mail = await mount();
		// The thread is opened, so both of its messages (both in the inbox) are known.
		await mail.selectThread('t-x');

		const groups = mail.threadedEmails;

		expect(groups.map((g) => g.threadId)).toEqual(['t-old-flagged', 't-newest', 't-x']);
		expect(groups[0].hasFlagged).toBe(true);
		expect(groups[1].hasUnread).toBe(true);
		const x = groups[2];
		expect(ids(x.emails)).toEqual(['x2', 'x1']); // newest first
		expect(x.latestEmail.id).toBe('x1'); // my own reply is not what the row previews
		expect(x.hasUnread).toBe(false);
	});

	it('an open thread only contributes messages that are in the folder on screen', async () => {
		addEmail({ id: 'q1', threadId: 't-q', keywords: { $seen: true } });
		addEmail({
			id: 'q-sent',
			threadId: 't-q',
			from: [ME],
			mailboxIds: { 'mb-sent': true },
			keywords: { $seen: true }
		});
		addEmail({ id: 'q2', threadId: 't-q', keywords: { $seen: true } });
		const mail = await mount();
		expect(ids(mail.threadedEmails[0].emails)).toEqual(['q2']); // collapsed list: one row

		await mail.selectThread('t-q');

		expect(ids(mail.threadedEmails[0].emails)).toEqual(['q2', 'q1']); // the reply in Sent stays out
	});

	it('an expanded thread shows all its inbox messages, and collapses when the UI collapses it', async () => {
		addEmail({ id: 'e1', threadId: 't-e', keywords: { $seen: true } });
		addEmail({ id: 'e2', threadId: 't-e', keywords: { $seen: true } });
		const mail = await mount();

		expect(await mail.ensureExpandedThreadOverlay('t-e')).toBe(true);
		expect(await mail.ensureExpandedThreadOverlay('t-e')).toBe(true); // cached
		expect(h.api.getThread).toHaveBeenCalledTimes(1);

		expect(mail.threadedEmails[0].emails).toHaveLength(1); // UI has not expanded it
		h.expanded.add('t-e');
		expect(ids(mail.threadedEmails[0].emails)).toEqual(['e2', 'e1']);

		mail.clearExpandedThreadOverlay('t-e');
		expect(mail.threadedEmails[0].emails).toHaveLength(1);
	});

	it('reports failure to expand a thread that cannot be loaded', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const mail = await mount();
		expect(await mail.ensureExpandedThreadOverlay('t-missing')).toBe(false);
		h.api.getThread.mockResolvedValueOnce({ thread: { id: 't-empty', emailIds: [] }, emails: [] });
		expect(await mail.ensureExpandedThreadOverlay('t-empty')).toBe(false);
	});

	it('groups search results by thread as well', async () => {
		addEmail({ id: 's1', threadId: 't-s', subject: 'invoice' });
		addEmail({ id: 's2', threadId: 't-s', subject: 'Re: invoice' });
		const mail = await mount();
		h.hits = [{ id: 's1' }, { id: 's2' }];
		await mail.search('invoice');
		expect(mail.threadedSearchResults).toHaveLength(1);
		expect(mail.threadedSearchResults[0].messageCount).toBe(2);
	});

	it('lists the loaded message ids of selected threads', async () => {
		addEmail({ id: 'g1', threadId: 't-g' });
		addEmail({ id: 'h1', threadId: 't-h' });
		const mail = await mount();
		expect(mail.getEmailIdsForThreads(['t-g'])).toEqual(['g1']);
		expect(mail.getEmailIdsForThreads(['t-nope'])).toEqual([]);
		expect(mail.currentMailboxEmailIds).toEqual(new Set(['g1', 'h1']));
	});

	it('resolves every message of selected threads in this folder, falling back to what is loaded', async () => {
		addEmail({ id: 'k1', threadId: 't-k' });
		addEmail({ id: 'k-sent', threadId: 't-k', mailboxIds: { 'mb-sent': true } });
		addEmail({ id: 'k2', threadId: 't-k' });
		addEmail({ id: 'l1', threadId: 't-l' });
		const mail = await mount();

		const all = await mail.getAllEmailIdsForThreads(['t-k']);
		expect(all.sort()).toEqual(['k1', 'k2']); // the copy in Sent is not touched by an inbox action

		h.api.getThread.mockRejectedValueOnce(new Error('offline'));
		expect(await mail.getAllEmailIdsForThreads(['t-l'])).toEqual(['l1']);
		expect(await mail.getAllEmailIdsForThreads([])).toEqual([]);
	});
});

// --- selection ----------------------------------------------------------------------------------

describe('mail store — selection and read state', () => {
	it('refuses a Stalwart-internal id instead of asking the API for it', async () => {
		const mail = await mount();
		await expect(mail.selectEmail('abc@internal')).rejects.toThrow(/internal/);
		expect(h.api.getEmail).not.toHaveBeenCalled();
	});

	it('opening a message from another folder (e.g. from search) moves the view to that folder', async () => {
		addEmail({ id: 'w1', mailboxIds: { 'mb-work': true }, keywords: { $seen: true } });
		const mail = await mount();

		await mail.selectEmail('w1');
		await settle();

		expect(mail.selectedMailboxId).toBe('mb-work');
		expect(storage.get('faral:mailboxId')).toBe('mb-work');
		expect(ids(mail.emails)).toEqual(['w1']);
	});

	it('opening a thread marks its unread messages in this folder read, keeping their flags', async () => {
		addEmail({ id: 'r1', threadId: 't-r', keywords: { $flagged: true } });
		addEmail({ id: 'r-draft', threadId: 't-r', keywords: { $draft: true } });
		addEmail({ id: 'r-other', threadId: 't-r', mailboxIds: { 'mb-work': true } });
		addEmail({ id: 'r2', threadId: 't-r', keywords: { $seen: true } });
		const mail = await mount();

		await mail.selectThread('t-r');
		await settle();

		expect(h.srv.emails.get('r1')!.keywords).toEqual({ $flagged: true, $seen: true });
		expect(h.srv.emails.get('r-draft')!.keywords.$seen).toBeUndefined();
		expect(h.srv.emails.get('r-other')!.keywords.$seen).toBeUndefined();
		expect(mail.selectedThread!.emails.find((e) => e.id === 'r1')!.keywords.$seen).toBe(true);
		// Unread counters are refreshed from the server.
		expect(mail.mailboxes.find((m) => m.id === 'mb-inbox')?.unreadEmails).toBe(1); // only the draft
	});

	it('opening a message inside a thread hides the later replies (cutoff at that message)', async () => {
		const first = addEmail({ id: 'c1', threadId: 't-c', keywords: { $seen: true } });
		addEmail({ id: 'c2', threadId: 't-c', keywords: { $seen: true } });
		const mail = await mount();

		await mail.selectEmailInThread('c1', 't-c');
		expect(mail.selectedEmail?.id).toBe('c1');
		expect(mail.threadViewCutoffTime).toBe(Date.parse(first.receivedAt));
		expect(storage.get('faral:emailId')).toBe('c1');

		await mail.selectEmailInThread('c-gone', 't-c');
		expect(mail.selectedEmail?.id).toBe('c2'); // falls back to the latest
		expect(mail.threadViewCutoffTime).toBeNull();
	});

	it('jumps to the inbox and opens the newest unread message', async () => {
		addEmail({ id: 'u-old' });
		addEmail({ id: 'seen-new', keywords: { $seen: true } });
		addEmail({ id: 'w1', mailboxIds: { 'mb-work': true } });
		const mail = await mount();
		await mail.selectMailbox('mb-work');

		await mail.refreshAndSelectNewest();

		expect(mail.selectedMailboxId).toBe('mb-inbox');
		expect(mail.selectedEmail?.id).toBe('u-old');
	});

	it('markRead keeps the other keywords and refreshes the unread counter', async () => {
		addEmail({ id: 'm1', keywords: { $flagged: true } });
		const mail = await mount();

		await mail.markRead('m1');
		await settle();

		expect(h.srv.emails.get('m1')!.keywords).toEqual({ $flagged: true, $seen: true });
		expect(mail.emails[0].keywords).toEqual({ $flagged: true, $seen: true });
		expect(mail.mailboxes.find((m) => m.id === 'mb-inbox')?.unreadEmails).toBe(0);
	});

	it('markUnread clears only $seen, on the list and the open message', async () => {
		addEmail({ id: 'm1', keywords: { $seen: true, $flagged: true } });
		const mail = await mount();
		await mail.selectEmail('m1');

		await mail.markUnread('m1');

		expect(h.srv.emails.get('m1')!.keywords).toEqual({ $flagged: true });
		expect(mail.emails[0].keywords).toEqual({ $flagged: true });
		expect(mail.selectedEmail!.keywords).toEqual({ $flagged: true });
		expect(mail.selectedThread!.emails[0].keywords).toEqual({ $flagged: true });
	});

	it('markUnread of a message the store does not know is a no-op', async () => {
		const mail = await mount();
		await mail.markUnread('unknown');
		expect(h.api.updateEmail).not.toHaveBeenCalled();
	});

	it('toggleStar flags and unflags, everywhere the message is shown', async () => {
		addEmail({ id: 's1', keywords: { $seen: true } });
		const mail = await mount();
		await mail.selectEmail('s1');

		await mail.toggleStar('s1');
		expect(h.srv.emails.get('s1')!.keywords).toEqual({ $seen: true, $flagged: true });
		expect(mail.emails[0].keywords.$flagged).toBe(true);
		expect(mail.selectedEmail!.keywords.$flagged).toBe(true);
		expect(mail.selectedThread!.emails[0].keywords.$flagged).toBe(true);

		await mail.toggleStar('s1');
		expect(h.srv.emails.get('s1')!.keywords).toEqual({ $seen: true });
		expect(mail.emails[0].keywords.$flagged).toBeUndefined();
	});

	it('a failed star leaves the message as it was', async () => {
		addEmail({ id: 's1', keywords: { $seen: true } });
		const mail = await mount();
		h.api.updateEmail.mockRejectedValueOnce(new Error('offline'));

		await expect(mail.toggleStar('s1')).rejects.toThrow('offline');

		expect(mail.emails[0].keywords).toEqual({ $seen: true });
	});

	// Regression: starring a message that is not in the list or the open thread used to take the
	// open message's keywords as its starting point, so it inherited (or lost) their $seen state.
	it('starring a message that is not loaded never copies the open message’s keywords onto it', async () => {
		addEmail({ id: 'open', keywords: { $seen: true, $answered: true } });
		addEmail({ id: 'elsewhere', mailboxIds: { 'mb-work': true }, keywords: {} });
		const mail = await mount();
		await mail.selectEmail('open');

		await mail.toggleStar('elsewhere');

		expect(h.srv.emails.get('elsewhere')!.keywords).toEqual({});
		expect(h.srv.emails.get('open')!.keywords).toEqual({ $seen: true, $answered: true });
	});
});

// --- delete, move, archive, spam ----------------------------------------------------------------

describe('mail store — delete, archive, spam', () => {
	it('delete moves to Trash, closes the reader, forgets it across a refresh, and offers undo', async () => {
		addEmail({ id: 'd1', threadId: 't-d', keywords: { $seen: true } });
		addEmail({ id: 'd2', threadId: 't-d', keywords: { $seen: true } });
		const mail = await mount();
		await mail.selectEmail('d2');
		expect(mail.threadedEmails[0].messageCount).toBe(2);

		await mail.deleteEmail('d2');

		expect(h.srv.emails.get('d2')!.mailboxIds).toEqual({ 'mb-trash': true });
		expect(mail.emails.find((e) => e.id === 'd2')).toBeUndefined();
		expect(mail.selectedEmail).toBeNull();
		expect(storage.has('faral:emailId')).toBe(false);
		expect(storage.has('faral:threadId')).toBe(false);
		expect(h.toast.undo).toHaveBeenCalledWith('Email moved to Trash', expect.any(Function));

		// Undo puts it back where it was and refreshes the list.
		const undo = h.toast.undo.mock.calls[0][1] as () => void;
		undo();
		await settle();
		expect(h.srv.emails.get('d2')!.mailboxIds).toEqual({ 'mb-inbox': true });
		expect(ids(mail.emails)).toContain('d2');
	});

	it('delete keeps the thread row’s message count accurate', async () => {
		addEmail({ id: 'd1', threadId: 't-d', keywords: { $seen: true } });
		addEmail({ id: 'd2', threadId: 't-d', keywords: { $seen: true } });
		addEmail({ id: 'z1', keywords: { $seen: true } });
		const mail = await mount();
		const before = mail.threadedEmails.find((g) => g.threadId === 't-d')!;
		expect(before.messageCount).toBe(2);

		await mail.deleteEmail('d2');

		// The visible row went with it; the count tracks what is left.
		expect(mail.threadedEmails.find((g) => g.threadId === 't-d')).toBeUndefined();
		expect(ids(mail.emails)).toEqual(['z1']);
	});

	it('a failed undo tells the user', async () => {
		addEmail({ id: 'd1' });
		const mail = await mount();
		await mail.deleteEmail('d1');
		h.api.updateEmail.mockRejectedValueOnce(new Error('offline'));

		(h.toast.undo.mock.calls[0][1] as () => void)();
		await settle();

		expect(h.toast.error).toHaveBeenCalledWith('Undo failed');
	});

	it('deleting a draft destroys it for good, without an undo', async () => {
		addEmail({ id: 'dr1', mailboxIds: { 'mb-drafts': true }, keywords: { $draft: true } });
		const mail = await mount();
		await mail.selectMailbox('mb-drafts');

		await mail.deleteEmail('dr1');

		expect(h.srv.emails.has('dr1')).toBe(false);
		expect(h.toast.undo).not.toHaveBeenCalled();
		expect(mail.emails).toHaveLength(0);
	});

	it('deleting from Trash destroys it for good', async () => {
		addEmail({ id: 't1', mailboxIds: { 'mb-trash': true } });
		const mail = await mount();
		await mail.selectMailbox('mb-trash');

		await mail.deleteEmail('t1');

		expect(h.srv.emails.has('t1')).toBe(false);
		expect(h.toast.undo).not.toHaveBeenCalled();
	});

	it('with no Trash folder, delete destroys the message', async () => {
		h.srv.mailboxes = h.srv.mailboxes.filter((m) => m.role !== 'trash');
		addEmail({ id: 'n1' });
		const mail = await mount();

		await mail.deleteEmail('n1');

		expect(h.srv.emails.has('n1')).toBe(false);
	});

	it('a failed delete leaves the list and the reader untouched', async () => {
		addEmail({ id: 'f1', keywords: { $seen: true } });
		const mail = await mount();
		await mail.selectEmail('f1');
		h.api.updateEmail.mockRejectedValueOnce(new Error('offline'));

		await expect(mail.deleteEmail('f1')).rejects.toThrow('offline');

		expect(ids(mail.emails)).toEqual(['f1']);
		expect(mail.selectedEmail?.id).toBe('f1');
		expect(storage.get('faral:emailId')).toBe('f1');
	});

	it('destroyEmail (draft discard) removes the message and closes it', async () => {
		addEmail({
			id: 'x1',
			mailboxIds: { 'mb-drafts': true },
			keywords: { $draft: true, $seen: true }
		});
		const mail = await mount();
		await mail.selectMailbox('mb-drafts');
		await mail.selectEmail('x1');

		await mail.destroyEmail('x1');

		expect(h.srv.emails.has('x1')).toBe(false);
		expect(mail.selectedEmail).toBeNull();
		expect(storage.has('faral:emailId')).toBe(false);
	});

	// Regression: archiving the open message left it saved as the selection, so a refresh
	// reopened it (and moved the view to Archive).
	it('archive moves the message out of the folder, closes it, and forgets it across a refresh', async () => {
		addEmail({ id: 'a1', threadId: 't-a', keywords: { $seen: true } });
		addEmail({ id: 'a2', threadId: 't-a', keywords: { $seen: true } });
		const mail = await mount();
		await mail.selectEmail('a2');

		await mail.archiveEmail('a2');

		expect(h.srv.emails.get('a2')!.mailboxIds).toEqual({ 'mb-archive': true });
		expect(mail.emails.find((e) => e.id === 'a2')).toBeUndefined();
		expect(mail.selectedEmail).toBeNull();
		expect(mail.selectedThread).toBeNull();
		expect(storage.has('faral:emailId')).toBe(false);
		expect(storage.has('faral:threadId')).toBe(false);
	});

	it('archive fails clearly without an Archive folder', async () => {
		h.srv.mailboxes = h.srv.mailboxes.filter((m) => m.role !== 'archive');
		addEmail({ id: 'a1' });
		const mail = await mount();
		await expect(mail.archiveEmail('a1')).rejects.toThrow('No archive mailbox found');
		expect(h.srv.emails.get('a1')!.mailboxIds).toEqual({ 'mb-inbox': true });
	});

	it('report spam moves to Junk, refreshes the list and closes the reader', async () => {
		addEmail({ id: 'sp1', keywords: { $seen: true } });
		addEmail({ id: 'ok1', keywords: { $seen: true } });
		const mail = await mount();
		await mail.selectEmail('sp1');

		await mail.reportSpam('sp1');

		expect(h.srv.emails.get('sp1')!.mailboxIds).toEqual({ 'mb-junk': true });
		expect(ids(mail.emails)).toEqual(['ok1']);
		expect(mail.selectedEmail).toBeNull();
		expect(storage.has('faral:emailId')).toBe(false);
	});

	it('report spam fails clearly without a Junk folder', async () => {
		h.srv.mailboxes = h.srv.mailboxes.filter((m) => m.role !== 'junk');
		const mail = await mount();
		await expect(mail.reportSpam('x')).rejects.toThrow('No junk mailbox found');
	});
});

// --- bulk actions -------------------------------------------------------------------------------

describe('mail store — bulk actions on threads', () => {
	async function twoThreads() {
		addEmail({ id: 'p1', threadId: 't-p' });
		addEmail({ id: 'p2', threadId: 't-p' });
		addEmail({ id: 'p-sent', threadId: 't-p', mailboxIds: { 'mb-sent': true } });
		addEmail({ id: 'q1', threadId: 't-q' });
		return mount();
	}

	it('deleting threads trashes every message of them in this folder, with undo', async () => {
		const mail = await twoThreads();
		await mail.selectEmail('p2');

		await mail.bulkDeleteThreads(['t-p']);

		expect(h.srv.emails.get('p1')!.mailboxIds).toEqual({ 'mb-trash': true });
		expect(h.srv.emails.get('p2')!.mailboxIds).toEqual({ 'mb-trash': true });
		expect(h.srv.emails.get('p-sent')!.mailboxIds).toEqual({ 'mb-sent': true });
		expect(ids(mail.emails)).toEqual(['q1']);
		expect(mail.selectedEmail).toBeNull();
		expect(storage.has('faral:emailId')).toBe(false);
		expect(h.toast.undo).toHaveBeenCalledWith('2 emails moved to Trash', expect.any(Function));

		(h.toast.undo.mock.calls[0][1] as () => void)();
		await settle();
		expect(h.srv.emails.get('p1')!.mailboxIds).toEqual({ 'mb-inbox': true });
		expect(ids(mail.emails).sort()).toEqual(['p2', 'q1']);
	});

	it('a partial failure reloads the list and says how many failed', async () => {
		const mail = await twoThreads();
		h.api.batchDeleteThreads.mockResolvedValueOnce({
			movedToTrash: ['q1'],
			destroyed: [],
			failed: { p1: 'x', p2: 'y' }
		});

		await expect(mail.bulkDeleteThreads(['t-p', 't-q'])).rejects.toThrow(
			'Failed to delete 2 emails'
		);
		expect(h.toast.undo).toHaveBeenCalledWith('1 email moved to Trash', expect.any(Function));
	});

	it('marks whole threads read and unread', async () => {
		const mail = await twoThreads();

		await mail.bulkMarkReadThreads(['t-p']);
		expect(h.srv.emails.get('p1')!.keywords.$seen).toBe(true);
		expect(mail.emails.find((e) => e.id === 'p2')!.keywords.$seen).toBe(true);
		expect(mail.emails.find((e) => e.id === 'q1')!.keywords.$seen).toBeUndefined();

		await mail.bulkMarkUnreadThreads(['t-p']);
		expect(h.srv.emails.get('p1')!.keywords.$seen).toBeUndefined();
		expect(mail.emails.find((e) => e.id === 'p2')!.keywords.$seen).toBeUndefined();
	});

	it('reports a partial failure when marking threads', async () => {
		const mail = await twoThreads();
		h.api.batchMarkReadThreads.mockResolvedValueOnce({ updated: [], failed: { p1: 'x' } });
		await expect(mail.bulkMarkReadThreads(['t-p'])).rejects.toThrow(
			'Failed to mark read for 1 email'
		);
		h.api.batchMarkUnreadThreads.mockResolvedValueOnce({
			updated: [],
			failed: { p1: 'x', p2: 'y' }
		});
		await expect(mail.bulkMarkUnreadThreads(['t-p'])).rejects.toThrow(
			'Failed to mark unread for 2 emails'
		);
	});

	it('moves whole threads to another folder', async () => {
		const mail = await twoThreads();
		await mail.selectEmail('q1');

		await mail.bulkMoveThreads(['t-q'], 'mb-work');

		expect(h.srv.emails.get('q1')!.mailboxIds).toEqual({ 'mb-work': true });
		expect(ids(mail.emails)).toEqual(['p2']);
		expect(mail.selectedEmail).toBeNull();

		h.api.batchMoveThreads.mockResolvedValueOnce({ updated: [], failed: { p1: 'x' } });
		await expect(mail.bulkMoveThreads(['t-p'], 'mb-work')).rejects.toThrow(
			'Failed to move 1 email'
		);
	});

	it('does nothing for an empty selection, and refuses without a folder', async () => {
		const bare = await importStore();
		await bare.bulkDeleteThreads([]);
		await bare.bulkMarkReadThreads([]);
		await bare.bulkMarkUnreadThreads([]);
		await bare.bulkMoveThreads([], 'mb-work');
		expect(h.api.batchDeleteThreads).not.toHaveBeenCalled();

		await expect(bare.bulkDeleteThreads(['t'])).rejects.toThrow('No mailbox selected');
		await expect(bare.bulkMarkReadThreads(['t'])).rejects.toThrow('No mailbox selected');
		await expect(bare.bulkMarkUnreadThreads(['t'])).rejects.toThrow('No mailbox selected');
		await expect(bare.bulkMoveThreads(['t'], 'x')).rejects.toThrow('No mailbox selected');
	});
});

describe('mail store — bulk actions on messages', () => {
	it('bulk delete trashes messages and undo returns each to its own folder', async () => {
		addEmail({ id: 'i1' });
		addEmail({ id: 'i2' });
		addEmail({ id: 'w1', mailboxIds: { 'mb-work': true } });
		const mail = await mount();
		// w1 is not in the loaded list (another folder), so the store cannot know where it came from.
		await mail.bulkDelete(['i1', 'i2', 'w1']);

		expect(ids(mail.emails)).toEqual([]);
		expect(h.toast.undo).toHaveBeenCalledWith('3 emails moved to Trash', expect.any(Function));

		(h.toast.undo.mock.calls[0][1] as () => void)();
		await settle();
		expect(h.srv.emails.get('i1')!.mailboxIds).toEqual({ 'mb-inbox': true });
		expect(h.srv.emails.get('i2')!.mailboxIds).toEqual({ 'mb-inbox': true });
		expect(h.srv.emails.get('w1')!.mailboxIds).toEqual({ 'mb-trash': true });
		expect(ids(mail.emails).sort()).toEqual(['i1', 'i2']);
	});

	it('bulk delete in Trash destroys, offers no undo, and reports failures', async () => {
		addEmail({ id: 't1', mailboxIds: { 'mb-trash': true }, keywords: { $seen: true } });
		const mail = await mount();
		await mail.selectMailbox('mb-trash');
		await mail.selectEmail('t1');

		await mail.bulkDelete(['t1']);
		expect(h.srv.emails.has('t1')).toBe(false);
		expect(h.toast.undo).not.toHaveBeenCalled();
		expect(mail.selectedEmail).toBeNull();

		await expect(mail.bulkDelete(['gone'])).rejects.toThrow('Failed to delete 1 email');
		await mail.bulkDelete([]);
	});

	it('bulk undo failure tells the user', async () => {
		addEmail({ id: 'i1' });
		const mail = await mount();
		await mail.bulkDelete(['i1']);
		h.api.batchMoveEmails.mockRejectedValueOnce(new Error('offline'));
		(h.toast.undo.mock.calls[0][1] as () => void)();
		await settle();
		expect(h.toast.error).toHaveBeenCalledWith('Undo failed');
	});

	it('bulk mark read/unread updates exactly the messages the server updated', async () => {
		addEmail({ id: 'i1' });
		addEmail({ id: 'i2' });
		const mail = await mount();

		await mail.bulkMarkRead(['i1', 'i2']);
		expect(mail.emails.every((e) => e.keywords.$seen)).toBe(true);

		h.srv.emails.delete('i2'); // removed elsewhere meanwhile
		await expect(mail.bulkMarkUnread(['i1', 'i2'])).rejects.toThrow(
			'Failed to mark unread for 1 email'
		);
		expect(mail.emails.find((e) => e.id === 'i1')!.keywords.$seen).toBeUndefined();

		h.api.batchMarkReadEmails.mockResolvedValueOnce({ updated: [], failed: { i1: 'a', i2: 'b' } });
		await expect(mail.bulkMarkRead(['i1', 'i2'])).rejects.toThrow(
			'Failed to mark read for 2 emails'
		);

		await mail.bulkMarkRead([]);
		await mail.bulkMarkUnread([]);
	});

	it('bulk star sets and clears the flag, keeping other keywords', async () => {
		addEmail({ id: 'i1', keywords: { $seen: true } });
		addEmail({ id: 'i2' });
		const mail = await mount();

		await mail.bulkToggleStar(['i1', 'i2', 'not-loaded'], true);
		expect(h.srv.emails.get('i1')!.keywords).toEqual({ $seen: true, $flagged: true });
		expect(mail.emails.every((e) => e.keywords.$flagged)).toBe(true);

		await mail.bulkToggleStar(['i1'], false);
		expect(h.srv.emails.get('i1')!.keywords).toEqual({ $seen: true });
		expect(mail.emails.find((e) => e.id === 'i1')!.keywords.$flagged).toBeUndefined();

		await mail.bulkToggleStar([], true);
	});

	it('bulk move removes moved messages and reports the rest', async () => {
		addEmail({ id: 'i1', keywords: { $seen: true } });
		addEmail({ id: 'i2' });
		const mail = await mount();
		await mail.selectEmail('i1');

		await mail.bulkMove(['i1'], 'mb-work');
		expect(h.srv.emails.get('i1')!.mailboxIds).toEqual({ 'mb-work': true });
		expect(ids(mail.emails)).toEqual(['i2']);
		expect(mail.selectedEmail).toBeNull();

		await expect(mail.bulkMove(['gone'], 'mb-work')).rejects.toThrow('Failed to move 1 email');
		await mail.bulkMove([], 'mb-work');
	});
});

// --- realtime deltas ----------------------------------------------------------------------------

describe('mail store — realtime deltas', () => {
	it('a delivery to the inbox puts the new message on top and indexes it for search', async () => {
		addEmail({ id: 'old' });
		const mail = await mount();
		addEmail({ id: 'new', subject: 'hello' });

		mail.handleWsDelta(
			delta({ eventType: 'mail.delivered', emailId: 'new', mailboxId: 'mb-inbox' })
		);
		await settle();

		expect(mail.emails[0].id).toBe('new');
		expect(h.search.indexDocs).toHaveBeenCalledWith('mail', [{ id: 'new', subject: 'hello' }]);
	});

	it('a delivery to a shared mailbox is indexed into that mailbox’s index, never the personal one', async () => {
		h.srv.account = 'res-shared';
		addEmail({ id: 'old' });
		const mail = await mount();
		addEmail({ id: 'new', subject: 'shared hello' });

		mail.handleWsDelta(
			delta({
				eventType: 'mail.delivered',
				emailId: 'new',
				mailboxId: 'mb-inbox',
				accountId: 'res-shared'
			})
		);
		await settle();

		expect(h.api.getEmailInAccount).toHaveBeenCalledWith('res-shared', 'new');
		expect(h.search.indexDocs).toHaveBeenCalledWith('mail:res-shared', [
			{ id: 'new', subject: 'shared hello' }
		]);
		expect(h.search.indexDocs).not.toHaveBeenCalledWith('mail', expect.anything());
	});

	it('a draft saved in a shared mailbox stays out of its index', async () => {
		h.srv.account = 'res-shared';
		const mail = await mount();
		addEmail({ id: 'draft-1', subject: 'unsent', keywords: { $draft: true } });

		mail.handleWsDelta(
			delta({
				eventType: 'mail.delivered',
				emailId: 'draft-1',
				mailboxId: 'mb-drafts',
				accountId: 'res-shared'
			})
		);
		await settle();

		expect(h.search.indexDocs).not.toHaveBeenCalled();
	});

	it('a delivery is not indexed into a mailbox index that was never built', async () => {
		const mail = await mount();
		h.search.hasMailIndex.mockReturnValue(false);
		addEmail({ id: 'new' });

		mail.handleWsDelta(
			delta({ eventType: 'mail.delivered', emailId: 'new', mailboxId: 'mb-inbox' })
		);
		await settle();

		expect(h.search.indexDocs).not.toHaveBeenCalled();
	});

	it('a deletion leaves the index of the mailbox it names', async () => {
		h.srv.account = 'res-shared';
		const mail = await mount();

		mail.handleWsDelta(
			delta({ eventType: 'mail.deleted', emailId: 'gone', accountId: 'res-shared' })
		);
		await settle();

		expect(h.search.removeDocs).toHaveBeenCalledWith('mail:res-shared', ['gone']);
	});

	it('the same event delivered twice is applied once', async () => {
		const mail = await mount();
		addEmail({ id: 'new' });
		const evt = delta({
			eventType: 'mail.delivered',
			emailId: 'new',
			mailboxId: 'mb-inbox',
			eventId: 'same'
		});

		mail.handleWsDelta(evt);
		mail.handleWsDelta(evt);
		await settle();

		expect(h.search.indexDocs).toHaveBeenCalledTimes(1);
		expect(ids(mail.emails)).toEqual(['new']);
	});

	it('a delivery that turns out to be for another folder resyncs instead of showing it', async () => {
		const mail = await mount();
		vi.useFakeTimers();
		addEmail({ id: 'filtered', mailboxIds: { 'mb-work': true } });
		h.api.queryEmails.mockClear();

		mail.handleWsDelta(delta({ eventType: 'mail.delivered', emailId: 'filtered' }));
		await vi.advanceTimersByTimeAsync(5000);

		expect(ids(mail.emails)).toEqual([]);
		expect(h.api.queryEmails).toHaveBeenCalled();
	});

	it('a delivery without ids still refreshes the inbox', async () => {
		const mail = await mount();
		vi.useFakeTimers();
		addEmail({ id: 'quiet' });

		mail.handleWsDelta(delta({ eventType: 'mail.delivered' }));
		await vi.advanceTimersByTimeAsync(5000);

		expect(ids(mail.emails)).toEqual(['quiet']);
	});

	it('a Stalwart-internal id is never fetched; the inbox is reloaded instead', async () => {
		const mail = await mount();
		vi.useFakeTimers();
		addEmail({ id: 'real' });

		mail.handleWsDelta(
			delta({ eventType: 'mail.delivered', emailId: 'x@stalwart', mailboxId: 'mb-inbox' })
		);
		await vi.advanceTimersByTimeAsync(5000);

		expect(h.api.getEmail).not.toHaveBeenCalledWith('x@stalwart');
		expect(ids(mail.emails)).toEqual(['real']);
	});

	it('a deletion elsewhere closes the open message and drops it from search', async () => {
		addEmail({ id: 'gone', keywords: { $seen: true } });
		addEmail({ id: 'stays', keywords: { $seen: true } });
		const mail = await mount();
		await mail.selectEmail('gone');

		mail.handleWsDelta(delta({ eventType: 'mail.deleted', emailId: 'gone' }));
		await settle();

		expect(ids(mail.emails)).toEqual(['stays']);
		expect(mail.selectedEmail).toBeNull();
		expect(storage.has('faral:emailId')).toBe(false);
		expect(h.search.removeDocs).toHaveBeenCalledWith('mail', ['gone']);
	});

	it('a move out of the open folder removes the row; a move in adds it', async () => {
		addEmail({ id: 'out' });
		addEmail({ id: 'in', mailboxIds: { 'mb-work': true } });
		const mail = await mount();

		h.srv.emails.get('out')!.mailboxIds = { 'mb-work': true };
		mail.handleWsDelta(delta({ eventType: 'mail.moved', emailId: 'out', mailboxId: 'mb-work' }));
		h.srv.emails.get('in')!.mailboxIds = { 'mb-inbox': true };
		mail.handleWsDelta(delta({ eventType: 'mail.moved', emailId: 'in', mailboxId: 'inbox' })); // by role
		await settle();

		expect(ids(mail.emails)).toEqual(['in']);
	});

	it('a read/flag change elsewhere shows up in the list, the reader and the thread', async () => {
		addEmail({ id: 'k1' });
		const mail = await mount();
		await mail.selectEmail('k1');
		await settle();

		mail.handleWsDelta(
			delta({ eventType: 'mail.updated', emailId: 'k1', keywords: { $flagged: true } })
		);
		await settle();

		expect(mail.emails[0].keywords).toEqual({ $flagged: true });
		expect(mail.selectedEmail!.keywords).toEqual({ $flagged: true });
		expect(mail.selectedThread!.emails[0].keywords).toEqual({ $flagged: true });
	});

	it('an update for an inbox message that is not loaded yet adds it', async () => {
		const mail = await mount();
		addEmail({ id: 'late' });

		mail.handleWsDelta(delta({ eventType: 'mail.updated', emailId: 'late' }));
		await settle();

		expect(ids(mail.emails)).toEqual(['late']);
	});

	it('a send reloads the Sent folder when it is open', async () => {
		const mail = await mount();
		await mail.selectMailbox('mb-sent');
		addEmail({ id: 'sent-1', mailboxIds: { 'mb-sent': true }, from: [ME] });

		mail.handleWsDelta(delta({ eventType: 'mail.sent' }));
		await settle();

		expect(ids(mail.emails)).toEqual(['sent-1']);
	});

	it('sidebar counters refresh once for a burst of events, and not for our own send', async () => {
		const mail = await mount();
		// Stores from earlier tests can still hold a real 200 ms count-refresh timer, and those
		// timers call the same API mock. Let them fire before counting, or a slow runner sees an
		// extra call.
		await new Promise((r) => setTimeout(r, 250));
		vi.useFakeTimers();
		await mail.selectMailbox('mb-work');
		h.api.getMailboxes.mockClear();

		mail.handleWsDelta(delta({ eventType: 'mail.updated', emailId: 'a' }));
		mail.handleWsDelta(delta({ eventType: 'mail.updated', emailId: 'b' }));
		mail.handleWsDelta(delta({ eventType: 'mail.deleted', emailId: 'c' }));
		await vi.advanceTimersByTimeAsync(250);
		expect(h.api.getMailboxes).toHaveBeenCalledTimes(1);

		h.api.getMailboxes.mockClear();
		mail.beginLocalSendCountRefreshSuppression();
		mail.handleWsDelta(delta({ eventType: 'mail.sent' }));
		await vi.advanceTimersByTimeAsync(250);
		expect(h.api.getMailboxes).not.toHaveBeenCalled();
	});

	it('an unknown event refreshes the inbox; an event without a type does too', async () => {
		const mail = await mount();
		addEmail({ id: 'x' });
		mail.handleWsDelta(delta({ eventType: 'mail.something-new' }));
		await settle();
		expect(ids(mail.emails)).toEqual(['x']);

		vi.useFakeTimers();
		addEmail({ id: 'y' });
		mail.handleWsDelta(delta({ eventType: '' }));
		await vi.advanceTimersByTimeAsync(5000);
		expect(ids(mail.emails)).toEqual(['y', 'x']);
	});

	it('after a reconnect, folders, the list and the open thread are refetched', async () => {
		addEmail({ id: 'r1', threadId: 't-r', keywords: { $seen: true } });
		const mail = await mount();
		await mail.selectThread('t-r');
		addEmail({ id: 'r2', threadId: 't-r', keywords: { $seen: true } });
		addEmail({ id: 'other' });

		await h.reconnect!();

		expect(ids(mail.selectedThread!.emails)).toEqual(['r1', 'r2']);
		expect(ids(mail.emails)).toEqual(['other', 'r2']);
		expect(mail.realtimeConnected).toBe(true);
	});

	it('a failed reconnect refresh is logged, not thrown', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		await mount();
		h.api.getMailboxes.mockRejectedValueOnce(new Error('offline'));
		await expect(h.reconnect!()).resolves.toBeUndefined();
		expect(warn).toHaveBeenCalled();
	});
});

// --- drafts index -------------------------------------------------------------------------------

describe('mail store — drafts per thread', () => {
	it('finds the newest draft for a thread by thread id or by subject', async () => {
		addEmail({ id: 'msg', threadId: 't-1', subject: 'Budget' });
		addEmail({
			id: 'dr-old',
			threadId: 't-1',
			subject: 'Re: Budget',
			mailboxIds: { 'mb-drafts': true }
		});
		addEmail({
			id: 'dr-new',
			threadId: 't-1',
			subject: 'RE: Budget',
			mailboxIds: { 'mb-drafts': true }
		});
		addEmail({
			id: 'dr-orphan',
			threadId: 't-9',
			subject: 'Fwd: Re: Plans',
			mailboxIds: { 'mb-drafts': true }
		});
		const mail = await mount();
		await settle();

		expect(mail.hasDraftForThread('t-1')).toBe(true);
		expect(mail.getDraftEmailIDForThread('t-1')).toBe('dr-new');
		// A reply draft created before the thread id was known is matched by subject.
		expect(mail.hasDraftForThread('t-other', 'Re: plans')).toBe(true);
		expect(mail.getDraftEmailIDForThread('t-other', 'plans')).toBe('dr-orphan');
		expect(mail.hasDraftForThread('t-other')).toBe(false);
		expect(mail.getDraftEmailIDForThread('t-other', '   ')).toBeNull();
	});

	it('an empty Drafts folder clears the index; no Drafts folder at all does too', async () => {
		addEmail({ id: 'dr', threadId: 't-1', mailboxIds: { 'mb-drafts': true } });
		const mail = await mount();
		await settle();
		expect(mail.hasDraftForThread('t-1')).toBe(true);

		h.srv.emails.delete('dr');
		await mail.loadMailboxes();
		expect(mail.hasDraftForThread('t-1')).toBe(false);

		h.srv.mailboxes = h.srv.mailboxes.filter((m) => m.role !== 'drafts');
		await mail.loadMailboxes();
		await mail.refreshDraftThreadIndex();
		expect(mail.hasDraftForThread('t-1')).toBe(false);
	});

	it('opening Drafts refreshes the index', async () => {
		const mail = await mount();
		addEmail({ id: 'dr', threadId: 't-5', mailboxIds: { 'mb-drafts': true } });
		await mail.selectMailbox('mb-drafts');
		await settle();
		expect(mail.getDraftEmailIDForThread('t-5')).toBe('dr');
	});
});

// --- search -------------------------------------------------------------------------------------

describe('mail store — search', () => {
	it('resolves hits from the loaded list, fetches the rest, and counts any that fail apart', async () => {
		addEmail({ id: 'loaded' });
		addEmail({ id: 'remote', mailboxIds: { 'mb-work': true } });
		const mail = await mount();
		h.hits = [{ id: 'loaded' }, { id: 'remote' }, { id: 'vanished' }];
		h.api.getEmailInAccount.mockClear();

		await mail.search('report');

		expect(mail.searchQuery).toBe('report');
		// The total is what the list shows; the hit that would not load is reported apart.
		expect(mail.searchTotal).toBe(2);
		expect(mail.searchUnresolved).toBe(1);
		expect(ids(mail.searchResults)).toEqual(['loaded', 'remote']);
		expect(h.api.getEmailInAccount).not.toHaveBeenCalledWith(null, 'loaded');
		expect(h.api.getEmailInAccount).toHaveBeenCalledWith(null, 'remote');
		expect(mail.isSearching).toBe(false);

		mail.clearSearch();
		expect(mail.searchQuery).toBe('');
		expect(mail.searchResults).toEqual([]);
		expect(mail.searchTotal).toBe(0);
		expect(mail.searchUnresolved).toBe(0);
	});

	it('searches the selected mailbox’s own index and fetches hits from that account', async () => {
		h.srv.account = 'res-shared';
		addEmail({ id: 'sh-1', mailboxIds: { 'mb-work': true } });
		const mail = await mount();
		h.hits = [{ id: 'sh-1' }];
		h.api.getEmailInAccount.mockClear();

		await mail.search('quarterly');

		expect(h.search.search).toHaveBeenCalledWith('quarterly', 'mail:res-shared');
		expect(h.api.getEmailInAccount).toHaveBeenCalledWith('res-shared', 'sh-1');
		expect(ids(mail.searchResults)).toEqual(['sh-1']);
	});

	it('forgets a hit the server says was deleted, and only that one', async () => {
		h.srv.account = 'res-shared';
		const mail = await mount();
		h.hits = [{ id: 'deleted-1' }, { id: 'flaky-1' }];
		const { APIError } = await import('$lib/api/client.js');
		h.api.getEmailInAccount
			.mockRejectedValueOnce(new APIError(404, 'not found'))
			.mockRejectedValueOnce(new Error('network down'));

		await mail.search('anything');

		// A 404 is a deletion every member should learn of; a network error is not.
		expect(h.search.removeDocs).toHaveBeenCalledWith('mail:res-shared', ['deleted-1']);
		expect(mail.searchUnresolved).toBe(2);
	});

	it('drops results of a search that finishes after an account switch', async () => {
		addEmail({ id: 'own-1', mailboxIds: { 'mb-work': true } });
		const mail = await mount();
		h.hits = [{ id: 'own-1' }];
		let release!: () => void;
		h.api.getEmailInAccount.mockImplementationOnce(
			(_a: string | null, id: string) =>
				new Promise((resolve) => {
					release = () => resolve({ id } as never);
				})
		);

		const pending = mail.search('invoice');
		await settle();
		h.srv.account = 'res-shared';
		release();
		await pending;

		expect(mail.searchResults).toEqual([]);
	});

	it('ignores a blank query', async () => {
		const mail = await mount();
		await mail.search('   ');
		expect(h.search.search).not.toHaveBeenCalled();
	});

	it('infinite scroll is paused while search results are shown', async () => {
		for (let i = 0; i < 60; i++) addEmail({ id: `m${i}` });
		const mail = await mount();
		h.hits = [{ id: 'm1' }];
		await mail.search('m1');
		h.api.queryEmails.mockClear();
		await mail.loadMoreEmails();
		expect(h.api.queryEmails).not.toHaveBeenCalled();
	});

	it('builds the index once, and rebuilds only when not already indexing', async () => {
		const mail = await mount();

		h.search.hasMailIndex.mockReturnValue(false);
		await mail.initSearchIndex();
		expect(h.search.initMailIndex).toHaveBeenCalledTimes(1);
		expect(h.search.initMailIndex.mock.calls[0][1]).toMatchObject({
			index: 'mail',
			source: { account: null }
		});
		expect(h.search.setActiveMailIndex).toHaveBeenLastCalledWith('mail');

		// Built once per session; a mailbox whose index failed is tried again.
		h.search.hasMailIndex.mockReturnValue(true);
		await mail.initSearchIndex();
		expect(h.search.initMailIndex).toHaveBeenCalledTimes(1);
		h.searchState.error = 'Search is unavailable for this mailbox.';
		await mail.initSearchIndex();
		expect(h.search.initMailIndex).toHaveBeenCalledTimes(2);
		h.searchState.error = null;

		await mail.rebuildSearchIndex();
		expect(h.search.rebuildMailIndex).toHaveBeenCalledTimes(1);
		h.searchState.indexing = true;
		await mail.rebuildSearchIndex();
		expect(h.search.rebuildMailIndex).toHaveBeenCalledTimes(1);
		expect(mail.searchIndexState).toBe(h.searchState);

		mail.destroySearchIndex();
		expect(h.search.destroy).toHaveBeenCalled();
	});

	it('the index build pages through all mail', async () => {
		const mail = await mount();
		h.search.hasMailIndex.mockReturnValue(false);
		h.api.queryAllEmailsForIndex
			.mockResolvedValueOnce({
				emails: Array.from({ length: 25 }, (_, i) => ({ id: `i${i}` })),
				total: 0
			})
			.mockResolvedValueOnce({ emails: [{ id: 'last' }], total: 0 });
		await mail.initSearchIndex();

		const gen = h.search.initMailIndex.mock.calls[0][0] as AsyncGenerator<{ emails: Email[] }>;
		const seen: string[] = [];
		for await (const batch of gen) seen.push(...batch.emails.map((e) => e.id));

		expect(seen).toHaveLength(26);
		expect(seen.at(-1)).toBe('last');
		// Positions 0 and 25, both for the user's own account.
		expect(h.api.queryAllEmailsForIndex.mock.calls.map((c) => [c[0], c[1]])).toEqual([
			[null, 0],
			[null, 25]
		]);
	});

	it('reports the server-side total for index stats', async () => {
		addEmail({ id: 'a' });
		addEmail({ id: 'b' });
		const mail = await mount();
		expect(await mail.getMailboxEmailCount()).toBe(2);
	});
});

// --- folders, passthroughs ----------------------------------------------------------------------

describe('mail store — folders and sending', () => {
	it('creates, renames and moves folders, and shows the result', async () => {
		const mail = await mount();

		const created = await mail.createFolder('Receipts', 'mb-work');
		expect(created).toEqual({ id: 'mb-receipts' });
		expect(mail.mailboxes.find((m) => m.id === 'mb-receipts')?.parentId).toBe('mb-work');

		await mail.renameFolder('mb-receipts', 'Bills');
		expect(mail.mailboxes.find((m) => m.id === 'mb-receipts')?.name).toBe('Bills');

		await mail.moveFolder('mb-receipts');
		expect(mail.mailboxes.find((m) => m.id === 'mb-receipts')?.parentId).toBeNull();
	});

	it('deleting the open folder returns to the inbox', async () => {
		addEmail({ id: 'i1' });
		const mail = await mount();
		await mail.selectMailbox('mb-work');

		await mail.deleteFolder('mb-work');

		expect(mail.selectedMailboxId).toBe('mb-inbox');
		expect(mail.mailboxes.some((m) => m.id === 'mb-work')).toBe(false);
		expect(ids(mail.emails)).toEqual(['i1']);
	});

	it('deleting the open folder with no inbox leaves nothing selected', async () => {
		h.srv.mailboxes = [{ id: 'only', name: 'Only', role: null, parentId: null }] as never;
		const mail = await importStore();
		await mail.loadMailboxes();
		await mail.selectMailbox('only');

		await mail.deleteFolder('only');

		expect(mail.selectedMailboxId).toBeNull();
	});

	it('passes drafts, sends, uploads and source requests through to the API', async () => {
		const mail = await mount();
		expect(await mail.saveDraft({ mailboxId: 'mb-drafts', subject: 's' })).toEqual({
			id: 'draft-new',
			blobId: 'b',
			size: 1
		});
		expect(await mail.sendEmail({} as never)).toEqual({ emailId: 'sent-1', submissionId: 'sub-1' });
		expect(await mail.sendUnified({} as never)).toEqual({
			emailId: 'sent-2',
			submissionId: 'sub-2'
		});
		expect(await mail.uploadAttachment({} as File)).toEqual({
			blobId: 'blob-1',
			size: 3,
			type: 'text/plain'
		});
		expect(await mail.getEmailSource('e1')).toEqual({ headers: [], raw: 'source of e1' });
	});
});

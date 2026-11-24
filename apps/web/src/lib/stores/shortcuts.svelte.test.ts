// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email, ThreadGroup } from '$lib/api/types.js';

const h = vi.hoisted(() => {
	const mail = {
		mailboxes: [] as Array<{ id: string; role: string | null }>,
		searchQuery: '',
		threadedEmails: [] as unknown[],
		threadedSearchResults: [] as unknown[],
		selectedMailboxId: 'inbox-id' as string | null,
		selectedEmail: null as unknown,
		selectMailbox: vi.fn(),
		clearSelection: vi.fn(),
		ensureExpandedThreadOverlay: vi.fn(async (_id: string) => true),
		selectEmailInThread: vi.fn(),
		getDraftEmailIDForThread: vi.fn((_t: string, _s: string): string | null => null),
		selectEmail: vi.fn(async (_id: string) => {}),
		selectThread: vi.fn(),
		deleteEmail: vi.fn(async (_id: string) => {}),
		bulkDeleteThreads: vi.fn(async (_ids: string[]) => {})
	};
	const compose = {
		openDraft: vi.fn(),
		openNew: vi.fn(),
		openReply: vi.fn(),
		openReplyAll: vi.fn(),
		openForward: vi.fn()
	};
	return {
		mail,
		compose,
		toastError: vi.fn(),
		user: { email: 'me@faral.io' } as { email: string } | null
	};
});

vi.mock('$app/env', () => ({ browser: true }));
vi.mock('$lib/stores/mail.svelte.js', () => ({ mail: h.mail }));
vi.mock('$lib/stores/compose.svelte.js', () => ({ compose: h.compose }));
vi.mock('$lib/stores/auth.svelte.js', () => ({
	auth: {
		get user() {
			return h.user;
		}
	}
}));
vi.mock('$lib/stores/toast.svelte.js', () => ({ toast: { error: h.toastError } }));

let shortcuts: typeof import('./shortcuts.svelte.js');
let ui: (typeof import('./ui.svelte.js'))['ui'];

function email(id: string, at: string, extra: Partial<Email> = {}): Email {
	return {
		id,
		threadId: 't',
		mailboxIds: { 'inbox-id': true },
		keywords: {},
		receivedAt: at,
		subject: `subject ${id}`,
		...extra
	} as unknown as Email;
}

function thread(threadId: string, emails: Email[]): ThreadGroup {
	const sorted = [...emails].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
	return {
		threadId,
		emails,
		latestEmail: sorted[0],
		messageCount: emails.length,
		hasUnread: false,
		hasFlagged: false
	};
}

function press(key: string, mods: KeyboardEventInit = {}) {
	const e = new KeyboardEvent('keydown', { key, cancelable: true, ...mods });
	window.dispatchEvent(e);
	return e;
}

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
	vi.clearAllMocks();
	Object.assign(h.mail, {
		mailboxes: [
			{ id: 'inbox-id', role: 'inbox' },
			{ id: 'sent-id', role: 'sent' },
			{ id: 'drafts-id', role: 'drafts' },
			{ id: 'trash-id', role: 'trash' }
		],
		searchQuery: '',
		threadedEmails: [],
		threadedSearchResults: [],
		selectedMailboxId: 'inbox-id',
		selectedEmail: null
	});
	h.user = { email: 'me@faral.io' };
	vi.resetModules();
	shortcuts = await import('./shortcuts.svelte.js');
	ui = (await import('./ui.svelte.js')).ui;
	shortcuts.initShortcuts();
	document.body.innerHTML = '';
});

afterEach(() => {
	shortcuts.destroyShortcuts();
	vi.useRealTimers();
});

describe('typing is never a shortcut', () => {
	it.each(['input', 'textarea', 'select'])('ignores keys while a %s has focus', (tag) => {
		const el = document.createElement(tag);
		document.body.appendChild(el);
		el.focus();
		press('c');
		press('a', { ctrlKey: true });
		expect(h.compose.openNew).not.toHaveBeenCalled();
		expect(ui.selectionCount).toBe(0);
	});

	it("ignores keys while the app's own dropdown has focus", () => {
		const el = document.createElement('button');
		el.setAttribute('role', 'combobox');
		document.body.appendChild(el);
		el.focus();
		press('c');
		expect(h.compose.openNew).not.toHaveBeenCalled();
	});

	it('ignores keys inside a rich-text editor', () => {
		const el = document.createElement('div');
		el.contentEditable = 'true';
		Object.defineProperty(el, 'isContentEditable', { value: true });
		el.tabIndex = 0;
		document.body.appendChild(el);
		el.focus();
		press('c');
		expect(h.compose.openNew).not.toHaveBeenCalled();
	});

	it('does nothing once destroyed', () => {
		shortcuts.destroyShortcuts();
		press('c');
		expect(h.compose.openNew).not.toHaveBeenCalled();
	});
});

describe('compose and reply', () => {
	it('c opens a new message', () => {
		press('c');
		expect(h.compose.openNew).toHaveBeenCalledTimes(1);
	});

	it('r / a / f reply, reply all and forward the open message', () => {
		const open = email('e1', '2026-01-01T00:00:00Z');
		h.mail.selectedEmail = open;
		press('r');
		press('a');
		press('f');
		expect(h.compose.openReply).toHaveBeenCalledWith(open);
		expect(h.compose.openReplyAll).toHaveBeenCalledWith(open, 'me@faral.io');
		expect(h.compose.openForward).toHaveBeenCalledWith(open);
	});

	it('reply all without a known user excludes nobody', () => {
		h.mail.selectedEmail = email('e1', '2026-01-01T00:00:00Z');
		h.user = null;
		press('a');
		expect(h.compose.openReplyAll).toHaveBeenCalledWith(h.mail.selectedEmail, '');
	});

	it('r / a / f do nothing without an open message', () => {
		press('r');
		press('a');
		press('f');
		expect(h.compose.openReply).not.toHaveBeenCalled();
		expect(h.compose.openReplyAll).not.toHaveBeenCalled();
		expect(h.compose.openForward).not.toHaveBeenCalled();
	});

	it('keys with Ctrl, Cmd or Alt are left to the browser', () => {
		press('c', { ctrlKey: true });
		press('c', { metaKey: true });
		press('c', { altKey: true });
		expect(h.compose.openNew).not.toHaveBeenCalled();
	});
});

describe('g-prefixed folder navigation', () => {
	it.each([
		['i', 'inbox-id'],
		['s', 'sent-id'],
		['d', 'drafts-id'],
		['t', 'trash-id']
	])('g then %s opens the folder', (key, id) => {
		press('g');
		press(key);
		expect(h.mail.selectMailbox).toHaveBeenCalledWith(id);
		// The second key is consumed by the prefix, not run as its own shortcut.
		expect(h.compose.openNew).not.toHaveBeenCalled();
	});

	it('an unknown second key cancels the prefix without doing anything', () => {
		press('g');
		press('c');
		expect(h.compose.openNew).not.toHaveBeenCalled();
		press('c');
		expect(h.compose.openNew).toHaveBeenCalledTimes(1);
	});

	it('the prefix expires after a second', () => {
		vi.useFakeTimers();
		press('g');
		vi.advanceTimersByTime(1000);
		press('i');
		expect(h.mail.selectMailbox).not.toHaveBeenCalled();
	});

	it('does nothing for a folder the account does not have', () => {
		h.mail.mailboxes = [{ id: 'inbox-id', role: 'inbox' }];
		press('g');
		press('t');
		expect(h.mail.selectMailbox).not.toHaveBeenCalled();
	});
});

describe('selection', () => {
	it('Ctrl/Cmd+A selects every loaded thread, of the search results while searching', () => {
		h.mail.threadedEmails = [
			thread('t1', [email('a', '2026-01-01')]),
			thread('t2', [email('b', '2026-01-02')])
		];
		const e = press('a', { ctrlKey: true });
		expect(e.defaultPrevented).toBe(true);
		expect([...ui.selectedThreadIds]).toEqual(['t1', 't2']);

		h.mail.searchQuery = 'invoice';
		h.mail.threadedSearchResults = [thread('s1', [email('c', '2026-01-03')])];
		press('a', { metaKey: true });
		expect([...ui.selectedThreadIds]).toEqual(['s1']);
	});

	it('Escape clears the selection first, then closes the open message', () => {
		ui.selectAllThreads(['t1']);
		h.mail.selectedEmail = email('e', '2026-01-01');
		press('Escape');
		expect(ui.selectionCount).toBe(0);
		expect(h.mail.clearSelection).not.toHaveBeenCalled();
		press('Escape');
		expect(h.mail.clearSelection).toHaveBeenCalledTimes(1);

		h.mail.selectedEmail = null;
		press('Escape');
		expect(h.mail.clearSelection).toHaveBeenCalledTimes(1);
	});
});

describe('moving through the list', () => {
	beforeEach(() => {
		h.mail.threadedEmails = [
			thread('t1', [email('a1', '2026-01-01'), email('a2', '2026-01-02')]),
			thread('t2', [email('b1', '2026-01-03')])
		];
	});

	it('j / k move the focus down and up, clamped to the list, and scroll it into view', () => {
		const scrolled: string[] = [];
		for (const i of [0, 1]) {
			const row = document.createElement('div');
			row.dataset.emailIndex = String(i);
			row.scrollIntoView = () => scrolled.push(String(i));
			document.body.appendChild(row);
		}
		press('j');
		expect(ui.focusedEmailIndex).toBe(0);
		press('j');
		press('j');
		expect(ui.focusedEmailIndex).toBe(1);
		press('k');
		press('k');
		expect(ui.focusedEmailIndex).toBe(0);
		expect(scrolled).toContain('1');
	});

	it('j / k do nothing on an empty list', () => {
		h.mail.threadedEmails = [];
		press('j');
		press('k');
		expect(ui.focusedEmailIndex).toBe(-1);
	});

	it('l expands a multi-message thread once its messages are loaded, and h collapses it', async () => {
		ui.focusedEmailIndex = 0;
		press('l');
		await flush();
		expect(h.mail.ensureExpandedThreadOverlay).toHaveBeenCalledWith('t1');
		expect(ui.isThreadExpanded('t1')).toBe(true);

		// Pressing it again on an expanded thread does not refetch or toggle it shut.
		press('ArrowRight');
		await flush();
		expect(h.mail.ensureExpandedThreadOverlay).toHaveBeenCalledTimes(1);
		expect(ui.isThreadExpanded('t1')).toBe(true);

		press('h');
		expect(ui.isThreadExpanded('t1')).toBe(false);
	});

	it('l leaves the thread collapsed when its messages fail to load', async () => {
		h.mail.ensureExpandedThreadOverlay.mockResolvedValueOnce(false);
		ui.focusedEmailIndex = 0;
		press('l');
		await flush();
		expect(ui.isThreadExpanded('t1')).toBe(false);
	});

	it('l does not expand a single-message thread', () => {
		ui.focusedEmailIndex = 1;
		press('l');
		expect(h.mail.ensureExpandedThreadOverlay).not.toHaveBeenCalled();
	});

	it('h on a message inside a thread jumps back to the thread header', () => {
		ui.toggleThreadExpansion('t1');
		// rows: 0 header t1, 1 a2, 2 a1, 3 header t2
		ui.focusedEmailIndex = 2;
		press('ArrowLeft');
		expect(ui.focusedEmailIndex).toBe(0);
	});
});

describe('show more', () => {
	beforeEach(() => {
		const emails = Array.from({ length: 7 }, (_, i) => email(`m${i}`, `2026-01-0${i + 1}`));
		h.mail.threadedEmails = [thread('big', emails)];
		ui.toggleThreadExpansion('big');
		// rows: 0 header, 1..5 sub-rows, 6 show-more
	});

	it('l on "show more" reveals the whole thread', () => {
		ui.focusedEmailIndex = 6;
		press('l');
		expect(ui.fullyExpandedThreadIds.has('big')).toBe(true);
	});

	it('Enter on "show more" reveals the whole thread', () => {
		ui.focusedEmailIndex = 6;
		press('Enter');
		expect(ui.fullyExpandedThreadIds.has('big')).toBe(true);
	});

	it('h on "show more" jumps to the header', () => {
		ui.focusedEmailIndex = 6;
		press('h');
		expect(ui.focusedEmailIndex).toBe(0);
	});
});

describe('opening', () => {
	it('Enter on a single message opens it, on a conversation opens the thread', () => {
		h.mail.threadedEmails = [
			thread('t1', [email('a1', '2026-01-01'), email('a2', '2026-01-02')]),
			thread('t2', [email('b1', '2026-01-03')])
		];
		ui.focusedEmailIndex = 0;
		press('Enter');
		expect(h.mail.selectThread).toHaveBeenCalledWith('t1');
		ui.focusedEmailIndex = 1;
		press('o');
		expect(h.mail.selectEmail).toHaveBeenCalledWith('b1');
	});

	it('Enter on a message inside a thread opens the conversation at that message', () => {
		h.mail.threadedEmails = [thread('t1', [email('a1', '2026-01-01'), email('a2', '2026-01-02')])];
		ui.toggleThreadExpansion('t1');
		ui.focusedEmailIndex = 2; // a1 (oldest, second sub-row)
		press('Enter');
		expect(h.mail.selectEmailInThread).toHaveBeenCalledWith('a1', 't1');
	});

	it('Enter on a draft reopens it in the composer', async () => {
		const draft = email('d1', '2026-01-01', { keywords: { $draft: true } });
		h.mail.threadedEmails = [thread('t1', [draft])];
		h.mail.selectEmail.mockImplementationOnce(async () => {
			h.mail.selectedEmail = draft;
		});
		ui.focusedEmailIndex = 0;
		press('Enter');
		await flush();
		expect(h.mail.selectEmail).toHaveBeenCalledWith('d1');
		expect(h.compose.openDraft).toHaveBeenCalledWith(draft);
	});

	it('Enter on a thread with a pending draft reply opens that draft', async () => {
		h.mail.threadedEmails = [thread('t1', [email('a1', '2026-01-01')])];
		h.mail.getDraftEmailIDForThread.mockReturnValueOnce('draft-9');
		ui.focusedEmailIndex = 0;
		press('Enter');
		await flush();
		expect(h.mail.getDraftEmailIDForThread).toHaveBeenCalledWith('t1', 'subject a1');
		expect(h.mail.selectEmail).toHaveBeenCalledWith('draft-9');
		// The draft could not be loaded, so nothing opens in the composer.
		expect(h.compose.openDraft).not.toHaveBeenCalled();
	});

	it('Enter with nothing focused does nothing', () => {
		press('Enter');
		expect(h.mail.selectEmail).not.toHaveBeenCalled();
		expect(h.mail.selectThread).not.toHaveBeenCalled();
	});
});

describe('deleting with #', () => {
	it('deletes a whole conversation from its header', async () => {
		h.mail.threadedEmails = [thread('t1', [email('a1', '2026-01-01'), email('a2', '2026-01-02')])];
		ui.focusedEmailIndex = 0;
		press('#');
		await flush();
		expect(h.mail.bulkDeleteThreads).toHaveBeenCalledWith(['t1']);
	});

	it('deletes one message from inside a thread, collapsing it when one message is left', async () => {
		h.mail.threadedEmails = [thread('t1', [email('a1', '2026-01-01'), email('a2', '2026-01-02')])];
		ui.toggleThreadExpansion('t1');
		ui.focusedEmailIndex = 1; // a2
		press('#');
		await flush();
		expect(h.mail.deleteEmail).toHaveBeenCalledWith('a2');
		expect(ui.isThreadExpanded('t1')).toBe(false);
	});

	it('keeps a thread expanded while it still has several messages', async () => {
		h.mail.threadedEmails = [
			thread('t1', [
				email('a1', '2026-01-01'),
				email('a2', '2026-01-02'),
				email('a3', '2026-01-03')
			])
		];
		ui.toggleThreadExpansion('t1');
		ui.focusedEmailIndex = 1;
		press('#');
		await flush();
		expect(ui.isThreadExpanded('t1')).toBe(true);
	});

	it('falls back to the open message when no row is focused', async () => {
		h.mail.selectedEmail = email('open', '2026-01-01');
		press('#');
		await flush();
		expect(h.mail.deleteEmail).toHaveBeenCalledWith('open');
	});

	it('does nothing with nothing focused or open', async () => {
		press('#');
		await flush();
		expect(h.mail.deleteEmail).not.toHaveBeenCalled();
		expect(h.mail.bulkDeleteThreads).not.toHaveBeenCalled();
	});

	it('tells the user when a delete fails', async () => {
		h.mail.threadedEmails = [thread('t1', [email('a1', '2026-01-01'), email('a2', '2026-01-02')])];
		h.mail.bulkDeleteThreads.mockRejectedValueOnce(new Error('offline'));
		ui.focusedEmailIndex = 0;
		press('#');
		await flush();

		ui.toggleThreadExpansion('t1');
		ui.focusedEmailIndex = 1;
		h.mail.deleteEmail.mockRejectedValueOnce(new Error('offline'));
		press('#');
		await flush();

		ui.focusedEmailIndex = -1;
		h.mail.selectedEmail = email('open', '2026-01-01');
		h.mail.deleteEmail.mockRejectedValueOnce(new Error('offline'));
		press('#');
		await flush();

		expect(h.toastError).toHaveBeenCalledTimes(3);
		expect(h.toastError).toHaveBeenCalledWith('Failed to delete');
	});
});

describe('search and help', () => {
	it('/ focuses the search box instead of typing a slash', () => {
		const input = document.createElement('input');
		input.id = 'search-input';
		document.body.appendChild(input);
		const e = press('/');
		expect(e.defaultPrevented).toBe(true);
		expect(document.activeElement).toBe(input);
	});

	it('/ without a search box on the page is harmless', () => {
		expect(press('/').defaultPrevented).toBe(true);
	});

	it('? toggles the shortcuts help', () => {
		const toggled = vi.fn();
		window.addEventListener('toggle-shortcuts-modal', toggled);
		press('?');
		window.removeEventListener('toggle-shortcuts-modal', toggled);
		expect(toggled).toHaveBeenCalledTimes(1);
	});
});

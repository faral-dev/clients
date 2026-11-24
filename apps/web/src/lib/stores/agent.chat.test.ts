import 'fake-indexeddb/auto';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatChunk, ChatMessage, ChatRequest } from '$lib/agent/types.js';

// The Amal chat store, driven the way the panel drives it. What runs for real: the agent
// loop and its tools, conversation encryption (AES-GCM with a cached per-user key), and
// the IndexedDB conversation cache (fake-indexeddb). Stand-ins: the model (scripted turns),
// the server sync layer, compose, the mail/calendar APIs and the search index.

// --- Scripted model ---

type Turn = (req: ChatRequest, signal?: AbortSignal) => AsyncIterable<ChatChunk>;

const h = vi.hoisted(() => ({
	/** The mailbox on screen: null is the user's own, a resource id is any other. */
	mailAccount: null as string | null,
	turns: [] as Array<(req: unknown, signal?: AbortSignal) => AsyncIterable<unknown>>,
	requests: [] as unknown[],
	generateTitle: vi.fn(),
	syncOnMount: vi.fn(),
	schedulePush: vi.fn(),
	flushPending: vi.fn(),
	deleteRemote: vi.fn(),
	getEmail: vi.fn(),
	search: vi.fn(),
	getDoc: vi.fn(),
	authFetch: vi.fn(),
	queryCalendarEvents: vi.fn(),
	checkFreeBusy: vi.fn(),
	keyring: new Map<string, CryptoKey>(),
	mailPrivateKey: null as unknown,
	compose: {} as Record<string, unknown>,
	calendar: {} as Record<string, unknown>
}));

function runTurn(req: unknown, signal?: AbortSignal): AsyncIterable<unknown> {
	// Like fetch, an already-aborted run never reaches the model.
	if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
	h.requests.push(req);
	const next = h.turns.shift();
	if (!next) throw new Error('unexpected model call');
	return next(req, signal);
}

vi.mock('$lib/agent/provider.js', () => ({
	MistralProvider: class {
		chat(req: unknown, signal?: AbortSignal) {
			return runTurn(req, signal);
		}
	}
}));
vi.mock('$lib/agent/title.js', () => ({ generateTitle: h.generateTitle }));
// The person has the assistant on, unless a test says otherwise.
const ai = vi.hoisted(() => ({ enabled: true }));
vi.mock('$lib/stores/ai-policy', () => ({
	aiSettings: {
		subscribe(run: (value: { enabled: boolean }) => void) {
			run({ enabled: ai.enabled });
			return () => {};
		}
	}
}));
// This file runs without a DOM, which DOMPurify needs. The assistant's markdown is sanitized in
// the app; that is tested in lib/agent/markdown.test.ts under jsdom.
vi.mock('$lib/utils/sanitize.js', async (original) => ({
	...(await original<typeof import('$lib/utils/sanitize.js')>()),
	sanitizeHTML: (html: string) => html
}));
vi.mock('$lib/agent/store-sync.js', () => ({
	syncOnMount: h.syncOnMount,
	schedulePush: h.schedulePush,
	flushPending: h.flushPending,
	deleteRemote: h.deleteRemote
}));
vi.mock('./compose.svelte.js', () => ({ compose: h.compose }));
vi.mock('./calendar.svelte.js', () => ({ calendar: h.calendar }));
vi.mock('$lib/api/mail.js', () => ({
	getEmail: h.getEmail,
	getEmailInAccount: (_account: string | null, id: string) => h.getEmail(id),
	getMailAccount: () => h.mailAccount,
	attachmentDownloadPath: (account: string | null, blobId: string, name: string) =>
		`/api/emails/attachments/download/${blobId}/${name}${account ? `?account=${account}` : ''}`
}));
vi.mock('$lib/stores/accounts.svelte.js', () => ({
	mailSourceFor: (account: string | null) => ({
		account,
		keys: async () => (h.mailPrivateKey ? [h.mailPrivateKey] : [])
	})
}));
vi.mock('$lib/api/client.js', () => ({
	APIError: class APIError extends Error {
		constructor(
			public status: number,
			message: string
		) {
			super(message);
		}
	},
	authFetch: h.authFetch
}));
vi.mock('$lib/api/calendar.js', () => ({
	queryCalendarEvents: h.queryCalendarEvents,
	checkFreeBusy: h.checkFreeBusy
}));
vi.mock('$lib/vault/calendar-crypto.js', () => ({
	decryptEventList: async (evs: unknown[]) => evs
}));
vi.mock('$lib/search/orchestrator.js', () => ({ search: h.search, getDoc: h.getDoc }));
vi.mock('$lib/vault/vault.svelte.js', () => ({
	vault: {
		ensureContentKey: async () => {},
		contentPublicKey: { placeholder: true },
		contentPrivateKey: { placeholder: true },
		// Unlocked: the conversation key itself is pre-seeded in the keyring below.
		rootSecret: new Uint8Array(32),
		ensureMailKey: async () => {},
		get mailPrivateKey() {
			return h.mailPrivateKey;
		},
		get mailPrivateKeys() {
			return h.mailPrivateKey ? [h.mailPrivateKey] : [];
		}
	}
}));
vi.mock('$lib/stores/auth.svelte.js', () => ({
	auth: { user: { email: 'zq1-alba@faralmail.com', name: 'Alice Example' } }
}));
vi.mock('$lib/kms/keyring.js', () => ({
	keyring: {
		loadContentKey: async (ref: string) => h.keyring.get(ref) ?? null,
		storeContentKey: async () => {
			throw new Error('the test key is pre-seeded');
		}
	}
}));
vi.mock('$lib/kms/client.js', () => ({
	fetchContentKey: async () => {
		throw new Error('not used');
	},
	createContentKey: async () => {}
}));

// --- Turn builders ---

function reply(...parts: string[]): Turn {
	return async function* () {
		for (const content of parts) yield { delta: { content } };
	};
}

function callTool(name: string, args: unknown, id = `call_${name}`): Turn {
	return async function* () {
		yield { delta: { content: 'Sure, on it.' } };
		yield {
			delta: {
				tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }]
			},
			finish_reason: 'tool_calls'
		};
	};
}

function failWith(err: Error): Turn {
	// eslint-disable-next-line require-yield
	return async function* () {
		throw err;
	};
}

function script(...turns: Turn[]) {
	h.turns.push(...(turns as typeof h.turns));
}

// --- Store loading (a module reload is a page refresh) ---

type StoreModule = typeof import('./agent.svelte.js');
type LocalModule = typeof import('$lib/agent/store-local.js');

let mod: StoreModule;
let local: LocalModule;
let store: StoreModule['agentStore'];

async function loadStore() {
	local?._resetForTests();
	vi.resetModules();
	local = await import('$lib/agent/store-local.js');
	mod = await import('./agent.svelte.js');
	store = mod.agentStore;
}

async function refresh() {
	store.lock();
	await loadStore();
	await store.hydrate();
}

const storage = new Map<string, string>();

beforeAll(async () => {
	const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
		'encrypt',
		'decrypt'
	]);
	h.keyring.set('amal:zq1-alba@faralmail.com', key);
});

beforeEach(async () => {
	storage.clear();
	vi.stubGlobal('localStorage', {
		getItem: (k: string) => storage.get(k) ?? null,
		setItem: (k: string, v: string) => storage.set(k, v),
		removeItem: (k: string) => storage.delete(k)
	});
	h.turns.length = 0;
	h.requests.length = 0;
	for (const fn of [
		h.generateTitle,
		h.syncOnMount,
		h.schedulePush,
		h.flushPending,
		h.deleteRemote,
		h.getEmail,
		h.search,
		h.getDoc,
		h.authFetch,
		h.queryCalendarEvents,
		h.checkFreeBusy
	]) {
		fn.mockReset();
	}
	h.generateTitle.mockResolvedValue(null);
	h.syncOnMount.mockResolvedValue({ pulled: 0, pushed: 0, errors: 0 });
	h.flushPending.mockResolvedValue(undefined);
	h.deleteRemote.mockResolvedValue(undefined);
	h.mailPrivateKey = null;
	Object.assign(h.compose, {
		view: 'closed',
		to: '',
		cc: '',
		bcc: '',
		subject: '',
		body: '',
		htmlBody: '',
		openWithDraft: vi.fn(),
		openReply: vi.fn(),
		openDraft: vi.fn(),
		applyRevision: vi.fn()
	});
	Object.assign(h.calendar, {
		selectedCalendarId: 'cal-1',
		createEvent: vi.fn().mockResolvedValue(undefined),
		updateEvent: vi.fn().mockResolvedValue(undefined),
		deleteEvent: vi.fn().mockResolvedValue(undefined),
		cancelEvent: vi.fn().mockResolvedValue(undefined)
	});
	vi.spyOn(console, 'warn').mockImplementation(() => {});

	await loadStore();
	await local.clearAll();
	await store.hydrate();
});

afterEach(async () => {
	// Card actions persist in the background (void touchActive); let those writes land
	// before the next test clears the database.
	await settle();
	store.lock();
	local._resetForTests();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

function lastRequest(): ChatRequest {
	return h.requests.at(-1) as ChatRequest;
}

function toolResult(name: string): Record<string, unknown> {
	const msg = store.messages.filter((m) => m.role === 'tool' && m.name === name).at(-1);
	if (!msg) throw new Error(`no ${name} result`);
	return JSON.parse(msg.content!);
}

async function settle() {
	for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
}

function bytesContain(buf: ArrayBuffer, text: string): boolean {
	return new TextDecoder('latin1').decode(buf).includes(text);
}

// --- Tests ---

describe('a first conversation', () => {
	it('starts empty: only the system prompt, nothing in history', () => {
		expect(store.hydrated).toBe(true);
		expect(h.syncOnMount).toHaveBeenCalledTimes(1);
		expect(store.messages.map((m) => m.role)).toEqual(['system']);
		expect(store.summaries).toEqual([]);
		expect(store.activeTitle).toBe('New conversation');
		expect(store.isStreaming).toBe(false);
	});

	it('streams the reply, then stores the exchange encrypted and schedules a push', async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		script(async function* () {
			yield { delta: { content: 'Of course, ' } };
			await gate;
			yield { delta: { content: 'happy to help.' } };
		});

		const sending = store.send('  Help me write to the landlord about the broken boiler  ');
		await vi.waitFor(() => expect(store.streamingContent).toBe('Of course, '));
		expect(store.isStreaming).toBe(true);
		release();
		await sending;

		expect(store.isStreaming).toBe(false);
		expect(store.streamingContent).toBe('');
		expect(store.messages.slice(1)).toEqual([
			{ role: 'user', content: 'Help me write to the landlord about the broken boiler' },
			{ role: 'assistant', content: 'Of course, happy to help.' }
		]);
		expect(store.activeTitle).toBe('Help me write to the landlord about the…');
		expect(store.summaries).toEqual([
			expect.objectContaining({
				id: store.activeConversationId,
				title: 'Help me write to the landlord about the…',
				preview: 'Of course, happy to help.'
			})
		]);

		const id = store.activeConversationId!;
		expect(h.schedulePush).toHaveBeenCalledWith(id);
		expect(await local.getActiveConversationId()).toBe(id);
		const rec = await local.getConversation(id);
		expect(rec).not.toBeNull();
		expect(bytesContain(rec!.blob, 'landlord')).toBe(false);
		expect(bytesContain(rec!.blob, 'happy to help')).toBe(false);
	});

	it('sends the conversation with the current time but keeps that context out of the log', async () => {
		script(reply('Done.'));
		await store.send('what day is it?');

		const req = lastRequest();
		expect(req.model).toBe('mistral-medium-latest');
		expect(req.messages[0].role).toBe('system');
		expect(req.messages[0].content).toContain('You are the Faral Assistant');
		expect(req.messages.at(-1)!.role).toBe('system'); // the "now" context
		expect(req.tools!.map((t) => t.function.name)).not.toContain('revise_draft');
		expect(store.messages.filter((m) => m.role === 'system')).toHaveLength(1);
	});

	it('ignores blank input and a second send while a reply is streaming', async () => {
		await store.send('   ');
		expect(h.requests).toHaveLength(0);

		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		script(async function* () {
			await gate;
			yield { delta: { content: 'ok' } };
		});
		const first = store.send('one');
		await vi.waitFor(() => expect(store.isStreaming).toBe(true));
		await store.send('two');
		release();
		await first;

		expect(h.requests).toHaveLength(1);
		expect(store.messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['one']);
	});

	it('nudges towards a new conversation past the soft cap', async () => {
		expect(store.softCapReached).toBe(false);
		script(...Array.from({ length: 250 }, () => reply('ok')));
		for (let i = 0; i < 250; i++) await store.send(`message ${i}`);
		expect(store.messages.length).toBe(501);
		expect(store.softCapReached).toBe(true);
	});
});

describe('auto-title', () => {
	it('replaces the placeholder once, after the first assistant reply', async () => {
		h.generateTitle.mockResolvedValue('Boiler repair request');
		script(reply('Sure.'), reply('Shorter.'));

		await store.send('help me write to the landlord');
		await settle();
		expect(store.activeTitle).toBe('Boiler repair request');
		expect(store.summaries[0].title).toBe('Boiler repair request');

		await store.send('make it shorter');
		await settle();
		expect(h.generateTitle).toHaveBeenCalledTimes(1);
	});

	it('keeps the placeholder when titling fails', async () => {
		h.generateTitle.mockRejectedValue(new Error('429'));
		script(reply('Sure.'));
		await store.send('quick question');
		await settle();
		expect(store.activeTitle).toBe('quick question');
	});

	it('does not retitle a conversation the user has switched away from', async () => {
		let resolveTitle!: (t: string) => void;
		h.generateTitle.mockReturnValue(new Promise((r) => (resolveTitle = r)));
		script(reply('Sure.'));
		await store.send('first conversation');
		const firstId = store.activeConversationId;

		await store.startNew();
		resolveTitle('Late title');
		await settle();

		expect(store.activeConversationId).not.toBe(firstId);
		expect(store.activeTitle).toBe('New conversation');
	});
});

describe('errors and retry', () => {
	it('shows a failed request and keeps the message so the user can retry', async () => {
		script(failWith(new Error('{"error":"daily token cap reached"}')));
		await store.send('draft my weekly update');

		expect(store.error).toBe('{"error":"daily token cap reached"}');
		expect(store.isStreaming).toBe(false);
		expect(store.messages.filter((m) => m.role === 'user')).toHaveLength(1);

		script(reply('Here you go.'));
		await store.send('try again');
		expect(store.error).toBeNull();
		expect(store.messages.at(-1)).toEqual({ role: 'assistant', content: 'Here you go.' });
	});

	it('surfaces an unexpected failure of the loop itself', async () => {
		// No scripted turn: the provider throws synchronously when called.
		await store.send('hello');
		expect(store.error).toBe('unexpected model call');
		expect(store.isStreaming).toBe(false);
	});

	it('stops streaming when the user aborts', async () => {
		script(async function* (_req, signal) {
			yield { delta: { content: 'partial' } };
			await new Promise<void>((resolve) => signal!.addEventListener('abort', () => resolve()));
			throw new DOMException('The operation was aborted.', 'AbortError');
		});

		const sending = store.send('long task');
		await vi.waitFor(() => expect(store.streamingContent).toBe('partial'));
		store.abort();
		await sending;

		expect(store.isStreaming).toBe(false);
		expect(store.error).toBe('The operation was aborted.');
	});
});

describe('draft proposals', () => {
	const draftArgs = {
		to: ['bob@example.com'],
		subject: 'Boiler',
		body: 'The **boiler** is broken.'
	};

	it('shows a proposal card and opens it in compose only when the user clicks', async () => {
		script(callTool('create_draft', draftArgs), reply('Let me know if you want changes.'));
		await store.send('write to bob about the boiler');

		expect(toolResult('create_draft')).toMatchObject({ status: 'proposed' });
		const [card] = store.drafts;
		expect(card).toMatchObject({ kind: 'create', openedInCompose: false, requiresConfirm: false });
		expect(h.compose.openWithDraft).not.toHaveBeenCalled();

		store.openDraftInCompose(card.id);
		expect(h.compose.openWithDraft).toHaveBeenCalledWith({
			to: 'bob@example.com',
			cc: undefined,
			subject: 'Boiler',
			bodyText: 'The boiler is broken.',
			bodyHtml: expect.stringContaining('<strong>boiler</strong>')
		});
		expect(store.drafts[0]).toMatchObject({ openedInCompose: true });

		// Compose autosave assigns a Stalwart id; it is stamped on the proposal so
		// reopen_draft can bring it back after a refresh.
		store.onComposeDraftIdChange('stalwart-7', 'new');
		expect(store.drafts[0]).toMatchObject({ stalwartDraftId: 'stalwart-7' });
		store.onComposeDraftIdChange('stalwart-8', 'new');
		expect(store.drafts[0]).toMatchObject({ stalwartDraftId: 'stalwart-7' });
	});

	it('supersedes the previous proposal when a new draft is proposed', async () => {
		script(
			callTool('create_draft', draftArgs),
			reply('Done.'),
			callTool('create_draft', { ...draftArgs, subject: 'Boiler (v2)' }),
			reply('Done.')
		);
		await store.send('draft it');
		await store.send('start over');

		expect(store.drafts.map((d) => d.discarded)).toEqual([true, false]);
		expect(new Set(store.drafts.map((d) => d.id)).size).toBe(2);
	});

	it('asks before replacing a draft the user is already writing', async () => {
		Object.assign(h.compose, { view: 'open', subject: 'My own draft', body: 'half written' });
		script(callTool('create_draft', draftArgs), reply('Kept yours.'));

		const sending = store.send('write to bob');
		await vi.waitFor(() => expect(store.drafts[0]).toMatchObject({ requiresConfirm: true }));
		expect(store.isStreaming).toBe(true); // the loop waits for the user

		store.keepCurrentDraft(store.drafts[0].id);
		await sending;

		expect(store.drafts[0]).toMatchObject({ requiresConfirm: false, keptCurrent: true });
		expect(toolResult('create_draft')).toMatchObject({ status: 'user_kept_current' });
		expect(h.compose.openWithDraft).not.toHaveBeenCalled();
		// The open draft was shown to the model so it could revise instead.
		expect(JSON.stringify(h.requests[0])).toContain('half written');
	});

	it('replaces the open draft when the user confirms', async () => {
		Object.assign(h.compose, { view: 'open', subject: 'Old', body: 'old body' });
		script(callTool('create_draft', draftArgs), reply('Replaced.'));

		const sending = store.send('write to bob');
		await vi.waitFor(() => expect(store.drafts[0]).toMatchObject({ requiresConfirm: true }));
		store.openDraftInCompose(store.drafts[0].id);
		await sending;

		expect(toolResult('create_draft')).toMatchObject({ status: 'replaced_existing_draft' });
		expect(h.compose.openWithDraft).toHaveBeenCalledTimes(1);
	});

	it('tells the model when the user dismisses the card', async () => {
		Object.assign(h.compose, { view: 'open', subject: 'Old', body: 'old body' });
		script(callTool('create_draft', draftArgs), reply('Okay.'));

		const sending = store.send('write to bob');
		await vi.waitFor(() => expect(store.drafts[0]).toMatchObject({ requiresConfirm: true }));
		store.discardDraft(store.drafts[0].id);
		await sending;

		expect(toolResult('create_draft')).toMatchObject({ status: 'user_dismissed' });
		expect(store.drafts[0].discarded).toBe(true);
	});

	it('revises the open draft in place and records what changed', async () => {
		Object.assign(h.compose, {
			view: 'open',
			to: 'bob@example.com',
			subject: 'Boiler',
			body: 'Long text'
		});
		script(callTool('revise_draft', { subject: 'Boiler — urgent' }), reply('Updated.'));

		await store.send('make the subject urgent');

		expect(lastRequest().tools!.map((t) => t.function.name)).toContain('revise_draft');
		expect(h.compose.applyRevision).toHaveBeenCalledWith(
			expect.objectContaining({ subject: 'Boiler — urgent' })
		);
		expect(store.drafts[0]).toMatchObject({
			kind: 'revise',
			revision: { changedSubject: 'Boiler — urgent' }
		});
	});

	it('reopens a saved draft from earlier in the conversation', async () => {
		script(callTool('create_draft', draftArgs), reply('Done.'));
		await store.send('draft it');
		store.openDraftInCompose(store.drafts[0].id);
		store.onComposeDraftIdChange('stalwart-1', 'new');
		h.getEmail.mockResolvedValue({ id: 'stalwart-1', subject: 'Boiler' });

		script(callTool('reopen_draft', {}), reply('It is back in compose.'));
		await store.send('bring that draft back');

		// reopen_draft is offered once there is a saved draft and compose is closed.
		expect((h.requests.at(-2) as ChatRequest).tools!.map((t) => t.function.name)).toContain(
			'reopen_draft'
		);
		expect(h.compose.openDraft).toHaveBeenCalledWith({ id: 'stalwart-1', subject: 'Boiler' });
		expect(toolResult('reopen_draft')).toMatchObject({ status: 'reopened' });
	});

	it('reports a reopen of a draft that no longer exists', async () => {
		const { APIError } = await import('$lib/api/client.js');
		script(callTool('create_draft', draftArgs), reply('Done.'));
		await store.send('draft it');
		store.openDraftInCompose(store.drafts[0].id);
		store.onComposeDraftIdChange('stalwart-1', 'new');

		h.getEmail.mockRejectedValueOnce(new APIError(404, 'not found'));
		script(callTool('reopen_draft', {}), reply('It was sent already.'));
		await store.send('bring it back');
		expect(toolResult('reopen_draft')).toMatchObject({ status: 'not_found' });

		h.getEmail.mockRejectedValueOnce(new Error('offline'));
		script(callTool('reopen_draft', {}), reply('Could not.'));
		await store.send('try again');
		expect(toolResult('reopen_draft')).toMatchObject({ status: 'error' });
	});
});

describe('mail tools', () => {
	it('finds mail through the index with stored subjects and short snippets', async () => {
		h.search.mockResolvedValue([
			{ id: 'e1', score: 9, match: {} },
			{ id: 'e2', score: 3, match: {} }
		]);
		h.getDoc.mockImplementation(async (_index: string, id: string) =>
			id === 'e1'
				? { id, subject: 'Q3 numbers', from: 'Carol', body: 'word '.repeat(100) }
				: { id, name: 'not a mail doc' }
		);
		script(callTool('find_emails', { query: 'q3 numbers' }), reply('Found it.'));

		await store.send('find the q3 email');

		expect(h.search).toHaveBeenCalledWith('mail', 'q3 numbers', 10);
		const result = toolResult('find_emails') as { results: Array<Record<string, unknown>> };
		expect(result.results[0]).toMatchObject({ id: 'e1', subject: 'Q3 numbers', from: 'Carol' });
		expect((result.results[0].snippet as string).length).toBeLessThanOrEqual(220);
		expect(result.results[1]).toMatchObject({ id: 'e2', subject: '', from: '', snippet: '' });
	});

	it('reads an indexed email and leaves a read receipt in the chat', async () => {
		h.getDoc.mockResolvedValue({
			id: 'e1',
			subject: 'Q3 numbers',
			from: 'Carol',
			body: 'Revenue up 4%.'
		});
		script(callTool('read_email', { email_id: 'e1' }), reply('Revenue is up.'));

		await store.send('what does it say?');

		expect(toolResult('read_email')).toMatchObject({
			status: 'ok',
			email: { body: 'Revenue up 4%.' }
		});
		expect(store.drafts[0]).toMatchObject({
			kind: 'read',
			emailRef: { emailId: 'e1', from: 'Carol', subject: 'Q3 numbers' }
		});
	});

	it('treats an index entry without stored text as not found', async () => {
		h.getDoc.mockResolvedValueOnce({ id: 'e1' });
		h.getDoc.mockResolvedValueOnce({ id: 'c1', conversationId: 'x', body: 'chat text' });
		script(
			callTool('read_email', { email_id: 'e1' }),
			callTool('read_email', { email_id: 'c1' }, 'call_2'),
			reply('Could not read those.')
		);

		await store.send('read e1 and c1');

		const results = store.messages
			.filter((m) => m.name === 'read_email')
			.map((m) => JSON.parse(m.content!));
		expect(results.map((r) => r.status)).toEqual(['not_found', 'not_found']);
		expect(store.drafts).toEqual([]);
	});

	it('searches the selected mailbox’s index, and reads a shared mailbox’s mail from the server, not the index', async () => {
		h.mailAccount = 'res-shared';
		h.mailPrivateKey = { placeholder: 'shared mailbox key' }; // reset to null before each test
		h.search.mockResolvedValueOnce([{ id: 's1', score: 1 }]);
		h.getDoc.mockResolvedValue({ id: 's1', subject: 'Planted', body: 'planted index text' });
		h.getEmail.mockResolvedValue({
			id: 's1',
			subject: 'Real subject',
			from: [{ name: 'Ann', email: 'ann@example.com' }],
			textBody: [{ partId: '1' }],
			bodyValues: { '1': { value: 'real body' } }
		});
		script(
			callTool('find_emails', { query: 'budget' }),
			callTool('read_email', { email_id: 's1' }, 'call_2'),
			reply('Done.')
		);

		try {
			await store.send('find and read');
		} finally {
			h.mailAccount = null;
		}

		expect(h.search).toHaveBeenCalledWith('mail:res-shared', 'budget', expect.any(Number));
		const found = store.messages.filter((m) => m.name === 'find_emails').map((m) => m.content!)[0];
		expect(found).toContain('Real subject');
		expect(found).not.toContain('Planted');
		expect(found).not.toContain('planted index text');
		const read = store.messages
			.filter((m) => m.name === 'read_email')
			.map((m) => JSON.parse(m.content!))[0];
		expect(JSON.stringify(read)).toContain('real body');
		expect(JSON.stringify(read)).not.toContain('planted index text');
	});

	it('opens a reply scaffold for a plaintext email', async () => {
		const email = {
			id: 'e1',
			subject: 'Hi',
			textBody: [{ partId: '1' }],
			bodyValues: { '1': { value: 'plain' } }
		};
		h.getEmail.mockResolvedValue(email);
		script(callTool('start_reply', { email_id: 'e1' }), reply('Reply is open.'));

		await store.send('reply to it');

		expect(h.compose.openReply).toHaveBeenCalledWith(email, undefined, undefined);
		expect(toolResult('start_reply')).toMatchObject({ status: 'opened' });
	});

	it('decrypts an encrypted email before opening the reply', async () => {
		const { generateKey, readKey, readPrivateKey, createMessage, encrypt } =
			await import('openpgp');
		const pair = await generateKey({
			type: 'ecc',
			curve: 'curve25519Legacy',
			userIDs: [{ email: 'zq1-alba@faralmail.com' }],
			format: 'armored'
		});
		h.mailPrivateKey = await readPrivateKey({ armoredKey: pair.privateKey });
		const armored = (await encrypt({
			message: await createMessage({ text: 'Can we meet <Tuesday> & talk?' }),
			encryptionKeys: await readKey({ armoredKey: pair.publicKey })
		})) as string;
		const email = {
			id: 'e1',
			subject: 'Meet',
			textBody: [{ partId: '1' }],
			bodyValues: { '1': { value: armored } }
		};
		h.getEmail.mockResolvedValue(email);
		script(callTool('start_reply', { email_id: 'e1' }), reply('Reply is open.'));

		await store.send('reply to it');

		const [, text, html] = vi.mocked(h.compose.openReply as (...a: unknown[]) => void).mock
			.calls[0];
		expect(text).toBe('Can we meet <Tuesday> & talk?');
		expect(html).toContain('&lt;Tuesday&gt;');
	});

	it('reads nothing from a shared-mailbox email that cannot be fetched or has no text', async () => {
		h.mailAccount = 'res-shared';
		h.mailPrivateKey = { placeholder: 'shared mailbox key' };
		h.getEmail
			.mockRejectedValueOnce(new Error('gone'))
			.mockResolvedValueOnce({ id: 'e2', subject: '', textBody: [], bodyValues: {} });
		script(
			callTool('read_email', { email_id: 'e1' }),
			callTool('read_email', { email_id: 'e2' }, 'call_2'),
			reply('Nothing to read.')
		);

		try {
			await store.send('read both');
		} finally {
			h.mailAccount = null;
		}

		const results = store.messages
			.filter((m) => m.name === 'read_email')
			.map((m) => JSON.parse(m.content!));
		expect(results.map((r) => r.status)).toEqual(['not_found', 'not_found']);
	});

	it('opens a shared-mailbox reply with its key, downloading the encrypted part from that mailbox', async () => {
		const { generateKey, readKey, readPrivateKey, createMessage, encrypt } =
			await import('openpgp');
		const pair = await generateKey({
			type: 'ecc',
			curve: 'curve25519Legacy',
			userIDs: [{ email: 'support@resource.test' }],
			format: 'armored'
		});
		h.mailPrivateKey = await readPrivateKey({ armoredKey: pair.privateKey });
		const mime = 'Content-Type: text/plain; charset=utf-8\r\n\r\nShared hello\r\n';
		const armored = (await encrypt({
			message: await createMessage({ text: mime }),
			encryptionKeys: await readKey({ armoredKey: pair.publicKey })
		})) as string;
		h.authFetch.mockResolvedValueOnce(new Response(armored));
		h.getEmail.mockResolvedValue({
			id: 'e1',
			subject: 'Hi',
			textBody: [],
			bodyValues: {},
			attachments: [
				{ type: 'application/pgp-encrypted', size: 12, blobId: 'version-part', name: 'version' },
				{ type: 'application/octet-stream', blobId: 'enc1', name: 'encrypted.asc', size: 4096 }
			]
		});
		h.mailAccount = 'res-shared';
		script(callTool('start_reply', { email_id: 'e1' }), reply('Reply is open.'));

		try {
			await store.send('reply to it');
		} finally {
			h.mailAccount = null;
		}

		expect(h.authFetch).toHaveBeenCalledWith(
			'/api/emails/attachments/download/enc1/encrypted.asc?account=res-shared'
		);
		const [, text] = vi.mocked(h.compose.openReply as (...a: unknown[]) => void).mock.calls[0];
		expect(text).toContain('Shared hello');
	});

	it('opens a reply without the body when the mailbox key is unavailable', async () => {
		h.mailPrivateKey = null;
		h.getEmail.mockResolvedValue({
			id: 'e1',
			subject: 'Hi',
			textBody: [{ partId: '1' }],
			bodyValues: { '1': { value: '-----BEGIN PGP MESSAGE-----\nx\n-----END PGP MESSAGE-----' } }
		});
		h.mailAccount = 'res-shared';
		script(callTool('start_reply', { email_id: 'e1' }), reply('Reply is open.'));

		try {
			await store.send('reply to it');
		} finally {
			h.mailAccount = null;
		}

		const [, text, html] = vi.mocked(h.compose.openReply as (...a: unknown[]) => void).mock
			.calls[0];
		expect(text).toBeUndefined();
		expect(html).toBeUndefined();
	});

	it('reports a reply to an email that cannot be fetched', async () => {
		const { APIError } = await import('$lib/api/client.js');
		h.getEmail
			.mockRejectedValueOnce(new APIError(404, 'gone'))
			.mockRejectedValueOnce(new Error('offline'));
		script(
			callTool('start_reply', { email_id: 'e1' }),
			callTool('start_reply', { email_id: 'e2' }, 'call_2'),
			reply('Could not.')
		);

		await store.send('reply to both');

		const results = store.messages
			.filter((m) => m.name === 'start_reply')
			.map((m) => JSON.parse(m.content!));
		expect(results.map((r) => r.status)).toEqual(['not_found', 'error']);
		expect(h.compose.openReply).not.toHaveBeenCalled();
	});
});

describe('calendar tools', () => {
	const event = {
		id: 'ev1',
		title: 'Standup',
		start: '2026-10-05T09:00:00Z',
		duration: 'PT30M',
		location: 'Room 1',
		participants: { a: { email: 'bob@example.com' }, b: { name: 'no email' } }
	};

	it('lists events on the selected calendar with computed end times', async () => {
		h.queryCalendarEvents.mockResolvedValue({ events: [event] });
		script(
			callTool('list_events', { from: '2026-10-05T00:00:00Z', to: '2026-10-06T00:00:00Z' }),
			reply('You have standup.')
		);

		await store.send("what's on monday?");

		expect(h.queryCalendarEvents).toHaveBeenCalledWith(
			'cal-1',
			'2026-10-05T00:00:00Z',
			'2026-10-06T00:00:00Z'
		);
		expect(toolResult('list_events')).toMatchObject({
			status: 'ok',
			events: [
				{
					id: 'ev1',
					title: 'Standup',
					start: '2026-10-05T09:00:00Z',
					end: '2026-10-05T09:30:00.000Z',
					location: 'Room 1',
					attendees: ['bob@example.com']
				}
			]
		});
	});

	it('lists nothing when no calendar is selected', async () => {
		h.calendar.selectedCalendarId = null;
		script(
			callTool('list_events', { from: '2026-10-05T00:00:00Z', to: '2026-10-06T00:00:00Z' }),
			reply('Nothing.')
		);
		await store.send('what is on?');
		expect(h.queryCalendarEvents).not.toHaveBeenCalled();
		expect(toolResult('list_events')).toMatchObject({ events: [] });
	});

	it('reports unknown free/busy for addresses that cannot be looked up', async () => {
		h.checkFreeBusy.mockImplementation(async (email: string) => {
			if (email === 'zq2-bix@faralmail.com') return { email, status: 'busy' };
			throw new Error('403 other tenant');
		});
		script(
			callTool('check_freebusy', {
				emails: ['zq2-bix@faralmail.com', 'eve@example.com'],
				from: '2026-10-05T09:00:00Z',
				to: '2026-10-05T10:00:00Z'
			}),
			reply('Bob is busy.')
		);

		await store.send('is bob free?');

		expect(toolResult('check_freebusy')).toMatchObject({
			results: [
				{ email: 'zq2-bix@faralmail.com', status: 'busy' },
				{ email: 'eve@example.com', status: 'unknown' }
			]
		});
	});

	const proposal = {
		title: 'Boiler repair',
		start: '2026-10-05T09:15:00Z',
		end: '2026-10-05T10:00:00Z',
		attendees: ['bob@example.com']
	};

	it('creates an event only after the user confirms, and warns about overlaps', async () => {
		h.queryCalendarEvents.mockResolvedValue({ events: [event] });
		script(callTool('propose_event', proposal), reply('Booked.'));

		const sending = store.send('book the repair');
		await vi.waitFor(() =>
			expect(store.drafts[0]).toMatchObject({ kind: 'event_create', requiresConfirm: true })
		);
		expect(store.drafts[0]).toMatchObject({ conflicts: [expect.objectContaining({ id: 'ev1' })] });
		expect(h.calendar.createEvent).not.toHaveBeenCalled();

		await store.commitEventCreate(store.drafts[0].id);
		await sending;

		expect(h.calendar.createEvent).toHaveBeenCalledWith({
			title: 'Boiler repair',
			start: '2026-10-05T09:15:00Z',
			end: '2026-10-05T10:00:00Z',
			location: undefined,
			description: undefined,
			// The user organizes the meeting, so the scheduler invites the attendees and
			// will fan out a later cancellation.
			organizerCalendarAddress: 'mailto:zq1-alba@faralmail.com',
			participants: {
				organizer: {
					'@type': 'Participant',
					name: 'Alice Example',
					calendarAddress: 'mailto:zq1-alba@faralmail.com',
					roles: { owner: true, chair: true },
					participationStatus: 'accepted',
					expectReply: false
				},
				'bob@example.com': {
					'@type': 'Participant',
					email: 'bob@example.com',
					calendarAddress: 'mailto:bob@example.com',
					sendTo: { imip: 'mailto:bob@example.com' },
					roles: { attendee: true },
					participationStatus: 'needs-action',
					expectReply: true
				}
			}
		});
		expect(store.drafts[0]).toMatchObject({ committed: true, requiresConfirm: false });
		expect(toolResult('propose_event')).toMatchObject({ status: 'created' });

		// A second click does nothing.
		await store.commitEventCreate(store.drafts[0].id);
		expect(h.calendar.createEvent).toHaveBeenCalledTimes(1);
	});

	it('keeps the card open and shows the error when creating fails', async () => {
		h.queryCalendarEvents.mockResolvedValue({ events: [] });
		(h.calendar.createEvent as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			new Error('calendar is read-only')
		);
		script(callTool('propose_event', { ...proposal, attendees: undefined }), reply('Ok.'));

		const sending = store.send('book it');
		await vi.waitFor(() => expect(store.drafts[0]).toMatchObject({ requiresConfirm: true }));
		await store.commitEventCreate(store.drafts[0].id);

		expect(store.error).toBe('calendar is read-only');
		expect(store.drafts[0]).toMatchObject({ requiresConfirm: true, committed: false });

		store.discardEventProposal(store.drafts[0].id);
		await sending;
		expect(toolResult('propose_event')).toMatchObject({ status: 'declined' });
		expect(store.drafts[0]).toMatchObject({ discarded: true, requiresConfirm: false });
	});

	it('applies an event update after confirmation', async () => {
		h.queryCalendarEvents.mockResolvedValue({ events: [event] });
		script(
			callTool('propose_event_update', {
				event_id: 'ev1',
				title: 'Standup (moved)',
				attendees: ['carol@example.com']
			}),
			reply('Updated.')
		);

		const sending = store.send('rename standup');
		await vi.waitFor(() =>
			expect(store.drafts[0]).toMatchObject({ kind: 'event_update', requiresConfirm: true })
		);
		expect(store.drafts[0]).toMatchObject({ eventSummary: { title: 'Standup' } });
		await store.commitEventUpdate(store.drafts[0].id);
		await sending;

		expect(h.calendar.updateEvent).toHaveBeenCalledWith(
			'ev1',
			expect.objectContaining({
				title: 'Standup (moved)',
				organizerCalendarAddress: 'mailto:zq1-alba@faralmail.com',
				participants: {
					organizer: expect.objectContaining({ roles: { owner: true, chair: true } }),
					'carol@example.com': expect.objectContaining({ email: 'carol@example.com' })
				}
			})
		);
		expect(toolResult('propose_event_update')).toMatchObject({ status: 'updated' });
	});

	it('shows a failed update and lets the user keep the event', async () => {
		h.queryCalendarEvents.mockResolvedValue({ events: [event] });
		(h.calendar.updateEvent as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			new Error('conflict')
		);
		script(callTool('propose_event_update', { event_id: 'ev1', location: 'Room 2' }), reply('Ok.'));

		const sending = store.send('move standup');
		await vi.waitFor(() => expect(store.drafts[0]).toMatchObject({ requiresConfirm: true }));
		await store.commitEventUpdate(store.drafts[0].id);
		expect(store.error).toBe('conflict');
		store.discardEventProposal(store.drafts[0].id);
		await sending;
		expect(toolResult('propose_event_update')).toMatchObject({ status: 'declined' });
	});

	it('cancels an event after confirmation, or keeps it', async () => {
		h.queryCalendarEvents.mockResolvedValue({ events: [event] });
		script(callTool('propose_event_cancel', { event_id: 'ev1' }), reply('Cancelled.'));

		const sending = store.send('cancel standup');
		await vi.waitFor(() =>
			expect(store.drafts[0]).toMatchObject({ kind: 'event_cancel', requiresConfirm: true })
		);
		await store.commitEventCancel(store.drafts[0].id);
		await sending;

		// Cancelled (so attendees are told), not just deleted from the user's calendar.
		expect(h.calendar.cancelEvent).toHaveBeenCalledWith('ev1');
		expect(h.calendar.deleteEvent).not.toHaveBeenCalled();
		expect(toolResult('propose_event_cancel')).toMatchObject({ status: 'cancelled' });
	});

	it('shows a failed cancellation', async () => {
		h.queryCalendarEvents.mockResolvedValue({ events: [event] });
		(h.calendar.cancelEvent as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
			new Error('forbidden')
		);
		script(callTool('propose_event_cancel', { event_id: 'ev1' }), reply('Kept.'));

		const sending = store.send('cancel standup');
		await vi.waitFor(() => expect(store.drafts[0]).toMatchObject({ requiresConfirm: true }));
		await store.commitEventCancel(store.drafts[0].id);
		expect(store.error).toBe('forbidden');
		store.discardEventProposal(store.drafts[0].id);
		await sending;
		expect(toolResult('propose_event_cancel')).toMatchObject({ status: 'kept' });
	});
});

describe('switching conversations', () => {
	it('releases a waiting confirm card when the user starts a new conversation', async () => {
		Object.assign(h.compose, { view: 'open', subject: 'Old', body: 'old body' });
		script(callTool('create_draft', { to: [], subject: 'S', body: 'B' }));

		const sending = store.send('draft');
		await vi.waitFor(() => expect(store.drafts[0]).toMatchObject({ requiresConfirm: true }));
		const firstId = store.activeConversationId!;

		await store.startNew();
		expect(store.isStreaming).toBe(false);
		await sending;

		expect(h.flushPending).toHaveBeenCalled();
		expect(store.activeConversationId).not.toBe(firstId);
		// Nothing from the old run lands in the new conversation...
		expect(store.messages.map((m) => m.role)).toEqual(['system']);
		expect(store.error).toBeNull();
		expect(await local.getActiveConversationId()).toBeNull();
		// ...and the run made no further model call once cancelled.
		expect(h.requests).toHaveLength(1);

		// The old conversation keeps its tool call answered, so it can be continued.
		await store.switchTo(firstId);
		expect(store.messages.map((m) => m.role)).toEqual(['system', 'user', 'assistant', 'tool']);
		expect(toolResult('create_draft')).toMatchObject({ status: 'user_dismissed' });
	});

	it('keeps a reply that is still streaming with its own conversation', async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		script(async function* () {
			yield { delta: { content: 'About the boiler' } };
			await gate;
			yield { delta: { content: ', call a plumber.' } };
		});
		const sendingA = store.send('boiler?');
		await vi.waitFor(() => expect(store.streamingContent).toBe('About the boiler'));
		const aId = store.activeConversationId!;

		await store.startNew();
		expect(store.streamingContent).toBe('');

		// The user can talk in the new conversation right away.
		script(reply('Pasta.'));
		await store.send('lunch?');
		const bId = store.activeConversationId!;
		release();
		await sendingA;

		expect(store.activeConversationId).toBe(bId);
		expect(store.messages.slice(1)).toEqual([
			{ role: 'user', content: 'lunch?' },
			{ role: 'assistant', content: 'Pasta.' }
		]);
		expect(store.isStreaming).toBe(false);
		await store.switchTo(aId);
		expect(store.messages.slice(1).map((m) => m.role)).toEqual(['user', 'assistant']);
		expect(store.messages.at(-1)!.content).toContain('About the boiler');
	});

	it('does not bring back a conversation deleted while Amal was working on it', async () => {
		Object.assign(h.compose, { view: 'open', subject: 'Old', body: 'old body' });
		script(callTool('create_draft', { to: [], subject: 'S', body: 'B' }));
		const sending = store.send('draft');
		await vi.waitFor(() => expect(store.drafts[0]).toMatchObject({ requiresConfirm: true }));
		const id = store.activeConversationId!;

		await store.deleteConversation(id);
		await sending;

		expect(await local.getConversation(id)).toBeNull();
		expect(store.summaries).toEqual([]);
		expect(store.isStreaming).toBe(false);
	});

	it('switches between conversations from history', async () => {
		script(reply('About the boiler.'), reply('About lunch.'));
		await store.send('boiler');
		const boilerId = store.activeConversationId!;
		await store.startNew();
		await store.send('lunch');
		const lunchId = store.activeConversationId!;

		expect(store.summaries.map((s) => s.id).sort()).toEqual([boilerId, lunchId].sort());

		store.setView('history');
		await store.switchTo(boilerId);
		expect(store.viewMode).toBe('chat');
		expect(store.messages.at(-1)).toEqual({ role: 'assistant', content: 'About the boiler.' });
		expect(await local.getActiveConversationId()).toBe(boilerId);

		store.setView('history');
		await store.switchTo(boilerId); // already active
		expect(store.viewMode).toBe('chat');
	});

	it('reports a conversation that is no longer available', async () => {
		await store.switchTo('00000000-0000-4000-8000-000000000000');
		expect(store.error).toBe('conversation not found');
	});

	it('deletes a conversation locally and on the server', async () => {
		script(reply('ok'), reply('ok'));
		await store.send('keep me');
		const keepId = store.activeConversationId!;
		await store.startNew();
		await store.send('delete me');
		const deleteId = store.activeConversationId!;

		await store.deleteConversation(deleteId);

		expect(h.deleteRemote).toHaveBeenCalledWith(deleteId);
		expect(await local.getConversation(deleteId)).toBeNull();
		expect(store.summaries.map((s) => s.id)).toEqual([keepId]);
		expect(store.activeConversationId).not.toBe(deleteId);
		expect(store.messages.map((m) => m.role)).toEqual(['system']);
		expect((await local.listIndex()).map((e) => e.id)).toEqual([keepId]);
	});

	it('still deletes locally when the server is unreachable', async () => {
		script(reply('ok'));
		await store.send('delete me');
		const id = store.activeConversationId!;
		h.deleteRemote.mockRejectedValueOnce(new Error('offline'));

		await store.deleteConversation(id);

		expect(await local.getConversation(id)).toBeNull();
		expect(store.summaries).toEqual([]);
	});

	it('renames the active and inactive conversations', async () => {
		script(reply('ok'), reply('ok'));
		await store.send('first');
		const firstId = store.activeConversationId!;
		await store.startNew();
		await store.send('second');

		await store.renameConversation(store.activeConversationId!, '  Second topic  ');
		expect(store.activeTitle).toBe('Second topic');

		h.schedulePush.mockClear();
		await store.renameConversation(firstId, 'First topic');
		expect(store.summaries.find((s) => s.id === firstId)!.title).toBe('First topic');
		expect(h.schedulePush).toHaveBeenCalledWith(firstId);

		await store.renameConversation(firstId, '   ');
		await store.renameConversation('missing-id', 'x');
		expect(store.summaries.find((s) => s.id === firstId)!.title).toBe('First topic');

		await refresh();
		expect(store.summaries.find((s) => s.id === firstId)!.title).toBe('First topic');
	});
});

describe('persistence across a refresh', () => {
	it('restores the active conversation, its cards and the history list', async () => {
		script(callTool('create_draft', { to: [], subject: 'S', body: 'B' }), reply('Done.'));
		await store.send('draft something');
		const id = store.activeConversationId!;
		const before = store.messages;

		await refresh();

		expect(store.activeConversationId).toBe(id);
		expect(store.messages).toEqual(before);
		expect(store.drafts).toHaveLength(1);
		expect(store.summaries.map((s) => s.id)).toEqual([id]);
	});

	it('keeps proposal ids unique after a refresh, so cards open the right draft', async () => {
		script(
			callTool('create_draft', { to: [], subject: 'Before refresh', body: 'one' }),
			reply('Done.')
		);
		await store.send('first draft');

		await refresh();
		script(
			callTool('create_draft', { to: [], subject: 'After refresh', body: 'two' }),
			reply('Done.')
		);
		await store.send('second draft');

		const [oldCard, newCard] = store.drafts;
		expect(newCard.id).not.toBe(oldCard.id);
		store.openDraftInCompose(newCard.id);
		expect(h.compose.openWithDraft).toHaveBeenCalledWith(
			expect.objectContaining({ subject: 'After refresh' })
		);
	});

	it('starts fresh after a refresh when the user had started a new conversation', async () => {
		script(reply('ok'));
		await store.send('old');
		await store.startNew();

		await refresh();

		expect(store.messages.map((m) => m.role)).toEqual(['system']);
		expect(store.summaries).toHaveLength(1);
	});

	it('still opens when the server sync fails', async () => {
		script(reply('ok'));
		await store.send('offline later');
		const id = store.activeConversationId;
		h.syncOnMount.mockRejectedValueOnce(new Error('offline'));

		await refresh();

		expect(store.hydrated).toBe(true);
		expect(store.activeConversationId).toBe(id);
	});

	it('skips conversations it cannot decrypt', async () => {
		script(reply('ok'));
		await store.send('readable');
		await local.putConversation({
			id: 'garbage',
			blob: new Uint8Array(64).buffer,
			createdAt: '2026-01-01T00:00:00Z',
			updatedAt: '2026-01-01T00:00:00Z'
		});

		await refresh();

		expect(store.summaries.map((s) => s.title)).toEqual(['readable']);
	});

	it('forgets everything in memory on lock and comes back on unlock', async () => {
		script(reply('ok'));
		await store.send('secret plans');
		const id = store.activeConversationId;

		store.lock();
		expect(store.messages).toEqual([]);
		expect(store.summaries).toEqual([]);
		expect(store.hydrated).toBe(false);
		expect(store.activeConversationId).toBeNull();

		await store.hydrate();
		expect(store.activeConversationId).toBe(id);
	});

	it('wipes the local cache on logout', async () => {
		script(reply('ok'));
		await store.send('bye');

		await store.wipeLocal();

		expect(await local.listAllConversations()).toEqual([]);
		expect(await local.getActiveConversationId()).toBeNull();
	});

	it('follows changes made in another tab', async () => {
		script(reply('ok'));
		await store.send('shared');
		const id = store.activeConversationId!;

		// Another tab appends a message to the same conversation and saves it.
		const { encryptConversation, decryptConversation } = await import('$lib/agent/crypto.js');
		const rec = (await local.getConversation(id))!;
		const doc = (await decryptConversation(rec.blob))!;
		(doc.messages as ChatMessage[]).push({ role: 'user', content: 'from the other tab' });
		doc.updatedAt = new Date(Date.now() + 1000).toISOString();
		const otherTab = new BroadcastChannel('faral:amal');
		// The other tab writes to the shared IndexedDB and announces it on the channel.
		await local.putConversation({
			...rec,
			blob: await encryptConversation(doc),
			updatedAt: doc.updatedAt
		});
		otherTab.postMessage({ kind: 'updated', conversationId: id });
		await vi.waitFor(() =>
			expect(store.messages.at(-1)).toEqual({ role: 'user', content: 'from the other tab' })
		);

		otherTab.postMessage({ kind: 'deleted', conversationId: id });
		await vi.waitFor(() => expect(store.activeConversationId).not.toBe(id));

		otherTab.postMessage({ kind: 'active-changed' });
		await settle();
		otherTab.close();
	});
});

describe('reply assist', () => {
	it('opens the panel on a fresh conversation grounded in the thread', async () => {
		script(reply('What tone would you like?'));
		await store.startReplyAssist({
			threadSnapshot: {
				subject: 'Boiler',
				messages: [
					{ from: 'Landlord <l@example.com>', date: '2026-10-01', body: 'When can I come by?' }
				]
			}
		});

		expect(store.panelOpen).toBe(true);
		expect(store.messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual([
			'Help me reply to this thread.'
		]);
		expect(JSON.stringify(lastRequest().messages)).toContain('When can I come by?');
		// The thread stays out of the stored log but survives a refresh with the conversation.
		expect(JSON.stringify(store.messages)).not.toContain('When can I come by?');
		await refresh();
		script(reply('Sure.'));
		await store.send('friendly tone');
		expect(JSON.stringify(lastRequest().messages)).toContain('When can I come by?');
	});

	it('does not send anything when the seed message is blank', async () => {
		await store.startReplyAssist({ threadSnapshot: { messages: [] }, seedMessage: '  ' });
		expect(h.requests).toHaveLength(0);
	});
});

describe('panel chrome', () => {
	it('persists open state and width, clamped to the allowed range', async () => {
		expect(store.panelOpen).toBe(false);
		store.togglePanel();
		store.setPanelWidth(5000);
		expect(store.panelWidth).toBe(mod.PANEL_MAX_WIDTH);
		store.setPanelWidth(10);
		expect(store.panelWidth).toBe(mod.PANEL_MIN_WIDTH);
		store.setPanelWidth(612.4);
		expect(JSON.parse(storage.get('faral:amal:panel')!)).toEqual({ open: true, width: 612 });

		await refresh();
		expect(store.panelOpen).toBe(true);
		expect(store.panelWidth).toBe(612);

		store.closePanel();
		expect(store.panelOpen).toBe(false);
		store.openPanel();
		expect(store.panelOpen).toBe(true);
	});

	it('falls back to defaults on unreadable saved chrome', async () => {
		storage.set('faral:amal:panel', '{broken');
		await refresh();
		expect(store.panelOpen).toBe(false);
		expect(store.panelWidth).toBe(400);
		store.setPanelWidth(Number.NaN);
		expect(store.panelWidth).toBe(400);
	});
});

describe('buildParticipants', () => {
	it('names the user as organizer and never lists them as their own attendee', () => {
		const out = mod.buildParticipants(['bob@example.com', 'ZQ1-ALBA@faralmail.com'], {
			email: 'zq1-alba@faralmail.com',
			name: ''
		})!;
		expect(out.organizerCalendarAddress).toBe('mailto:zq1-alba@faralmail.com');
		expect(Object.keys(out.participants)).toEqual(['organizer', 'bob@example.com']);
		expect(out.participants.organizer).toMatchObject({
			name: 'zq1-alba@faralmail.com',
			roles: { owner: true, chair: true },
			expectReply: false
		});
	});

	it('leaves participants alone when there are no attendees', () => {
		expect(mod.buildParticipants(undefined, { email: 'a@x.com' })).toBeUndefined();
		expect(mod.buildParticipants([], { email: 'a@x.com' })).toBeUndefined();
	});

	it('still lists attendees when the user is unknown', () => {
		const out = mod.buildParticipants(['bob@example.com'], null)!;
		expect(out.organizerCalendarAddress).toBeUndefined();
		expect(Object.keys(out.participants)).toEqual(['bob@example.com']);
	});
});

describe('computeEndISO', () => {
	it.each([
		['2026-10-05T09:00:00Z', 'PT1H30M', '2026-10-05T10:30:00.000Z'],
		['2026-10-05T09:00:00Z', 'PT45S', '2026-10-05T09:00:45.000Z'],
		['2026-10-05T09:00:00Z', '-PT15M', '2026-10-05T08:45:00.000Z'],
		['2026-10-05T09:00:00Z', 'P1D', '2026-10-05T09:00:00Z'],
		['2026-10-05T09:00:00Z', undefined, '2026-10-05T09:00:00Z'],
		['not a date', 'PT1H', 'not a date'],
		['', 'PT1H', '']
	])('%s + %s', (start, duration, want) => {
		expect(mod.computeEndISO(start, duration)).toBe(want);
	});
});

// The assistant sends the prompt and readable mail text to the server. With the assistant
// off, a call that reaches the store must not reach the server.
describe('the assistant is off', () => {
	afterEach(() => {
		ai.enabled = true;
	});

	it('sends nothing and says why', async () => {
		ai.enabled = false;
		const { agentStore } = await import('./agent.svelte.js');
		const before = h.turns.length;

		await agentStore.send('Summarize my inbox');

		expect(h.turns.length).toBe(before);
		expect(agentStore.isStreaming).toBe(false);
		expect(agentStore.error).toBe(
			'The assistant is off, so nothing was sent. Turn it on in Settings to use it.'
		);
	});
});

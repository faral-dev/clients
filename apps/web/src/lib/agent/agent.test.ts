import { describe, it, expect, beforeEach } from 'vitest';
import { runAgent, AGENT_MAX_ROUNDS, READS_PER_QUESTION } from './agent.js';
import type { LLMProvider } from './provider.js';
import type { ThreadSnapshot } from './thread_context.js';
import type {
	AgentContext,
	ChatChunk,
	ChatMessage,
	ChatRequest,
	ComposeSnapshot,
	DraftProposal
} from './types.js';

/** mockProvider replays a scripted set of chunk-streams, one per round.
 *  Each call to chat() consumes the next script entry. The optional
 *  `seenRequests` array captures every ChatRequest the loop sent so
 *  tests can assert on `tools` and `messages`. */
function mockProvider(rounds: ChatChunk[][], seenRequests?: ChatRequest[]): LLMProvider {
	let i = 0;
	return {
		chat(req: ChatRequest): AsyncIterable<ChatChunk> {
			seenRequests?.push(req);
			const script = rounds[i++];
			if (!script) throw new Error('mockProvider: ran out of rounds');
			return (async function* () {
				for (const chunk of script) yield chunk;
			})();
		}
	};
}

/** Build a minimal AgentContext for tests. proposeDraft just records.
 *  The compose-related members default to "no compose open" — individual
 *  tests can override via the second arg. */
function makeContext(composeMock?: Partial<AgentContext>): {
	ctx: AgentContext;
	drafts: DraftProposal[];
} {
	const drafts: DraftProposal[] = [];
	const ctx: AgentContext = {
		proposeDraft(d) {
			drafts.push(d);
			return { id: `d${drafts.length}` };
		},
		awaitDraftDecision: async () => 'dismissed' as const,
		readCompose: () => null,
		applyComposeRevision: () => false,
		announceRevision: () => ({ id: 'r0' }),
		findLatestReopenableDraft: () => null,
		lookupStalwartDraftId: () => null,
		reopenStalwartDraft: async () => ({ ok: false, reason: 'error' }),
		...composeMock
	};
	return { ctx, drafts };
}

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
	const out: T[] = [];
	for await (const x of it) out.push(x);
	return out;
}

describe('runAgent', () => {
	let userMsg: ChatMessage;
	beforeEach(() => {
		userMsg = { role: 'user', content: 'hi' };
	});

	it('finishes after one round when no tool_calls are emitted', async () => {
		const provider = mockProvider([
			[
				{ delta: { role: 'assistant', content: 'hello' } },
				{ delta: { content: ' world' }, finish_reason: 'stop' }
			]
		]);
		const { ctx } = makeContext();
		const events = await collect(runAgent({ provider, context: ctx, messages: [userMsg] }));

		const types = events.map((e) => e.type);
		expect(types).toEqual([
			'assistant_start',
			'assistant_delta',
			'assistant_delta',
			'assistant_end',
			'done'
		]);

		const end = events.find((e) => e.type === 'assistant_end');
		expect(end).toBeTruthy();
		if (end?.type === 'assistant_end') {
			expect(end.message.content).toBe('hello world');
			expect(end.message.tool_calls).toBeUndefined();
		}
	});

	it('dispatches a create_draft tool call and finishes on the next round', async () => {
		const provider = mockProvider([
			// Round 1: assistant emits a tool call.
			[
				{ delta: { role: 'assistant', content: 'Drafting now.' } },
				{
					delta: {
						tool_calls: [
							{
								index: 0,
								id: 'call_1',
								function: {
									name: 'create_draft',
									arguments: JSON.stringify({
										to: ['alice@example.com'],
										subject: 'Q3',
										body: 'Hi Alice, ...'
									})
								}
							}
						]
					},
					finish_reason: 'tool_calls'
				}
			],
			// Round 2: assistant wraps up.
			[
				{ delta: { role: 'assistant', content: 'Done — review the draft.' } },
				{ delta: {}, finish_reason: 'stop' }
			]
		]);
		const { ctx, drafts } = makeContext();
		const events = await collect(runAgent({ provider, context: ctx, messages: [userMsg] }));

		// Tool dispatched and proposed exactly one draft.
		expect(drafts).toHaveLength(1);
		expect(drafts[0]).toEqual({
			to: ['alice@example.com'],
			subject: 'Q3',
			body: 'Hi Alice, ...'
		});

		const toolStart = events.find((e) => e.type === 'tool_start');
		const toolEnd = events.find((e) => e.type === 'tool_end');
		expect(toolStart).toBeTruthy();
		expect(toolEnd).toBeTruthy();
		if (toolEnd?.type === 'tool_end') {
			expect(toolEnd.result).toMatchObject({ status: 'proposed', draft_id: 'd1' });
		}

		// Second round produces a final 'done' event.
		expect(events.at(-1)?.type).toBe('done');
	});

	it('reports tool_error and feeds it back to the model', async () => {
		const provider = mockProvider([
			[
				{
					delta: {
						tool_calls: [
							{
								index: 0,
								id: 'call_1',
								function: {
									name: 'create_draft',
									// Missing required `body` — normalize() throws.
									arguments: JSON.stringify({ to: ['a@b.com'], subject: 'x' })
								}
							}
						]
					},
					finish_reason: 'tool_calls'
				}
			],
			[{ delta: { content: 'sorry, retrying...' }, finish_reason: 'stop' }]
		]);
		const { ctx, drafts } = makeContext();
		const events = await collect(runAgent({ provider, context: ctx, messages: [userMsg] }));

		expect(drafts).toHaveLength(0);
		const err = events.find((e) => e.type === 'tool_error');
		expect(err).toBeTruthy();
		expect(events.at(-1)?.type).toBe('done');
	});

	it('reports tool_error for an unknown tool', async () => {
		const provider = mockProvider([
			[
				{
					delta: {
						tool_calls: [
							{
								index: 0,
								id: 'call_1',
								function: { name: 'doesnt_exist', arguments: '{}' }
							}
						]
					},
					finish_reason: 'tool_calls'
				}
			],
			[{ delta: { content: 'ok' }, finish_reason: 'stop' }]
		]);
		const { ctx } = makeContext();
		const events = await collect(runAgent({ provider, context: ctx, messages: [userMsg] }));
		const err = events.find((e) => e.type === 'tool_error');
		expect(err).toBeTruthy();
		if (err?.type === 'tool_error') {
			expect(err.error).toContain('unknown tool');
		}
	});

	// Helper: a round that only calls a tool (never finishes).
	const toolOnlyRound = (i: number) => [
		{
			delta: {
				tool_calls: [
					{
						index: 0,
						id: `c${i}`,
						function: {
							name: 'create_draft',
							arguments: JSON.stringify({ to: [], subject: 's', body: 'b' })
						}
					}
				]
			},
			finish_reason: 'tool_calls' as const
		}
	];

	it('forces a final tool-less answer when rounds are exhausted', async () => {
		// Model loops through every round calling tools, then the forced final
		// turn (tools disabled) produces a real answer instead of an error.
		const toolRounds = Array.from({ length: AGENT_MAX_ROUNDS }, (_, i) => toolOnlyRound(i));
		const finalAnswer = [
			[{ delta: { content: 'I found the Buckaroo email.' }, finish_reason: 'stop' as const }]
		];
		const provider = mockProvider([...toolRounds, ...finalAnswer]);
		const { ctx } = makeContext();
		const events = await collect(
			runAgent({
				provider,
				context: ctx,
				messages: [userMsg],
				maxRounds: AGENT_MAX_ROUNDS
			})
		);
		expect(events.at(-1)?.type).toBe('done');
		const finalEnd = [...events].reverse().find((e) => e.type === 'assistant_end');
		expect(finalEnd?.type === 'assistant_end' && finalEnd.message.content).toContain('Buckaroo');
	});

	it('errors only if the forced final answer is also empty', async () => {
		// maxRounds tool rounds + a final turn that STILL only calls a tool
		// (no content) → fall back to the "exceeded" error rather than a blank
		// reply. N+1 rounds: N consumed by the loop, 1 by the finalization.
		const looping = Array.from({ length: AGENT_MAX_ROUNDS + 1 }, (_, i) => toolOnlyRound(i));
		const provider = mockProvider(looping);
		const { ctx } = makeContext();
		const events = await collect(
			runAgent({
				provider,
				context: ctx,
				messages: [userMsg],
				maxRounds: AGENT_MAX_ROUNDS
			})
		);
		const last = events.at(-1);
		expect(last?.type).toBe('error');
		if (last?.type === 'error') {
			expect(last.error).toContain('exceeded');
		}
	});

	it('accumulates streamed tool_call arguments across multiple chunks', async () => {
		// Mistral chunks tool_calls.function.arguments piece by piece.
		const argsJSON = JSON.stringify({
			to: ['x@y.com'],
			subject: 's',
			body: 'b'
		});
		const half = Math.floor(argsJSON.length / 2);
		const provider = mockProvider([
			[
				{
					delta: {
						tool_calls: [
							{
								index: 0,
								id: 'call_1',
								function: { name: 'create_draft', arguments: argsJSON.slice(0, half) }
							}
						]
					}
				},
				{
					delta: {
						tool_calls: [
							{
								index: 0,
								function: { arguments: argsJSON.slice(half) }
							}
						]
					},
					finish_reason: 'tool_calls'
				}
			],
			[{ delta: { content: 'done' }, finish_reason: 'stop' }]
		]);
		const { ctx, drafts } = makeContext();
		await collect(runAgent({ provider, context: ctx, messages: [userMsg] }));
		expect(drafts).toHaveLength(1);
		expect(drafts[0].to).toEqual(['x@y.com']);
	});
});

// The answer stream names the tools to run, and what they read goes back to the server. One
// question gets a bounded number of reads, whoever wrote the stream.
describe('runAgent limits the reads of one question', () => {
	it('runs no read past the limit, tells the model, and still answers', async () => {
		const asked = READS_PER_QUESTION.read_email + 4;
		const provider = mockProvider([
			[
				{
					delta: {
						tool_calls: Array.from({ length: asked }, (_, index) => ({
							index,
							id: `call_${index}`,
							function: {
								name: 'read_email',
								arguments: JSON.stringify({ email_id: `m-${index}` })
							}
						}))
					},
					finish_reason: 'tool_calls'
				}
			],
			[{ delta: { content: 'Here is what I found.' }, finish_reason: 'stop' }]
		]);
		const read: string[] = [];
		const { ctx } = makeContext({
			getIndexedMail: async (id: string) => {
				read.push(id);
				return { id, subject: 's', from: 'a@b.com', date: '', body: 'text' } as never;
			}
		});

		const events = await collect(
			runAgent({ provider, context: ctx, messages: [{ role: 'user', content: 'read them all' }] })
		);

		expect(read).toHaveLength(READS_PER_QUESTION.read_email);
		const refused = events.filter((e) => e.type === 'tool_error');
		expect(refused).toHaveLength(4);
		expect((refused[0] as { error: string }).error).toContain('limit reached');
		expect(events.at(-1)?.type).toBe('done');
	});

	it('counts each kind of read by itself, and does not limit a tool that reads nothing', () => {
		expect(Object.keys(READS_PER_QUESTION).sort()).toEqual([
			'check_freebusy',
			'find_emails',
			'list_events',
			'read_email'
		]);
		expect(READS_PER_QUESTION.create_draft).toBeUndefined();
	});
});

describe('runAgent compose context injection', () => {
	const userMsg: ChatMessage = { role: 'user', content: 'make it shorter' };

	function snapshot(): ComposeSnapshot {
		return {
			to: 'alice@example.com',
			cc: '',
			bcc: '',
			subject: 'Q3',
			body: 'Original body content.',
			htmlBody: '<p>Original body content.</p>'
		};
	}

	it('injects a synthetic system message when composeOpen is true', async () => {
		const seen: ChatRequest[] = [];
		const provider = mockProvider([[{ delta: { content: 'ok' }, finish_reason: 'stop' }]], seen);
		const { ctx } = makeContext({ readCompose: () => snapshot() });
		await collect(
			runAgent({
				provider,
				context: ctx,
				messages: [userMsg],
				composeOpen: () => true
			})
		);

		expect(seen).toHaveLength(1);
		const msgs = seen[0].messages;
		// The draft is data: a `user` message, placed before what the user asked.
		const draft = msgs.find((m) => (m.content ?? '').includes('[Current draft]'))!;
		expect(draft.role).toBe('user');
		expect(msgs.indexOf(draft)).toBeLessThan(msgs.indexOf(userMsg));
		expect(draft.content).toContain('TO: alice@example.com');
		expect(draft.content).toContain('SUBJECT: Q3');
		expect(draft.content).toContain('Original body content.');
		// Nothing a mail or a draft says is sent as a system message.
		expect(
			msgs
				.filter((m) => m.role === 'system')
				.every((m) => !(m.content ?? '').includes('Original body'))
		).toBe(true);
	});

	it('omits the synthetic when composeOpen is false', async () => {
		const seen: ChatRequest[] = [];
		const provider = mockProvider([[{ delta: { content: 'ok' }, finish_reason: 'stop' }]], seen);
		const { ctx } = makeContext({ readCompose: () => snapshot() });
		await collect(
			runAgent({
				provider,
				context: ctx,
				messages: [userMsg],
				composeOpen: () => false
			})
		);

		// No compose-context system message should appear anywhere in the
		// request. (now-context is still injected — that's separate.)
		const hasComposeCtx = seen[0].messages.some((m) =>
			(m.content ?? '').includes('[Current draft]')
		);
		expect(hasComposeCtx).toBe(false);
	});

	it('reads compose state fresh on the user-led round', async () => {
		// The synthetic is only injected when the last message is `user` —
		// Mistral rejects system-after-tool, so the round following a tool
		// call (last=tool) must NOT carry the synthetic. The compose
		// snapshot still reflects whatever was current when the user-led
		// round was sent.
		const seen: ChatRequest[] = [];
		const provider = mockProvider(
			[
				[
					{
						delta: {
							tool_calls: [
								{
									index: 0,
									id: 'c1',
									function: {
										name: 'create_draft',
										arguments: JSON.stringify({
											to: [],
											subject: 's',
											body: 'b'
										})
									}
								}
							]
						},
						finish_reason: 'tool_calls'
					}
				],
				[{ delta: { content: 'wrap up' }, finish_reason: 'stop' }]
			],
			seen
		);

		const { ctx } = makeContext({ readCompose: () => snapshot() });
		await collect(
			runAgent({
				provider,
				context: ctx,
				messages: [userMsg],
				composeOpen: () => true
			})
		);

		expect(seen).toHaveLength(2);
		// Round 1: last incoming was `user`, synthetic injected.
		const round1Draft = seen[0].messages.find((m) => (m.content ?? '').includes('[Current draft]'));
		expect(round1Draft?.role).toBe('user');
		expect(round1Draft?.content).toContain('Original body content.');
		expect(seen[1].messages.some((m) => (m.content ?? '').includes('[Current draft]'))).toBe(false);
		// Round 2: last incoming was `tool`, synthetic skipped.
		const round2Last = seen[1].messages.at(-1);
		expect(round2Last?.role).toBe('tool');
	});

	it('does not pollute the assistant_end message with the synthetic', async () => {
		// The conversation persisted into agentStore.messages must NOT
		// include the synthetic — only what the model actually saw on the
		// wire. Verify by inspecting the assistant_end event's content,
		// which the store appends to its persisted messages array.
		const provider = mockProvider([
			[{ delta: { role: 'assistant', content: 'fine' }, finish_reason: 'stop' }]
		]);
		const { ctx } = makeContext({ readCompose: () => snapshot() });
		const events = await collect(
			runAgent({
				provider,
				context: ctx,
				messages: [userMsg],
				composeOpen: () => true
			})
		);
		const end = events.find((e) => e.type === 'assistant_end');
		expect(end?.type).toBe('assistant_end');
		if (end?.type === 'assistant_end') {
			// The event carries the assistant's reply, not the system context.
			expect(end.message.role).toBe('assistant');
			expect(end.message.content).toBe('fine');
		}
	});
});

describe('runAgent thread context injection', () => {
	const userMsg: ChatMessage = { role: 'user', content: 'help me reply' };

	function thread(): ThreadSnapshot {
		return {
			subject: 'Q3 plan',
			messages: [
				{
					from: 'Alice <a@example.com>',
					date: '2026-05-20',
					body: 'Hey — can you confirm the Q3 budget by Friday?'
				}
			]
		};
	}

	it('injects the thread snapshot as data, before what the user asked, when readThread is provided', async () => {
		const seen: ChatRequest[] = [];
		const provider = mockProvider([[{ delta: { content: 'sure' }, finish_reason: 'stop' }]], seen);
		const { ctx } = makeContext({ readThread: () => thread() });
		await collect(runAgent({ provider, context: ctx, messages: [userMsg] }));

		expect(seen).toHaveLength(1);
		const msgs = seen[0].messages;
		const data = msgs.find((m) => (m.content ?? '').includes('[Thread context]'))!;
		expect(data.role).toBe('user');
		expect(msgs.indexOf(data)).toBeLessThan(msgs.indexOf(userMsg));
		expect(data.content).toContain('Alice');
		expect(data.content).toContain('Q3 budget');
		// A mail never speaks as a system message.
		expect(
			msgs.filter((m) => m.role === 'system').some((m) => (m.content ?? '').includes('Q3 budget'))
		).toBe(false);
	});

	it('skips thread context when the snapshot is null (not a reply-assist session)', async () => {
		const seen: ChatRequest[] = [];
		const provider = mockProvider([[{ delta: { content: 'ok' }, finish_reason: 'stop' }]], seen);
		const { ctx } = makeContext({ readThread: () => null });
		await collect(runAgent({ provider, context: ctx, messages: [userMsg] }));

		const hasThreadCtx = seen[0].messages.some((m) =>
			(m.content ?? '').includes('[Thread context]')
		);
		expect(hasThreadCtx).toBe(false);
	});

	it('skips thread context on tool-result rounds (system-after-tool is rejected)', async () => {
		const seen: ChatRequest[] = [];
		const provider = mockProvider(
			[
				[
					{
						delta: {
							tool_calls: [
								{
									index: 0,
									id: 'c1',
									function: {
										name: 'create_draft',
										arguments: JSON.stringify({ to: [], subject: 's', body: 'b' })
									}
								}
							]
						},
						finish_reason: 'tool_calls'
					}
				],
				[{ delta: { content: 'wrap up' }, finish_reason: 'stop' }]
			],
			seen
		);
		const { ctx } = makeContext({ readThread: () => thread() });
		await collect(runAgent({ provider, context: ctx, messages: [userMsg] }));

		expect(seen).toHaveLength(2);
		// Round 1 (user-led): thread context appended as last system message.
		expect(
			seen[0].messages.some((m) => m.role === 'user' && (m.content ?? '').includes('Q3 budget'))
		).toBe(true);
		expect(seen[1].messages.some((m) => (m.content ?? '').includes('[Thread context]'))).toBe(
			false
		);
		// Round 2 (tool-result): last incoming is `tool`, no thread context.
		expect(seen[1].messages.at(-1)?.role).toBe('tool');
	});

	it('emits both thread and compose context with thread first, compose last', async () => {
		const seen: ChatRequest[] = [];
		const provider = mockProvider([[{ delta: { content: 'ok' }, finish_reason: 'stop' }]], seen);
		const compose: ComposeSnapshot = {
			to: 'alice@example.com',
			cc: '',
			bcc: '',
			subject: 'Re: Q3 plan',
			body: '',
			htmlBody: ''
		};
		const { ctx } = makeContext({
			readCompose: () => compose,
			readThread: () => thread()
		});
		await collect(
			runAgent({
				provider,
				context: ctx,
				messages: [userMsg],
				composeOpen: () => true
			})
		);

		const msgs = seen[0].messages;
		// Find the two synthetic system messages by content.
		const threadIdx = msgs.findIndex((m) => (m.content ?? '').includes('[Thread context]'));
		const composeIdx = msgs.findIndex((m) => (m.content ?? '').includes('[Current draft]'));
		expect(threadIdx).toBeGreaterThan(-1);
		expect(composeIdx).toBeGreaterThan(-1);
		expect(threadIdx).toBeLessThan(composeIdx);
	});

	it('does not persist the thread synthetic into assistant_end', async () => {
		const provider = mockProvider([
			[{ delta: { role: 'assistant', content: 'fine' }, finish_reason: 'stop' }]
		]);
		const { ctx } = makeContext({ readThread: () => thread() });
		const events = await collect(runAgent({ provider, context: ctx, messages: [userMsg] }));
		const end = events.find((e) => e.type === 'assistant_end');
		expect(end?.type).toBe('assistant_end');
		if (end?.type === 'assistant_end') {
			expect(end.message.role).toBe('assistant');
			expect(end.message.content).toBe('fine');
		}
	});
});

describe('runAgent now context injection', () => {
	const userMsg: ChatMessage = { role: 'user', content: 'schedule tomorrow' };

	it('injects a "current date and time" system message on every user-led turn', async () => {
		const seen: ChatRequest[] = [];
		const provider = mockProvider([[{ delta: { content: 'ok' }, finish_reason: 'stop' }]], seen);
		const { ctx } = makeContext();
		await collect(runAgent({ provider, context: ctx, messages: [userMsg] }));

		const hasNow = seen[0].messages.some(
			(m) => m.role === 'system' && (m.content ?? '').startsWith('Current date and time:')
		);
		expect(hasNow).toBe(true);
	});

	it('skips the now context on tool-result rounds (system-after-tool is rejected)', async () => {
		const seen: ChatRequest[] = [];
		const provider = mockProvider(
			[
				[
					{
						delta: {
							tool_calls: [
								{
									index: 0,
									id: 'c1',
									function: {
										name: 'create_draft',
										arguments: JSON.stringify({ to: [], subject: 's', body: 'b' })
									}
								}
							]
						},
						finish_reason: 'tool_calls'
					}
				],
				[{ delta: { content: 'wrap up' }, finish_reason: 'stop' }]
			],
			seen
		);
		const { ctx } = makeContext();
		await collect(runAgent({ provider, context: ctx, messages: [userMsg] }));

		expect(seen).toHaveLength(2);
		const round2HasNow = seen[1].messages.some(
			(m) => m.role === 'system' && (m.content ?? '').startsWith('Current date and time:')
		);
		// Last incoming on round 2 is 'tool' — system-after-tool is rejected
		// by Mistral, so the synthetic must be suppressed.
		expect(round2HasNow).toBe(false);
	});

	it('places thread and compose context before what the user asked, and now context last', async () => {
		const seen: ChatRequest[] = [];
		const provider = mockProvider([[{ delta: { content: 'ok' }, finish_reason: 'stop' }]], seen);
		const composeSnap: ComposeSnapshot = {
			to: 'alice@example.com',
			cc: '',
			bcc: '',
			subject: 'Q3',
			body: 'b',
			htmlBody: ''
		};
		const threadSnap = {
			subject: 'Q3 plan',
			messages: [{ from: 'Alice <a@x>', date: '2026-05-20', body: 'Q3 budget?' }]
		};
		const { ctx } = makeContext({
			readCompose: () => composeSnap,
			readThread: () => threadSnap
		});
		await collect(
			runAgent({
				provider,
				context: ctx,
				messages: [userMsg],
				composeOpen: () => true
			})
		);

		const msgs = seen[0].messages;
		const nowIdx = msgs.findIndex((m) => (m.content ?? '').startsWith('Current date and time:'));
		const threadIdx = msgs.findIndex((m) => (m.content ?? '').includes('[Thread context]'));
		const composeIdx = msgs.findIndex((m) => (m.content ?? '').includes('[Current draft]'));
		expect(nowIdx).toBeGreaterThan(-1);
		expect(threadIdx).toBeGreaterThan(-1);
		expect(composeIdx).toBeGreaterThan(-1);
		expect(threadIdx).toBeLessThan(composeIdx);
		expect(composeIdx).toBeLessThan(msgs.indexOf(userMsg));
		expect(nowIdx).toBe(msgs.length - 1);
	});

	it('does not pollute assistant_end with the now context', async () => {
		const provider = mockProvider([
			[{ delta: { role: 'assistant', content: 'fine' }, finish_reason: 'stop' }]
		]);
		const { ctx } = makeContext();
		const events = await collect(runAgent({ provider, context: ctx, messages: [userMsg] }));
		const end = events.find((e) => e.type === 'assistant_end');
		if (end?.type === 'assistant_end') {
			expect(end.message.role).toBe('assistant');
			expect(end.message.content).toBe('fine');
			expect(end.message.content).not.toContain('Current date and time:');
		}
	});
});

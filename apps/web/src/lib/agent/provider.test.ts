import { setLocale } from '@faral/i18n';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const h = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock('$lib/api/client.js', () => ({ authFetch: h.authFetch }));

import { AgentRequestError, MistralProvider, toMistralRequest } from './provider.js';
import type { ChatChunk, ChatRequest } from './types.js';

/** A streamed body that delivers the given byte chunks one read at a time. */
function streamOf(parts: string[], onCancel?: () => void): ReadableStream<Uint8Array> {
	const enc = new TextEncoder();
	let i = 0;
	return new ReadableStream<Uint8Array>({
		pull(controller) {
			if (i < parts.length) controller.enqueue(enc.encode(parts[i++]));
			else controller.close();
		},
		cancel() {
			onCancel?.();
		}
	});
}

function data(payload: unknown): string {
	return `data: ${JSON.stringify(payload)}\n\n`;
}

async function collect(it: AsyncIterable<ChatChunk>): Promise<ChatChunk[]> {
	const out: ChatChunk[] = [];
	for await (const c of it) out.push(c);
	return out;
}

const REQ: ChatRequest = {
	model: 'mistral-medium-latest',
	messages: [{ role: 'user', content: 'hi' }]
};

describe('MistralProvider.chat', () => {
	beforeEach(() => {
		h.authFetch.mockReset();
	});

	it('posts the wire-shaped request to the Faral proxy, never to the provider directly', async () => {
		h.authFetch.mockResolvedValue(new Response(streamOf(['data: [DONE]\n\n'])));
		const ctl = new AbortController();

		await collect(new MistralProvider().chat(REQ, ctl.signal));

		expect(h.authFetch).toHaveBeenCalledTimes(1);
		const [url, init] = h.authFetch.mock.calls[0];
		expect(url).toBe('/api/agent/chat');
		expect(init.method).toBe('POST');
		expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
		expect(init.signal).toBe(ctl.signal);
		expect(JSON.parse(init.body)).toEqual(toMistralRequest(REQ));
		expect(JSON.stringify(init)).not.toMatch(/api\.mistral\.ai|Bearer/);
	});

	it('yields content deltas, tool-call fragments and the finish reason', async () => {
		h.authFetch.mockResolvedValue(
			new Response(
				streamOf([
					data({ choices: [{ delta: { role: 'assistant', content: 'Sure' } }] }),
					data({ choices: [{ delta: { content: ', on it.' } }] }),
					data({
						choices: [
							{
								delta: {
									tool_calls: [
										{
											index: 0,
											id: 'call_1',
											function: { name: 'create_draft', arguments: '{"to":' }
										}
									]
								}
							}
						]
					}),
					data({
						choices: [
							{
								delta: { tool_calls: [{ index: 0, function: { arguments: '[]}' } }] },
								finish_reason: 'tool_calls'
							}
						]
					}),
					'data: [DONE]\n\n'
				])
			)
		);

		const chunks = await collect(new MistralProvider().chat(REQ));

		expect(chunks).toEqual([
			{
				delta: { role: 'assistant', content: 'Sure', tool_calls: undefined },
				finish_reason: undefined
			},
			{
				delta: { role: undefined, content: ', on it.', tool_calls: undefined },
				finish_reason: undefined
			},
			{
				delta: {
					role: undefined,
					content: undefined,
					tool_calls: [
						{ index: 0, id: 'call_1', function: { name: 'create_draft', arguments: '{"to":' } }
					]
				},
				finish_reason: undefined
			},
			{
				delta: {
					role: undefined,
					content: undefined,
					tool_calls: [{ index: 0, function: { arguments: '[]}' } }]
				},
				finish_reason: 'tool_calls'
			}
		]);
	});

	it('reassembles lines split across reads and tolerates CRLF, comments and junk', async () => {
		const line = JSON.stringify({ choices: [{ delta: { content: 'héllo wörld' } }] });
		h.authFetch.mockResolvedValue(
			new Response(
				streamOf([
					': keep-alive comment\r\n',
					'event: message\r\n',
					'data: {not json}\r\n\r\n',
					'data: {"id":"no-choices"}\n\n',
					'data:    \n\n',
					`data: ${line.slice(0, 17)}`,
					`${line.slice(17)}\r\n\r\n`,
					'data: [DONE]'
				])
			)
		);

		const chunks = await collect(new MistralProvider().chat(REQ));

		expect(chunks.map((c) => c.delta.content)).toEqual(['héllo wörld']);
	});

	it('surfaces a refused request with its status and message', async () => {
		h.authFetch.mockResolvedValue(
			new Response('{"error":"daily token cap reached"}', { status: 429 })
		);

		const err = await collect(new MistralProvider().chat(REQ)).catch((e) => e);

		expect(err).toBeInstanceOf(AgentRequestError);
		expect(err.status).toBe(429);
		expect(err.message).toBe('{"error":"daily token cap reached"}');
		expect(err.name).toBe('AgentRequestError');
	});

	it('falls back to the status text when the error body is empty', async () => {
		h.authFetch.mockResolvedValue(new Response('', { status: 502, statusText: 'Bad Gateway' }));
		const err = await collect(new MistralProvider().chat(REQ)).catch((e) => e);
		expect(err).toMatchObject({ status: 502, message: 'Bad Gateway' });
	});

	it('fails clearly when the response has no body', async () => {
		h.authFetch.mockResolvedValue(new Response(null, { status: 200 }));
		const err = await collect(new MistralProvider().chat(REQ)).catch((e) => e);
		expect(err).toMatchObject({
			name: 'AgentRequestError',
			status: 0,
			message: 'no response body'
		});
	});

	it('stops reading and releases the stream when the user aborts', async () => {
		const cancelled = vi.fn();
		const ctl = new AbortController();
		h.authFetch.mockResolvedValue(
			new Response(
				streamOf(
					[
						data({ choices: [{ delta: { content: 'one' } }] }),
						data({ choices: [{ delta: { content: 'two' } }] }),
						data({ choices: [{ delta: { content: 'three' } }] })
					],
					cancelled
				)
			)
		);

		const seen: string[] = [];
		for await (const c of new MistralProvider().chat(REQ, ctl.signal)) {
			seen.push(c.delta.content!);
			ctl.abort();
		}

		expect(seen).toEqual(['one']);
		expect(cancelled).toHaveBeenCalled();
	});

	it('releases the stream when the consumer stops early', async () => {
		const cancelled = vi.fn();
		h.authFetch.mockResolvedValue(
			new Response(
				streamOf(
					[
						data({ choices: [{ delta: { content: 'a' } }] }),
						data({ choices: [{ delta: { content: 'b' } }] })
					],
					cancelled
				)
			)
		);

		for await (const c of new MistralProvider().chat(REQ)) {
			expect(c.delta.content).toBe('a');
			break;
		}
		expect(cancelled).toHaveBeenCalled();
	});
});

// Lock the exact wire shape Mistral validates against. Mistral (and any
// OpenAI-compatible API) expects every tool to live inside
// `{ type: 'function', function: { ... } }`, and every assistant
// `tool_calls[i]` to follow the same wrapper. The bug that motivated this
// test: we sent a bare `{ name, description, parameters }` and Mistral
// 422'd with "Tool.function: Field required".
describe('toMistralRequest', () => {
	it('passes through a simple user-only request unchanged in shape', () => {
		const req: ChatRequest = {
			model: 'mistral-medium-latest',
			messages: [{ role: 'user', content: 'hi' }]
		};
		const wire = toMistralRequest(req) as { messages: unknown[]; stream: boolean };
		expect(wire.stream).toBe(true);
		expect(wire.messages).toEqual([{ role: 'user', content: 'hi' }]);
	});

	it('wraps assistant tool_calls in the function-discriminator shape', () => {
		const req: ChatRequest = {
			model: 'mistral-medium-latest',
			messages: [
				{ role: 'user', content: 'draft email' },
				{
					role: 'assistant',
					content: '',
					tool_calls: [
						{
							id: 'call_1',
							name: 'create_draft',
							arguments: '{"to":["a@b.com"],"subject":"x","body":"y"}'
						}
					]
				},
				{
					role: 'tool',
					tool_call_id: 'call_1',
					name: 'create_draft',
					content: '{"status":"proposed"}'
				}
			]
		};
		const wire = toMistralRequest(req) as {
			messages: Array<{
				role: string;
				tool_calls?: Array<{
					id: string;
					type: string;
					function: { name: string; arguments: string };
				}>;
			}>;
		};

		const assistant = wire.messages[1];
		expect(assistant.role).toBe('assistant');
		expect(assistant.tool_calls).toHaveLength(1);
		const tc = assistant.tool_calls![0];
		expect(tc.id).toBe('call_1');
		expect(tc.type).toBe('function');
		expect(tc.function.name).toBe('create_draft');
		expect(tc.function.arguments).toContain('"subject":"x"');

		// Tool message stays as-is.
		expect(wire.messages[2]).toEqual({
			role: 'tool',
			tool_call_id: 'call_1',
			name: 'create_draft',
			content: '{"status":"proposed"}'
		});
	});

	it('leaves assistant messages without tool_calls untouched', () => {
		const req: ChatRequest = {
			model: 'm',
			messages: [{ role: 'assistant', content: 'just text' }]
		};
		const wire = toMistralRequest(req) as { messages: unknown[] };
		expect(wire.messages).toEqual([{ role: 'assistant', content: 'just text' }]);
	});
});

it('translates AI policy refusals instead of displaying API codes', async () => {
	setLocale('nl-NL');
	try {
		h.authFetch.mockResolvedValue(new Response('{"error":"ai_disabled"}', { status: 403 }));
		await expect(collect(new MistralProvider().chat(REQ))).rejects.toThrow(
			'AI is uitgeschakeld voor je account.'
		);
		h.authFetch.mockResolvedValue(
			new Response('{"error":"ai_policy_unavailable"}', { status: 503 })
		);
		await expect(collect(new MistralProvider().chat(REQ))).rejects.toThrow(
			'De AI-instelling kon niet worden geladen of opgeslagen.'
		);
	} finally {
		setLocale('en');
	}
});

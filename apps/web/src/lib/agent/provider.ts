import { translate } from '@faral/i18n';
import { authFetch } from '$lib/api/client.js';
import type { ChatChunk, ChatMessage, ChatRequest } from './types.js';

/**
 * LLMProvider is the seam between the agent loop and the actual model
 * provider. Adding a new backend (Anthropic, local Ollama, etc.) means
 * writing one of these and routing the agent at it; the loop, the tools,
 * and the UI don't change.
 */
export interface LLMProvider {
	chat(req: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatChunk>;
}

/**
 * MistralProvider talks to Faral's /api/agent/chat proxy, which forwards
 * to Mistral and meters usage. The browser never holds the Mistral API key.
 */
export class MistralProvider implements LLMProvider {
	async *chat(req: ChatRequest, signal?: AbortSignal): AsyncIterable<ChatChunk> {
		const resp = await authFetch('/api/agent/chat', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(toMistralRequest(req)),
			signal
		});
		if (!resp.ok) {
			const text = await resp.text().catch(() => '');
			let code = '';
			try {
				code = JSON.parse(text).error;
			} catch {
				/* existing provider error */
			}
			if (code === 'ai_disabled')
				throw new AgentRequestError(resp.status, translate('ai.disabled'));
			if (code === 'ai_policy_unavailable')
				throw new AgentRequestError(resp.status, translate('ai.error'));
			throw new AgentRequestError(resp.status, text || resp.statusText);
		}
		if (!resp.body) {
			throw new AgentRequestError(0, 'no response body');
		}

		yield* parseSSE(resp.body, signal);
	}
}

export class AgentRequestError extends Error {
	constructor(
		public readonly status: number,
		message: string
	) {
		super(message);
		this.name = 'AgentRequestError';
	}
}

/**
 * parseSSE consumes a `text/event-stream` response and yields parsed
 * ChatChunks. Mistral emits one `data: {...}` line per delta plus a
 * terminating `data: [DONE]` line. We tolerate stray whitespace and skip
 * lines that fail to parse — schema drift on the upstream shouldn't
 * crash the consumer.
 */
async function* parseSSE(
	body: ReadableStream<Uint8Array>,
	signal?: AbortSignal
): AsyncIterable<ChatChunk> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = '';

	try {
		while (!signal?.aborted) {
			const { value, done } = await reader.read();
			if (done) break;
			buffer += decoder.decode(value, { stream: true });

			// SSE events are delimited by blank lines; we yield one chunk per
			// `data:` payload we successfully parse.
			let nl: number;
			while ((nl = buffer.indexOf('\n')) !== -1) {
				const line = buffer.slice(0, nl).replace(/\r$/, '');
				buffer = buffer.slice(nl + 1);
				if (!line.startsWith('data: ')) continue;
				const payload = line.slice('data: '.length).trim();
				if (!payload || payload === '[DONE]') continue;
				try {
					const parsed = JSON.parse(payload) as MistralStreamPayload;
					const chunk = chunkFromMistral(parsed);
					if (chunk) yield chunk;
				} catch {
					// Skip malformed lines; the upstream may add fields we don't know.
				}
			}
		}
	} finally {
		try {
			await reader.cancel();
		} catch {
			// nothing to do
		}
	}
}

// --- Mistral wire shape (the bits we read) ---

interface MistralStreamPayload {
	choices?: Array<{
		delta?: {
			role?: string;
			content?: string;
			tool_calls?: Array<{
				index: number;
				id?: string;
				function?: { name?: string; arguments?: string };
			}>;
		};
		finish_reason?: string | null;
	}>;
}

function chunkFromMistral(p: MistralStreamPayload): ChatChunk | null {
	const choice = p.choices?.[0];
	if (!choice) return null;
	const delta = choice.delta ?? {};
	return {
		delta: {
			role: delta.role as ChatChunk['delta']['role'],
			content: delta.content,
			tool_calls: delta.tool_calls
		},
		finish_reason: choice.finish_reason ?? undefined
	};
}

/**
 * toMistralRequest reshapes the agent's internal ChatRequest into the exact
 * payload Mistral / OpenAI-compatible APIs expect: tool_calls on assistant
 * messages get wrapped in `{ id, type: 'function', function: { name,
 * arguments } }`. Tool definitions are already wrapped by the registry.
 *
 * Kept here (rather than at the call site) so every wire concern lives in
 * the provider — when we add an Anthropic provider later, that one can
 * shape messages differently without touching the agent loop.
 */
export function toMistralRequest(req: ChatRequest): unknown {
	return {
		...req,
		stream: true,
		messages: req.messages.map(messageToMistral)
	};
}

function messageToMistral(m: ChatMessage): unknown {
	if (m.role !== 'assistant' || !m.tool_calls?.length) {
		return m;
	}
	return {
		role: m.role,
		content: m.content ?? '',
		tool_calls: m.tool_calls.map((tc) => ({
			id: tc.id,
			type: 'function',
			function: { name: tc.name, arguments: tc.arguments }
		}))
	};
}

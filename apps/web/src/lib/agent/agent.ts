import { findTool, toolDefinitions } from './registry.js';
import { buildComposeContextMessage } from './compose_context.js';
import { buildThreadContextMessage } from './thread_context.js';
import { buildNowContextMessage } from './now_context.js';
import type { AgentContext, ChatChunk, ChatMessage, ChatRequest, ToolCall } from './types.js';
import type { LLMProvider } from './provider.js';

/** Hard cap on tool-call rounds — protects against the model getting stuck
 *  in a loop or our prompt being misread. v1 needs at most 1 round. */
export const AGENT_MAX_ROUNDS = 4;

/** Default model — kept here so v1 callers don't have to think about it. */
export const AGENT_DEFAULT_MODEL = 'mistral-medium-latest';

/**
 * Events the agent emits to the UI as it runs. Not all callers need every
 * event, but having one stream keeps the contract simple — the chat panel
 * subscribes once and decides what to render.
 */
export type AgentEvent =
	| { type: 'assistant_start' }
	| { type: 'assistant_delta'; content: string }
	| { type: 'assistant_end'; message: ChatMessage }
	| { type: 'tool_start'; call: ToolCall }
	| { type: 'tool_end'; call: ToolCall; result: unknown }
	| { type: 'tool_error'; call: ToolCall; error: string }
	| { type: 'done' }
	| { type: 'error'; error: string };

export interface RunAgentOptions {
	provider: LLMProvider;
	context: AgentContext;
	messages: ChatMessage[];
	model?: string;
	signal?: AbortSignal;
	maxRounds?: number;
	/** Snapshot of compose state for the *upcoming* turn. Read fresh each
	 *  iteration so a compose that opens or closes mid-conversation
	 *  toggles tool availability on the next round. */
	composeOpen?: () => boolean;
	/** Snapshot of "are there any reopenable drafts in this conversation"
	 *  for the upcoming turn. Read fresh each iteration so a draft that
	 *  was just created becomes reopenable on the next round, and a draft
	 *  that just got opened (compose now open) drops out of the filter. */
	hasReopenableDrafts?: () => boolean;
}

/**
 * How often a tool that reads the person's mail or calendar may run for one question.
 *
 * The answer stream names the tools to run, and their results (decrypted content) go back to
 * the server with the next request. The stream is written by the model, and a mail that the
 * model reads can ask it for more; a server that lies could write the stream itself. One
 * question therefore gets a bounded number of reads. A call past the limit is not run; the
 * model is told, and answers with what it has. Each mail that is read is shown in the panel.
 */
export const READS_PER_QUESTION: Record<string, number> = {
	read_email: 8,
	find_emails: 6,
	list_events: 6,
	check_freebusy: 6
};

/**
 * Runs the multi-round agent loop:
 *   1. Stream assistant response.
 *   2. If it ended with tool_calls, execute them locally and append the
 *      results.
 *   3. Loop until the assistant finishes without a tool call (or we hit the
 *      round cap).
 *
 * Returns the final messages array (mutated copy of the input plus
 * everything that happened during the run). The caller stores this back
 * into its conversation state.
 */
export async function* runAgent(opts: RunAgentOptions): AsyncIterable<AgentEvent> {
	const messages: ChatMessage[] = [...opts.messages];
	const model = opts.model ?? AGENT_DEFAULT_MODEL;
	const maxRounds = opts.maxRounds ?? AGENT_MAX_ROUNDS;
	// How often each reading tool ran for this question.
	const reads: Record<string, number> = {};

	for (let round = 0; round < maxRounds; round++) {
		const composeOpen = opts.composeOpen ? opts.composeOpen() : false;
		const hasReopenableDrafts = opts.hasReopenableDrafts ? opts.hasReopenableDrafts() : false;
		// Per-round synthetic context: appended to the request body but NOT
		// persisted into the local `messages` array, so the saved
		// conversation log stays free of state dumps that would rot once
		// the draft changes. Read fresh each round so a draft edited
		// between user turns is reflected in the next request.
		//
		// Only inject when the last message is `user` — Mistral rejects a
		// system message after `tool` ("Unexpected role 'system' after
		// role 'tool'"). Tool-result rounds don't need the synthetic
		// anyway: the previous round already saw it, and the model is
		// consuming a tool result rather than reacting to fresh user
		// input.
		const lastMsg = messages[messages.length - 1];
		const userLed = lastMsg?.role === 'user';
		// Now context: every user-led turn carries a fresh "current
		// instant" system message so the model can resolve "tomorrow",
		// "next Friday" etc. against today rather than its training
		// cut-off. Re-evaluated each round so a long-running conversation
		// stays correct across day boundaries.
		const nowContext = userLed ? buildNowContextMessage() : null;
		const composeContext =
			composeOpen && userLed ? buildComposeContextMessage(opts.context.readCompose()) : null;
		// Thread context: also gated on the system-after-tool restriction
		// (userLed), but independent of composeOpen — the snapshot stays
		// valid even after the user closes compose, since it's frozen at
		// assist-session start. readThread is optional on the context;
		// when absent (i.e. not a reply-assist session) this is a no-op.
		const threadContext = userLed
			? buildThreadContextMessage(opts.context.readThread?.() ?? null)
			: null;
		// Defensive copy: the request body escapes into the provider (and
		// any logging / telemetry it threads through). If we passed
		// `messages` directly, the loop's later push of the assistant turn
		// would retroactively mutate already-sent state.
		const requestMessages = [...messages];
		// The thread and the draft are data that other people may have written. They go in
		// as `user` messages placed before what the user just asked, thread first and the
		// draft after it, so the user's own words are the last thing said. They are never
		// `system` messages: a mail must not speak with the voice of an instruction.
		// (Both are set only on a user-led round, so the last message is the user's.)
		const data = [threadContext, composeContext].filter((m): m is ChatMessage => m !== null);
		if (data.length > 0) requestMessages.splice(requestMessages.length - 1, 0, ...data);
		// The current instant comes last; it is the app's own statement.
		if (nowContext) requestMessages.push(nowContext);
		const request: ChatRequest = {
			model,
			messages: requestMessages,
			tools: toolDefinitions({ composeOpen, hasReopenableDrafts }),
			tool_choice: 'auto',
			stream: true
		};

		yield { type: 'assistant_start' };
		const assistant: ChatMessage = { role: 'assistant', content: '', tool_calls: [] };
		const partials: Record<number, ToolCall> = {};

		try {
			for await (const chunk of opts.provider.chat(request, opts.signal)) {
				applyChunk(assistant, partials, chunk);
				if (chunk.delta.content) {
					yield { type: 'assistant_delta', content: chunk.delta.content };
				}
			}
		} catch (err) {
			yield { type: 'error', error: err instanceof Error ? err.message : String(err) };
			return;
		}

		// Lock in the assembled tool_calls (sorted by index for determinism).
		assistant.tool_calls = Object.keys(partials)
			.map((k) => Number(k))
			.sort((a, b) => a - b)
			.map((i) => partials[i]);
		if (assistant.tool_calls.length === 0) delete assistant.tool_calls;

		messages.push(assistant);
		yield { type: 'assistant_end', message: assistant };

		const calls = assistant.tool_calls ?? [];
		if (calls.length === 0) {
			yield { type: 'done' };
			return;
		}

		for (const call of calls) {
			yield { type: 'tool_start', call };
			const limit = READS_PER_QUESTION[call.name];
			if (limit !== undefined) {
				reads[call.name] = (reads[call.name] ?? 0) + 1;
			}
			const result =
				limit !== undefined && reads[call.name] > limit
					? { error: `limit reached: at most ${limit} ${call.name} calls for one question` }
					: await dispatch(call, opts.context);
			if ('error' in result) {
				yield { type: 'tool_error', call, error: result.error };
				messages.push({
					role: 'tool',
					tool_call_id: call.id,
					name: call.name,
					content: JSON.stringify({ error: result.error })
				});
			} else {
				yield { type: 'tool_end', call, result: result.value };
				messages.push({
					role: 'tool',
					tool_call_id: call.id,
					name: call.name,
					content: JSON.stringify(result.value)
				});
			}
		}
	}

	// Rounds exhausted while the model was still calling tools. Rather than
	// dead-ending with an error, make one final turn with tools DISABLED so the
	// model must answer with what it already gathered. Weak models often loop
	// here — e.g. they find + read the right email (the tool results are
	// already in `messages`) but keep calling tools instead of replying. This
	// forces a useful answer out of that state.
	const finalRequest: ChatRequest = {
		model,
		messages: [...messages],
		tool_choice: 'none',
		stream: true
	};

	yield { type: 'assistant_start' };
	const finalAssistant: ChatMessage = { role: 'assistant', content: '' };
	try {
		for await (const chunk of opts.provider.chat(finalRequest, opts.signal)) {
			if (chunk.delta.content) {
				finalAssistant.content = (finalAssistant.content ?? '') + chunk.delta.content;
				yield { type: 'assistant_delta', content: chunk.delta.content };
			}
		}
	} catch (err) {
		yield { type: 'error', error: err instanceof Error ? err.message : String(err) };
		return;
	}

	messages.push(finalAssistant);
	yield { type: 'assistant_end', message: finalAssistant };

	// If even the forced answer came back empty, surface the original failure
	// rather than a blank reply.
	if (!finalAssistant.content?.trim()) {
		yield { type: 'error', error: `agent exceeded ${maxRounds} tool rounds` };
		return;
	}
	yield { type: 'done' };
}

function applyChunk(
	assistant: ChatMessage,
	partials: Record<number, ToolCall>,
	chunk: ChatChunk
): void {
	if (chunk.delta.content) {
		assistant.content = (assistant.content ?? '') + chunk.delta.content;
	}
	if (!chunk.delta.tool_calls) return;

	for (const tc of chunk.delta.tool_calls) {
		const existing = partials[tc.index] ?? { id: '', name: '', arguments: '' };
		if (tc.id) existing.id = tc.id;
		if (tc.function?.name) existing.name = tc.function.name;
		if (tc.function?.arguments) existing.arguments += tc.function.arguments;
		partials[tc.index] = existing;
	}
}

/**
 * dispatch parses tool-call arguments, looks up the tool, and runs it.
 * Errors are caught and returned as `{ error }` so the loop can feed them
 * back to the model rather than aborting the whole run.
 */
async function dispatch(
	call: ToolCall,
	ctx: AgentContext
): Promise<{ value: unknown } | { error: string }> {
	const tool = findTool(call.name);
	if (!tool) {
		return { error: `unknown tool: ${call.name}` };
	}
	let args: unknown;
	try {
		args = call.arguments ? JSON.parse(call.arguments) : {};
	} catch (err) {
		return { error: `invalid JSON arguments: ${err instanceof Error ? err.message : err}` };
	}
	try {
		const value = await tool.execute(args, ctx);
		return { value };
	} catch (err) {
		return { error: err instanceof Error ? err.message : String(err) };
	}
}

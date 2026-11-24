import type { Tool, WireToolEntry } from './types.js';
import { createDraftTool } from './tools/create_draft.js';
import { reviseDraftTool } from './tools/revise_draft.js';
import { reopenDraftTool } from './tools/reopen_draft.js';
import { findEmailsTool } from './tools/find_emails.js';
import { readEmailTool } from './tools/read_email.js';
import { startReplyTool } from './tools/start_reply.js';
import { listEventsTool } from './tools/list_events.js';
import { checkFreeBusyTool } from './tools/check_freebusy.js';
import { proposeEventTool } from './tools/propose_event.js';
import { proposeEventUpdateTool } from './tools/propose_event_update.js';
import { proposeEventCancelTool } from './tools/propose_event_cancel.js';

/**
 * Single source of truth for available tools. Adding a capability =
 * import the new tool here and append it. The agent loop reads this
 * array to build the function-calling schema sent to the model.
 */
export const tools: Tool[] = [
	createDraftTool as unknown as Tool,
	reviseDraftTool as unknown as Tool,
	reopenDraftTool as unknown as Tool,
	findEmailsTool as unknown as Tool,
	readEmailTool as unknown as Tool,
	startReplyTool as unknown as Tool,
	listEventsTool as unknown as Tool,
	checkFreeBusyTool as unknown as Tool,
	proposeEventTool as unknown as Tool,
	proposeEventUpdateTool as unknown as Tool,
	proposeEventCancelTool as unknown as Tool
];

export interface ToolFilter {
	composeOpen: boolean;
	/** True when the active conversation has at least one non-discarded
	 *  create proposal with a Stalwart draft id we could reopen. */
	hasReopenableDrafts?: boolean;
}

/**
 * Tools formatted as Mistral / OpenAI-compatible wire entries — every
 * definition is wrapped in `{ type: 'function', function: {...} }`.
 *
 * The list is filtered by current compose state so the model only ever
 * sees applicable options:
 *   - revise_draft: only when compose is open
 *   - reopen_draft: only when compose is closed AND there's something to reopen
 * Defence-in-depth against the model emitting calls the runtime would
 * have to reject.
 */
export function toolDefinitions(
	filter: ToolFilter = { composeOpen: false, hasReopenableDrafts: false }
): WireToolEntry[] {
	const composeOpen = filter.composeOpen;
	const hasReopenable = filter.hasReopenableDrafts ?? false;
	return tools
		.filter((t) => {
			if (t.def.name === 'revise_draft') return composeOpen;
			if (t.def.name === 'reopen_draft') return !composeOpen && hasReopenable;
			return true;
		})
		.map((t) => ({ type: 'function', function: t.def }));
}

export function findTool(name: string): Tool | undefined {
	return tools.find((t) => t.def.name === name);
}

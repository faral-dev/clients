// Search Web Worker — manages MiniSearch instances for mail/drive/chat indexes.
// Never holds encryption keys. All crypto happens on the main thread.

import MiniSearch from 'minisearch';
import { schemaFor } from './schemas.js';
import type { IndexName, WorkerInMessage } from './protocol.js';

interface IndexState {
	instance: MiniSearch;
	dirty: boolean;
	cursor: string;
	docCount: number;
}

const indexes = new Map<string, IndexState>();

function getOrCreateIndex(name: IndexName): IndexState {
	let state = indexes.get(name);
	if (state) return state;

	const schema = schemaFor(name);
	state = {
		instance: new MiniSearch({
			fields: schema.fields,
			storeFields: schema.storeFields
		}),
		dirty: false,
		cursor: '',
		docCount: 0
	};
	indexes.set(name, state);
	return state;
}

function postError(source: string, message: string) {
	self.postMessage({ type: 'error', source, message });
}

self.onmessage = (e: MessageEvent<WorkerInMessage>) => {
	const msg = e.data;

	switch (msg.type) {
		case 'hydrate': {
			try {
				const schema = schemaFor(msg.index);
				const instance = MiniSearch.loadJSON(msg.serialized, {
					fields: schema.fields,
					storeFields: schema.storeFields
				});
				const docCount = instance.documentCount;
				indexes.set(msg.index, {
					instance,
					dirty: false,
					cursor: msg.cursor,
					docCount
				});
				self.postMessage({ type: 'ready', index: msg.index, docCount });
			} catch (err) {
				postError('hydrate', err instanceof Error ? err.message : String(err));
			}
			break;
		}

		case 'index': {
			try {
				const state = getOrCreateIndex(msg.index);
				for (const doc of msg.docs) {
					// Remove existing doc with same ID to allow re-indexing
					if (state.instance.has(doc.id)) {
						state.instance.discard(doc.id);
					}
					state.instance.add(doc);
				}
				state.docCount = state.instance.documentCount;
				state.dirty = true;
				self.postMessage({ type: 'progress', index: msg.index, docCount: state.docCount });
			} catch (err) {
				postError('index', err instanceof Error ? err.message : String(err));
			}
			break;
		}

		case 'remove': {
			const state = indexes.get(msg.index);
			if (!state) break;
			for (const id of msg.ids) {
				if (state.instance.has(id)) {
					state.instance.discard(id);
				}
			}
			state.docCount = state.instance.documentCount;
			state.dirty = true;
			break;
		}

		case 'search': {
			const state = indexes.get(msg.index);
			if (!state) {
				self.postMessage({ type: 'searchResult', requestId: msg.requestId, hits: [] });
				break;
			}
			try {
				const schema = schemaFor(msg.index);
				const limit = msg.limit ?? 50;
				const results = state.instance.search(msg.query, schema.searchOptions);
				const hits = results.slice(0, limit).map((r) => ({
					id: r.id as string,
					score: r.score,
					match: r.match
				}));
				self.postMessage({ type: 'searchResult', requestId: msg.requestId, hits });
			} catch (err) {
				postError('search', err instanceof Error ? err.message : String(err));
				self.postMessage({ type: 'searchResult', requestId: msg.requestId, hits: [] });
			}
			break;
		}

		case 'snapshot': {
			const state = indexes.get(msg.index);
			if (!state || !state.dirty) break;
			try {
				const serialized = JSON.stringify(state.instance.toJSON());
				state.dirty = false;
				self.postMessage({
					type: 'snapshotData',
					index: msg.index,
					serialized,
					cursor: state.cursor,
					docCount: state.docCount
				});
			} catch (err) {
				postError('snapshot', err instanceof Error ? err.message : String(err));
			}
			break;
		}

		case 'getDoc': {
			const state = indexes.get(msg.index);
			if (!state || !state.instance.has(msg.id)) {
				self.postMessage({ type: 'getDocResult', requestId: msg.requestId, doc: null });
				break;
			}
			try {
				const stored = state.instance.getStoredFields(msg.id);
				self.postMessage({
					type: 'getDocResult',
					requestId: msg.requestId,
					doc: stored ?? null
				});
			} catch (err) {
				postError('getDoc', err instanceof Error ? err.message : String(err));
				self.postMessage({ type: 'getDocResult', requestId: msg.requestId, doc: null });
			}
			break;
		}

		case 'filterMissing': {
			const state = indexes.get(msg.index);
			// No index yet → every candidate is missing.
			const missing = state ? msg.ids.filter((id) => !state.instance.has(id)) : msg.ids;
			self.postMessage({ type: 'filterMissingResult', requestId: msg.requestId, missing });
			break;
		}

		case 'markDirty': {
			const state = indexes.get(msg.index);
			if (state) state.dirty = true;
			break;
		}

		case 'destroy': {
			indexes.delete(msg.index);
			break;
		}
	}
};

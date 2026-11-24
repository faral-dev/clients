// MiniSearch field configurations per index type.

import { baseIndexName, type BaseIndexName, type IndexName } from './protocol.js';

export interface IndexSchema {
	fields: string[];
	storeFields: string[];
	searchOptions: {
		boost: Record<string, number>;
		prefix: boolean;
		fuzzy: number;
		combineWith: 'AND' | 'OR';
	};
}

const mail: IndexSchema = {
	fields: ['subject', 'from', 'to', 'body'],
	// subject/from/body are also stored so Amal's read_email / find_emails
	// tools can pull a snippet or body without re-fetching + re-decrypting
	// the email. Indexes built before this list was widened only carry
	// `id` — getDoc returns a partial doc for those rows until the next
	// rebuild / incremental update fills them in.
	storeFields: ['id', 'subject', 'from', 'body'],
	searchOptions: {
		boost: { subject: 2, from: 1.5, to: 1.5, body: 1 },
		prefix: true,
		fuzzy: 0.2,
		combineWith: 'AND'
	}
};

const drive: IndexSchema = {
	fields: ['name', 'content'],
	storeFields: ['id'],
	searchOptions: {
		boost: { name: 2, content: 1 },
		prefix: true,
		fuzzy: 0.2,
		combineWith: 'AND'
	}
};

const docs: IndexSchema = {
	fields: ['title', 'content'],
	storeFields: ['id'],
	searchOptions: {
		boost: { title: 2, content: 1 },
		prefix: true,
		fuzzy: 0.2,
		combineWith: 'AND'
	}
};

const chat: IndexSchema = {
	fields: ['sender', 'body'],
	storeFields: ['id', 'conversationId'],
	searchOptions: {
		boost: { body: 1, sender: 1.5 },
		prefix: true,
		fuzzy: 0.2,
		combineWith: 'AND'
	}
};

export const schemas: Record<BaseIndexName, IndexSchema> = { mail, drive, docs, chat };

/** The schema for any index, including a per-mailbox `mail:<resourceId>` index. */
export function schemaFor(name: IndexName): IndexSchema {
	return schemas[baseIndexName(name)];
}

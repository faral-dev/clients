import { api } from './client.js';

export interface CreatePortalRequest {
	recipientEmail: string;
	subject: string;
	encryptedBlob: string; // base64 AES-GCM ciphertext
	keySalt?: string; // base64 PBKDF2 salt (required for new portal only)
	keyIV: string; // base64 AES-GCM IV (per-message)
	senderPublicKey?: string; // armored PGP key (required for new portal only)
	passwordHint?: string;
	encryptedPassphrase?: string; // PGP-encrypted passphrase for sender reuse
	pgpEncryptedBody?: string; // PGP-armored ciphertext for sender's Sent folder
	expiryDays?: number;
}

export interface CreatePortalResponse {
	token: string;
	expiresAt: string;
	isNew: boolean;
	messageId: string; // RFC 2822 Message-ID for threading
}

export interface PortalCheckResponse {
	exists: boolean;
	token?: string;
	encryptedPassphrase?: string; // PGP-encrypted, only sender can decrypt
}

export interface PortalMetadataResponse {
	senderEmail: string;
	senderPublicKey: string;
	passwordHint?: string;
	messageCount: number;
	expiresAt: string;
	createdAt: string;
}

export interface PortalMessageItem {
	id: number;
	direction: 'outbound' | 'inbound';
	subject: string;
	encryptedBlob: string; // base64
	keyIV: string; // base64
	messageId: string; // RFC 2822 Message-ID
	inReplyTo?: string; // parent Message-ID
	threadId: string; // server-assigned thread identifier
	createdAt: string;
}

export interface PortalMessagesResponse {
	keySalt: string;
	senderPublicKey: string;
	messages: PortalMessageItem[];
}

export function createPortalMessage(req: CreatePortalRequest): Promise<CreatePortalResponse> {
	return api.post<CreatePortalResponse>('/vault/portal', req);
}

/**
 * Check if a portal already exists for (current user, recipient).
 */
export function checkPortal(recipientEmail: string): Promise<PortalCheckResponse> {
	return api.get<PortalCheckResponse>(
		`/vault/portal/check?recipient=${encodeURIComponent(recipientEmail)}`
	);
}

/**
 * Fetch portal metadata (public, no auth required).
 */
export async function getPortalMetadata(token: string): Promise<PortalMetadataResponse> {
	const res = await fetch(`/api/portal/${encodeURIComponent(token)}`);
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new Error((body as Record<string, string>).error || `HTTP ${res.status}`);
	}
	return res.json();
}

/**
 * Fetch all messages in a portal conversation (public, no auth).
 * Returns the shared salt + per-message encrypted blobs with individual IVs.
 */
export async function getPortalMessages(token: string): Promise<PortalMessagesResponse> {
	const res = await fetch(`/api/portal/${encodeURIComponent(token)}/messages`);
	if (!res.ok) {
		const body = await res.json().catch(() => ({}));
		throw new Error((body as Record<string, string>).error || `HTTP ${res.status}`);
	}
	return res.json();
}

/**
 * Send an encrypted reply to the portal sender.
 */
export interface PortalReplyOptions {
	encryptedReply: string;
	encryptedBlob?: string;
	keyIV?: string;
	replyToMessageId?: string; // Message-ID of the message being replied to
	subject?: string;
}

export interface PortalReplyResponse {
	ok: string;
	messageId: string; // Message-ID assigned to this reply
}

export async function sendPortalReply(
	token: string,
	options: PortalReplyOptions
): Promise<PortalReplyResponse> {
	const res = await fetch(`/api/portal/${encodeURIComponent(token)}/reply`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify(options)
	});
	if (!res.ok) {
		const resp = await res.json().catch(() => ({}));
		throw new Error((resp as Record<string, string>).error || `HTTP ${res.status}`);
	}
	return res.json();
}

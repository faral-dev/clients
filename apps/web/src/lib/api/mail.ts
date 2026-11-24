import { api } from './client.js';
import type {
	CreateDraftRequest,
	CreateMailboxRequest,
	BatchDeleteEmailsResponse,
	BatchEmailIDsRequest,
	BatchEmailUpdateResponse,
	BatchMoveEmailsRequest,
	BatchMoveThreadsRequest,
	BatchThreadIDsRequest,
	Email,
	EmailSourceResponse,
	EmailListResponse,
	EmailSetCreated,
	Identity,
	MailboxSetCreated,
	UploadAttachmentResponse,
	Mailbox,
	SendEmailRequest,
	SendEmailResponse,
	SendUnifiedRequest,
	ThreadResponse,
	UpdateEmailRequest,
	UpdateMailboxRequest
} from './types.js';

/**
 * Which mailbox these calls are about.
 *
 * A user can have more than one: their own, any extra personal mailbox they created, and any
 * shared mailbox they hold a grant on. Outlook-style, the UI picks one and everything below
 * follows — so the account is module state here rather than a parameter threaded through the
 * 1800-line mail store, whose every call already goes through this file.
 *
 * `null` is the caller's own mailbox, and no parameter is sent — the default path is byte for
 * byte what it was before this existed.
 */
let activeAccountId: string | null = null;

/** Point subsequent mail calls at a mailbox (a shared-resource id), or null for your own. */
export function setMailAccount(resourceId: string | null): void {
	activeAccountId = resourceId;
}

export function getMailAccount(): string | null {
	return activeAccountId;
}

/** Append the account parameter when one is selected. */
function scoped(path: string): string {
	if (!activeAccountId) return path;
	return `${path}${path.includes('?') ? '&' : '?'}account=${encodeURIComponent(activeAccountId)}`;
}

export function getMailboxes(): Promise<Mailbox[]> {
	return api.get<Mailbox[]>(scoped('/mailboxes'));
}

export function queryEmails(
	mailboxId?: string,
	position = 0,
	limit = 50
): Promise<EmailListResponse> {
	const params = new URLSearchParams();
	if (mailboxId) params.set('mailboxId', mailboxId);
	params.set('position', String(position));
	params.set('limit', String(limit));
	return api.get<EmailListResponse>(scoped(`/emails?${params}`));
}

/** Append an explicit account parameter (null = the caller's own mailbox). */
function forAccount(path: string, account: string | null): string {
	if (!account) return path;
	return `${path}${path.includes('?') ? '&' : '?'}account=${encodeURIComponent(account)}`;
}

/** One page of the search-index feed, with the account the server says it describes. */
export interface IndexFeedPage extends EmailListResponse {
	/** Echo of the requested `account` ('' for the caller's own). Absent on an older API. */
	accountResourceId?: string;
}

/**
 * Fetch ALL emails with body for search indexing. No thread collapsing, no mailbox filter.
 *
 * The account is a parameter, not the module state `scoped()` reads: an index build runs for
 * minutes, and must keep asking for the mailbox it started on even if the user switches.
 */
export function queryAllEmailsForIndex(
	account: string | null,
	position = 0,
	limit = 50
): Promise<IndexFeedPage> {
	const params = new URLSearchParams();
	params.set('position', String(position));
	params.set('limit', String(limit));
	return api.get<IndexFeedPage>(forAccount(`/search/emails?${params}`, account));
}

/** Total email count of one account — for the search-index stats panel. */
export function getEmailIndexCount(account: string | null): Promise<{ total: number }> {
	return api.get<{ total: number }>(forAccount('/search/emails/count', account));
}

/** Download path for an attachment blob in a named account (null = the caller's own). */
export function attachmentDownloadPath(
	account: string | null,
	blobId: string,
	name: string
): string {
	return forAccount(
		`/api/emails/attachments/download/${encodeURIComponent(blobId)}/${encodeURIComponent(name)}`,
		account
	);
}

/** Fetch one email from a named account, whatever account the UI has selected now. */
export function getEmailInAccount(account: string | null, id: string): Promise<Email> {
	return api.get<Email>(forAccount(`/emails/${encodeURIComponent(id)}`, account));
}

export function getEmail(id: string): Promise<Email> {
	return api.get<Email>(scoped(`/emails/${encodeURIComponent(id)}`));
}

export function getEmailSource(id: string): Promise<EmailSourceResponse> {
	return api.get<EmailSourceResponse>(scoped(`/emails/${encodeURIComponent(id)}/source`));
}

export function getThread(id: string): Promise<ThreadResponse> {
	return api.get<ThreadResponse>(scoped(`/threads/${encodeURIComponent(id)}`));
}

export function getIdentities(): Promise<Identity[]> {
	return api.get<Identity[]>(scoped('/identities'));
}

export function createDraft(req: CreateDraftRequest): Promise<EmailSetCreated> {
	return api.post<EmailSetCreated>(scoped('/emails'), req);
}

export function sendEmail(req: SendEmailRequest): Promise<SendEmailResponse> {
	return api.post<SendEmailResponse>(scoped('/emails/send'), req);
}

export function sendUnified(req: SendUnifiedRequest): Promise<SendEmailResponse> {
	return api.post<SendEmailResponse>(scoped('/emails/send-unified'), req);
}

export function emptyMailTrash(): Promise<{ destroyed: number }> {
	return api.delete<{ destroyed: number }>(scoped('/emails/trash'));
}

export async function uploadAttachment(file: File): Promise<UploadAttachmentResponse> {
	const form = new FormData();
	form.append('file', file);

	const { authFetch } = await import('./client.js');
	const res = await authFetch(scoped('/api/emails/attachments/upload'), {
		method: 'POST',
		body: form
	});

	if (!res.ok) {
		let message = `HTTP ${res.status}`;
		try {
			const body = await res.json();
			message = body.error || message;
		} catch {
			// keep default message
		}
		throw new Error(message);
	}

	return res.json() as Promise<UploadAttachmentResponse>;
}

export function updateEmail(id: string, req: UpdateEmailRequest): Promise<{ status: string }> {
	return api.put<{ status: string }>(scoped(`/emails/${encodeURIComponent(id)}`), req);
}

export function deleteEmail(id: string): Promise<{ status: string }> {
	return api.delete<{ status: string }>(scoped(`/emails/${encodeURIComponent(id)}`));
}

export function batchMoveEmails(req: BatchMoveEmailsRequest): Promise<BatchEmailUpdateResponse> {
	return api.post<BatchEmailUpdateResponse>(scoped('/emails/batch/move'), req);
}

export function batchDeleteEmails(req: BatchEmailIDsRequest): Promise<BatchDeleteEmailsResponse> {
	return api.post<BatchDeleteEmailsResponse>(scoped('/emails/batch/delete'), req);
}

export function batchMarkReadEmails(req: BatchEmailIDsRequest): Promise<BatchEmailUpdateResponse> {
	return api.post<BatchEmailUpdateResponse>(scoped('/emails/batch/mark-read'), req);
}

export function batchMarkUnreadEmails(
	req: BatchEmailIDsRequest
): Promise<BatchEmailUpdateResponse> {
	return api.post<BatchEmailUpdateResponse>(scoped('/emails/batch/mark-unread'), req);
}

export function batchMoveThreads(req: BatchMoveThreadsRequest): Promise<BatchEmailUpdateResponse> {
	return api.post<BatchEmailUpdateResponse>(scoped('/threads/batch/move'), req);
}

export function batchDeleteThreads(req: BatchThreadIDsRequest): Promise<BatchDeleteEmailsResponse> {
	return api.post<BatchDeleteEmailsResponse>(scoped('/threads/batch/delete'), req);
}

export function batchMarkReadThreads(
	req: BatchThreadIDsRequest
): Promise<BatchEmailUpdateResponse> {
	return api.post<BatchEmailUpdateResponse>(scoped('/threads/batch/mark-read'), req);
}

export function batchMarkUnreadThreads(
	req: BatchThreadIDsRequest
): Promise<BatchEmailUpdateResponse> {
	return api.post<BatchEmailUpdateResponse>(scoped('/threads/batch/mark-unread'), req);
}

export function createMailbox(req: CreateMailboxRequest): Promise<MailboxSetCreated> {
	return api.post<MailboxSetCreated>(scoped('/mailboxes'), req);
}

export function updateMailbox(id: string, req: UpdateMailboxRequest): Promise<{ status: string }> {
	return api.put<{ status: string }>(scoped(`/mailboxes/${encodeURIComponent(id)}`), req);
}

export function deleteMailbox(id: string): Promise<{ status: string }> {
	return api.delete<{ status: string }>(scoped(`/mailboxes/${encodeURIComponent(id)}`));
}

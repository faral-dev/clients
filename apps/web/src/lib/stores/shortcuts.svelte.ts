import { browser } from '$app/env';
import { mail } from '$lib/stores/mail.svelte.js';
import { compose } from '$lib/stores/compose.svelte.js';
import { auth } from '$lib/stores/auth.svelte.js';
import { ui } from '$lib/stores/ui.svelte.js';
import { toast } from '$lib/stores/toast.svelte.js';
import { buildFlatRows, type FlatRow } from '$lib/utils/flatRows.js';
import type { ThreadGroup } from '$lib/api/types.js';

let gPending = false;
let gTimeout: ReturnType<typeof setTimeout> | null = null;

function isInputFocused(): boolean {
	const el = document.activeElement;
	if (!el) return false;
	const tag = el.tagName.toLowerCase();
	if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
	// The app's own dropdown (@faral/ui Select): typed letters move through its options.
	if (el.getAttribute('role') === 'combobox') return true;
	if ((el as HTMLElement).isContentEditable) return true;
	return false;
}

function scrollToFocused() {
	const el = document.querySelector(`[data-email-index="${ui.focusedEmailIndex}"]`);
	el?.scrollIntoView({ block: 'nearest' });
}

function navigateToFolder(role: string) {
	const mb = mail.mailboxes.find((m) => m.role === role);
	if (mb) mail.selectMailbox(mb.id);
}

function activeThreadGroups(): ThreadGroup[] {
	if (mail.searchQuery) return mail.threadedSearchResults;
	return mail.threadedEmails;
}

function activeFlatRows(): FlatRow[] {
	return buildFlatRows(
		activeThreadGroups(),
		ui.expandedThreadIds,
		mail.selectedMailboxId,
		ui.fullyExpandedThreadIds
	);
}

function handleKeydown(e: KeyboardEvent) {
	if (isInputFocused()) return;

	// Ctrl/Cmd+A — select all loaded threads
	if ((e.ctrlKey || e.metaKey) && e.key === 'a') {
		e.preventDefault();
		const groups = activeThreadGroups();
		ui.selectAllThreads(groups.map((g) => g.threadId));
		return;
	}

	// Escape clears selection first, then clears email viewer
	if (e.key === 'Escape') {
		if (ui.selectionCount > 0) {
			ui.clearThreadSelection();
			return;
		}
		if (mail.selectedEmail) {
			mail.clearSelection();
		}
		return;
	}

	if (e.ctrlKey || e.metaKey || e.altKey) return;

	const key = e.key;

	// Handle "g" prefix
	if (gPending) {
		gPending = false;
		if (gTimeout) clearTimeout(gTimeout);
		gTimeout = null;

		switch (key) {
			case 'i':
				navigateToFolder('inbox');
				return;
			case 's':
				navigateToFolder('sent');
				return;
			case 'd':
				navigateToFolder('drafts');
				return;
			case 't':
				navigateToFolder('trash');
				return;
		}
		return;
	}

	switch (key) {
		case 'j':
			// Next row (header or sub-row)
			{
				const rows = activeFlatRows();
				if (rows.length > 0) {
					ui.focusedEmailIndex = Math.min(ui.focusedEmailIndex + 1, rows.length - 1);
					scrollToFocused();
				}
			}
			break;

		case 'k':
			// Previous row (header or sub-row)
			{
				const rows = activeFlatRows();
				if (rows.length > 0) {
					ui.focusedEmailIndex = Math.max(ui.focusedEmailIndex - 1, 0);
					scrollToFocused();
				}
			}
			break;

		case 'ArrowRight':
		case 'l':
			// Expand focused thread (fetches overlay first) or fully expand show-more
			{
				const rows = activeFlatRows();
				const row = rows[ui.focusedEmailIndex];
				if (row?.kind === 'thread-header' && row.group.messageCount > 1) {
					if (!ui.isThreadExpanded(row.group.threadId)) {
						mail.ensureExpandedThreadOverlay(row.group.threadId).then((ok) => {
							if (ok) ui.toggleThreadExpansion(row.group.threadId);
						});
					}
				} else if (row?.kind === 'show-more') {
					ui.fullyExpandThread(row.group.threadId);
				}
			}
			break;

		case 'ArrowLeft':
		case 'h':
			// Collapse focused thread, or jump to header from sub-row / show-more
			{
				const rows = activeFlatRows();
				const row = rows[ui.focusedEmailIndex];
				if (row?.kind === 'sub-row' || row?.kind === 'show-more') {
					// Jump to the parent thread header
					const headerIdx = rows.findIndex(
						(r) => r.kind === 'thread-header' && r.group.threadId === row.group.threadId
					);
					if (headerIdx >= 0) {
						ui.focusedEmailIndex = headerIdx;
						scrollToFocused();
					}
				} else if (row?.kind === 'thread-header' && ui.isThreadExpanded(row.group.threadId)) {
					ui.collapseThread(row.group.threadId);
				}
			}
			break;

		case 'Enter':
		case 'o':
			// Open focused row
			{
				const rows = activeFlatRows();
				const row = rows[ui.focusedEmailIndex];
				if (!row) break;

				if (row.kind === 'show-more') {
					ui.fullyExpandThread(row.group.threadId);
					break;
				}

				if (row.kind === 'sub-row') {
					// Open conversation scrolled to this specific email
					mail.selectEmailInThread(row.email.id, row.group.threadId);
				} else {
					const group = row.group;
					const draftEmailID = group.latestEmail.keywords?.$draft
						? group.latestEmail.id
						: mail.getDraftEmailIDForThread(group.threadId, group.latestEmail.subject);
					if (draftEmailID) {
						mail.selectEmail(draftEmailID).then(() => {
							if (mail.selectedEmail) {
								compose.openDraft(mail.selectedEmail);
							}
						});
					} else if (group.messageCount > 1) {
						mail.selectThread(group.threadId);
					} else {
						mail.selectEmail(group.latestEmail.id);
					}
				}
			}
			break;

		case 'g':
			gPending = true;
			gTimeout = setTimeout(() => {
				gPending = false;
			}, 1000);
			break;

		case 'c':
			compose.openNew();
			break;

		case 'r':
			if (mail.selectedEmail) {
				compose.openReply(mail.selectedEmail);
			}
			break;

		case 'a':
			if (mail.selectedEmail) {
				compose.openReplyAll(mail.selectedEmail, auth.user?.email ?? '');
			}
			break;

		case 'f':
			if (mail.selectedEmail) {
				compose.openForward(mail.selectedEmail);
			}
			break;

		case '#':
			// Delete: if sub-row → single email; if header → all thread emails
			{
				const rows = activeFlatRows();
				const row = rows[ui.focusedEmailIndex];

				if (row?.kind === 'sub-row') {
					mail
						.deleteEmail(row.email.id)
						.then(() => {
							// Auto-collapse if thread drops to 1 message
							const remaining = row.group.emails.filter((em) => em.id !== row.email.id);
							if (remaining.length <= 1) {
								ui.collapseThread(row.group.threadId);
							}
						})
						.catch(() => toast.error('Failed to delete'));
				} else if (row?.kind === 'thread-header') {
					mail.bulkDeleteThreads([row.group.threadId]).catch(() => toast.error('Failed to delete'));
				} else {
					// Fallback: delete selected email
					const emailToDelete = mail.selectedEmail;
					if (emailToDelete) {
						mail.deleteEmail(emailToDelete.id).catch(() => toast.error('Failed to delete'));
					}
				}
			}
			break;

		case '/':
			e.preventDefault();
			{
				const searchInput = document.getElementById('search-input');
				if (searchInput) searchInput.focus();
			}
			break;

		case '?':
			window.dispatchEvent(new CustomEvent('toggle-shortcuts-modal'));
			break;
	}
}

export function initShortcuts() {
	if (browser) {
		window.addEventListener('keydown', handleKeydown);
	}
}

export function destroyShortcuts() {
	if (browser) {
		window.removeEventListener('keydown', handleKeydown);
	}
}

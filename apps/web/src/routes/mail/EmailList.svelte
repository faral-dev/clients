<script lang="ts">
	import { mailboxLabel } from '@faral/i18n';
	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import { mail } from '$lib/stores/mail.svelte.js';
	import { compose } from '$lib/stores/compose.svelte.js';
	import { ui } from '$lib/stores/ui.svelte.js';
	import { preferences } from '$lib/stores/preferences.svelte.js';
	import { formatDate } from '$lib/utils/date.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import {
		ICON_STAR,
		ICON_TRASH,
		ICON_ARCHIVE,
		ICON_DRAFTS,
		ICON_FOLDER,
		ICON_CHEVRON_RIGHT
	} from '$lib/icons.js';
	import SwipeAction from '$lib/components/SwipeAction.svelte';
	import { buildFlatRows, type FlatRow } from '$lib/utils/flatRows.js';
	import Avatar from '$lib/components/Avatar.svelte';
	import Skeleton from '$lib/components/Skeleton.svelte';
	import type { Email, ThreadGroup } from '$lib/api/types.js';

	let { loading = false, threads: threadsProp }: { loading?: boolean; threads?: ThreadGroup[] } =
		$props();
	let hoveredIdx = $state(-1);
	let moveMenuOpen = $state(false);

	function threadList(): ThreadGroup[] {
		return threadsProp ?? mail.threadedEmails;
	}

	function flatRows(): FlatRow[] {
		return buildFlatRows(
			threadList(),
			ui.expandedThreadIds,
			mail.selectedMailboxId,
			ui.fullyExpandedThreadIds
		);
	}

	/** Nearest scrollable ancestor — the IntersectionObserver root for infinite scroll. */
	function findScrollParent(node: HTMLElement): HTMLElement | null {
		let el: HTMLElement | null = node.parentElement;
		while (el) {
			const overflowY = getComputedStyle(el).overflowY;
			if (overflowY === 'auto' || overflowY === 'scroll') return el;
			el = el.parentElement;
		}
		return null;
	}

	/**
	 * Svelte action: watch a sentinel at the bottom of the mailbox list and load
	 * the next page when it scrolls into view. Re-arms itself after each load so a
	 * sentinel still in view (short page / tall viewport) keeps the list filling.
	 */
	function infiniteScroll(node: HTMLElement) {
		const observer = new IntersectionObserver(
			async (entries) => {
				const entry = entries[entries.length - 1];
				if (!entry?.isIntersecting) return;
				if (!mail.hasMoreEmails || mail.loadingMore) return;
				await mail.loadMoreEmails();
				// Re-observe to re-deliver the current intersection state next frame:
				// if the sentinel is still visible and there's more, this fires again.
				if (mail.hasMoreEmails) {
					observer.unobserve(node);
					observer.observe(node);
				}
			},
			{ root: findScrollParent(node), rootMargin: '300px 0px' }
		);
		observer.observe(node);
		return {
			destroy() {
				observer.disconnect();
			}
		};
	}

	// A thread row shows its latest email. With E2EE the preview is empty, so the
	// list does not fetch the thread to pick a different representative email.

	function displayName(group: ThreadGroup): string {
		const email = group.latestEmail;
		if (!email.from || email.from.length === 0)
			return $i18nText('web.routes.mail.EmailList.svelte.28cc3364e7');
		const sender = email.from[0];
		if (sender.name && sender.name !== sender.email) return sender.name;
		if (sender.email) {
			const local = sender.email.split('@')[0];
			return local.charAt(0).toUpperCase() + local.slice(1);
		}
		return $i18nText('web.routes.mail.EmailList.svelte.d91b2a006f');
	}

	function emailDisplayName(email: Email): string {
		if (!email.from || email.from.length === 0)
			return $i18nText('web.routes.mail.EmailList.svelte.d91b2a006f');
		const sender = email.from[0];
		if (sender.name && sender.name !== sender.email) return sender.name;
		if (sender.email) {
			const local = sender.email.split('@')[0];
			return local.charAt(0).toUpperCase() + local.slice(1);
		}
		return $i18nText('web.routes.mail.EmailList.svelte.aa3309f011');
	}

	function senderEmail(group: ThreadGroup): string {
		const email = group.latestEmail;
		if (!email.from || email.from.length === 0) return '';
		return email.from[0].email;
	}

	function emailSenderEmail(email: Email): string {
		if (!email.from || email.from.length === 0) return '';
		return email.from[0].email;
	}

	function allThreadIds(): string[] {
		return threadList().map((g) => g.threadId);
	}

	function isAllSelected(): boolean {
		const threads = threadList();
		return (
			threads.length > 0 &&
			ui.selectionCount === threads.length &&
			threads.every((g) => ui.isThreadSelected(g.threadId))
		);
	}

	function isSomeSelected(): boolean {
		return ui.selectionCount > 0 && !isAllSelected();
	}

	function handleCheckboxClick(e: MouseEvent, group: ThreadGroup) {
		e.stopPropagation();
		if (e.shiftKey) {
			ui.rangeSelectThreads(allThreadIds(), group.threadId);
		} else {
			ui.toggleThreadSelection(group.threadId);
		}
	}

	function handleSelectAll() {
		if (isAllSelected()) {
			ui.clearThreadSelection();
		} else {
			ui.selectAllThreads(allThreadIds());
		}
	}

	async function handleBulkDelete() {
		const threadIds = [...ui.selectedThreadIds];
		if (threadIds.length === 0) return;
		try {
			await mail.bulkDeleteThreads(threadIds);
			ui.clearThreadSelection();
		} catch {
			toast.error($i18nText('web.routes.mail.EmailList.svelte.fc7a622d82'));
		}
	}

	async function handleBulkMarkRead() {
		const threadIds = [...ui.selectedThreadIds];
		if (threadIds.length === 0) return;
		try {
			await mail.bulkMarkReadThreads(threadIds);
			ui.clearThreadSelection();
			toast.success($i18nText('web.routes.mail.EmailList.svelte.d8fdbf1d44'));
		} catch {
			toast.error($i18nText('web.routes.mail.EmailList.svelte.db2544941f'));
		}
	}

	async function handleBulkMarkUnread() {
		const threadIds = [...ui.selectedThreadIds];
		if (threadIds.length === 0) return;
		try {
			await mail.bulkMarkUnreadThreads(threadIds);
			ui.clearThreadSelection();
			toast.success($i18nText('web.routes.mail.EmailList.svelte.32573685fb'));
		} catch {
			toast.error($i18nText('web.routes.mail.EmailList.svelte.343499251d'));
		}
	}

	async function handleBulkMove(mailboxId: string) {
		const threadIds = [...ui.selectedThreadIds];
		if (threadIds.length === 0) return;
		try {
			await mail.bulkMoveThreads(threadIds, mailboxId);
			ui.clearThreadSelection();
			moveMenuOpen = false;
		} catch {
			toast.error($i18nText('web.routes.mail.EmailList.svelte.e2585fc961'));
		}
	}

	const NO_MOVE_ROLES = new Set(['sent', 'drafts']);

	function normalizeMailboxRole(role?: string | null): string {
		return role?.trim().toLowerCase() ?? '';
	}

	function moveTargetMailboxes() {
		return mail.mailboxes.filter(
			(m) => m.id !== mail.selectedMailboxId && !(m.role && NO_MOVE_ROLES.has(m.role))
		);
	}

	async function handleSelect(group: ThreadGroup) {
		// If in selection mode, toggle selection instead of opening
		if (ui.selectionCount > 0) {
			ui.toggleThreadSelection(group.threadId);
			return;
		}

		const selectedMailbox = mail.mailboxes.find((m) => m.id === mail.selectedMailboxId);
		const selectedRole = normalizeMailboxRole(selectedMailbox?.role);
		const shouldCheckDraft = selectedRole !== 'sent';

		if (shouldCheckDraft) {
			const draftEmailID = group.latestEmail.keywords?.$draft
				? group.latestEmail.id
				: mail.getDraftEmailIDForThread(group.threadId, group.latestEmail.subject);
			let resolvedDraftID = draftEmailID;
			if (!resolvedDraftID && !group.latestEmail.keywords?.$draft) {
				await mail.refreshDraftThreadIndex();
				resolvedDraftID = mail.getDraftEmailIDForThread(group.threadId, group.latestEmail.subject);
			}
			if (resolvedDraftID) {
				// In drafts mailbox, only open the draft composer
				if (selectedRole === 'drafts') {
					await mail.selectEmail(resolvedDraftID);
					if (mail.selectedEmail) {
						compose.openDraft(mail.selectedEmail);
					}
					ui.focusedEmailIndex = flatRows().findIndex(
						(r) => r.kind === 'thread-header' && r.group.threadId === group.threadId
					);
					return;
				}
				// In inbox/folders, open the draft composer directly
				if (compose.isOpen && compose.dirty) {
					window.dispatchEvent(new CustomEvent('compose-autosave'));
				}
				// Load the draft email and open in compose
				await mail.selectEmail(resolvedDraftID);
				if (mail.selectedEmail) {
					compose.openDraft(mail.selectedEmail);
				}
				ui.focusedEmailIndex = flatRows().findIndex(
					(r) => r.kind === 'thread-header' && r.group.threadId === group.threadId
				);
				return;
			}
		}

		if (compose.isOpen) {
			if (compose.dirty) {
				window.dispatchEvent(new CustomEvent('compose-autosave'));
			}
			compose.dismiss();
		}
		if (group.messageCount > 1) {
			await mail.selectThread(group.threadId);
		} else {
			await mail.selectEmail(group.latestEmail.id);
		}
		ui.focusedEmailIndex = flatRows().findIndex(
			(r) => r.kind === 'thread-header' && r.group.threadId === group.threadId
		);
	}

	async function handleSubRowSelect(email: Email, group: ThreadGroup) {
		if (compose.isOpen) {
			if (compose.dirty) {
				window.dispatchEvent(new CustomEvent('compose-autosave'));
			}
			compose.dismiss();
		}
		await mail.selectEmailInThread(email.id, group.threadId);
	}

	async function handleChevronClick(e: MouseEvent, group: ThreadGroup) {
		e.stopPropagation();
		if (ui.isThreadExpanded(group.threadId)) {
			ui.toggleThreadExpansion(group.threadId);
			mail.clearExpandedThreadOverlay(group.threadId);
			return;
		}
		const ok = await mail.ensureExpandedThreadOverlay(group.threadId);
		if (!ok) {
			toast.error($i18nText('web.routes.mail.EmailList.svelte.1d11e0a65f'));
			return;
		}
		ui.toggleThreadExpansion(group.threadId);
	}

	function handleDragStart(e: DragEvent, group: ThreadGroup) {
		if (!e.dataTransfer) return;

		// If this thread is part of a multi-selection, drag all selected; otherwise all emails in this thread
		let emailIds: string[];
		if (ui.isThreadSelected(group.threadId) && ui.selectionCount > 1) {
			emailIds = mail.getEmailIdsForThreads([...ui.selectedThreadIds]);
		} else {
			emailIds = mail.getEmailIdsForThreads([group.threadId]);
		}

		e.dataTransfer.effectAllowed = 'move';
		e.dataTransfer.setData('application/x-faral-email-ids', JSON.stringify(emailIds));
		e.dataTransfer.setData('text/plain', `${emailIds.length} email(s)`);
	}

	function handleSubRowDragStart(e: DragEvent, email: Email) {
		if (!e.dataTransfer) return;
		e.dataTransfer.effectAllowed = 'move';
		e.dataTransfer.setData('application/x-faral-email-ids', JSON.stringify([email.id]));
		e.dataTransfer.setData('text/plain', '1 email(s)');
	}

	async function handleSwipeDelete(group: ThreadGroup) {
		try {
			await mail.bulkDeleteThreads([group.threadId]);
		} catch {
			toast.error($i18nText('web.routes.mail.EmailList.svelte.4b47068d00'));
		}
	}

	async function handleSwipeToggleRead(group: ThreadGroup) {
		try {
			if (group.hasUnread) {
				await mail.bulkMarkReadThreads([group.threadId]);
			} else {
				await mail.bulkMarkUnreadThreads([group.threadId]);
			}
		} catch {
			toast.error($i18nText('web.routes.mail.EmailList.svelte.29479fcfb9'));
		}
	}

	async function handleQuickAction(action: string, group: ThreadGroup, e: MouseEvent) {
		e.stopPropagation();
		try {
			if (action === 'Delete') {
				await mail.bulkDeleteThreads([group.threadId]);
			}
		} catch {
			toast.error($i18nText('web.routes.mail.EmailList.svelte.4b47068d00'));
		}
	}

	async function handleSubRowQuickAction(
		action: string,
		email: Email,
		group: ThreadGroup,
		e: MouseEvent
	) {
		e.stopPropagation();
		try {
			if (action === 'Delete') {
				await mail.deleteEmail(email.id);
				// Auto-collapse if thread drops to 1 message
				const remaining = group.emails.filter((em) => em.id !== email.id);
				if (remaining.length <= 1) {
					ui.collapseThread(group.threadId);
				}
			}
		} catch {
			toast.error($i18nText('web.routes.mail.EmailList.svelte.4b47068d00'));
		}
	}
</script>

<!-- Bulk action toolbar -->
{#if ui.selectionCount > 0}
	<div
		class="flex items-center gap-2 border-b px-3 py-1.5"
		style="border-color: var(--color-border-primary); background-color: var(--color-bg-secondary);"
	>
		<!-- Select all checkbox -->
		<button
			onclick={handleSelectAll}
			class="flex h-5 w-5 cursor-pointer items-center justify-center rounded border"
			style="
				border-color: var(--color-accent);
				background-color: {isAllSelected() ? 'var(--color-accent)' : 'transparent'};
			"
			title={isAllSelected()
				? $i18nText('context.44e4f78e721be852')
				: $i18nText('context.5429d94a4a0beed0')}
		>
			{#if isAllSelected()}
				<svg
					class="h-3 w-3"
					fill="none"
					stroke="var(--color-text-inverse)"
					stroke-width="3"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d="M20 6L9 17l-5-5" />
				</svg>
			{:else if isSomeSelected()}
				<div class="h-2 w-2 rounded-sm" style="background-color: var(--color-accent);"></div>
			{/if}
		</button>

		<span class="text-xs font-medium" style="color: var(--color-text-secondary);"
			>{$i18nText('dynamic.4075e8b41625a3f9', { p0: String(ui.selectionCount) })}</span
		>

		<div class="ml-auto flex items-center gap-1">
			<!-- Mark read -->
			<button
				onclick={handleBulkMarkRead}
				class="bulk-btn flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium"
				style="color: var(--color-text-secondary);"
				title={$i18nText('web.routes.mail.EmailList.svelte.e0f4994530')}
			>
				<svg
					class="h-3.5 w-3.5"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"
				>
					<path
						stroke-linecap="round"
						stroke-linejoin="round"
						d="M3 8l7.89 5.26a2 2 0 0 0 2.22 0L21 8M5 19h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2z"
					/>
				</svg>
				{$i18nText('web.routes.mail.EmailList.svelte.7b7caa22d3')}
			</button>

			<!-- Mark unread -->
			<button
				onclick={handleBulkMarkUnread}
				class="bulk-btn flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium"
				style="color: var(--color-text-secondary);"
				title={$i18nText('web.routes.mail.EmailList.svelte.d66aef807f')}
			>
				<svg class="h-3.5 w-3.5" fill="currentColor" viewBox="0 0 24 24">
					<circle cx="7" cy="7" r="4" />
					<path
						d="M3 8l7.89 5.26a2 2 0 0 0 2.22 0L21 8M5 19h14a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2z"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
					/>
				</svg>
				{$i18nText('web.routes.mail.EmailList.svelte.a939780a20')}
			</button>

			<!-- Move -->
			<div class="relative">
				<button
					onclick={() => (moveMenuOpen = !moveMenuOpen)}
					class="bulk-btn flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium"
					style="color: var(--color-text-secondary);"
					title={$i18nText('web.routes.mail.EmailList.svelte.a3674e6fb9')}
				>
					<svg
						class="h-3.5 w-3.5"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_FOLDER} />
					</svg>
					{$i18nText('web.routes.mail.EmailList.svelte.5dfaeddc65')}
				</button>

				{#if moveMenuOpen}
					<!-- svelte-ignore a11y_no_static_element_interactions -->
					<div
						class="absolute right-0 top-full z-50 mt-1 min-w-[160px] rounded-lg border py-1"
						style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); box-shadow: var(--shadow-dropdown);"
						onmouseleave={() => (moveMenuOpen = false)}
					>
						{#each moveTargetMailboxes() as mb}
							<button
								onclick={() => handleBulkMove(mb.id)}
								class="move-menu-item flex w-full cursor-pointer items-center gap-2 px-3 py-1.5 text-left text-xs"
								style="color: var(--color-text-secondary);"
							>
								{$mailboxLabel(mb)}
							</button>
						{/each}
					</div>
				{/if}
			</div>

			<!-- Delete -->
			<button
				onclick={handleBulkDelete}
				class="bulk-btn flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2 text-xs font-medium"
				style="color: var(--color-danger);"
				title={$i18nText('web.routes.mail.EmailList.svelte.f864250f6b')}
			>
				<svg
					class="h-3.5 w-3.5"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
				</svg>
				{$i18nText('web.routes.mail.EmailList.svelte.0949238ee0')}
			</button>
		</div>
	</div>
{/if}

{#if loading}
	<div class="divide-y" style="--tw-divide-color: var(--color-border-secondary);">
		{#each Array(8) as _, i}
			<div class="flex items-center gap-3 px-4" style="height: var(--density-row-height);">
				{#if preferences.density !== 'compact'}
					<Skeleton width="32px" height="32px" rounded="var(--radius-full)" />
				{/if}
				<div class="flex flex-1 flex-col gap-1.5">
					<div class="flex items-center gap-2">
						<Skeleton width="{100 + i * 15}px" height="10px" />
						<div class="flex-1"></div>
						<Skeleton width="40px" height="10px" />
					</div>
					{#if preferences.density !== 'compact'}
						<Skeleton width="{200 + i * 10}px" height="10px" />
					{/if}
				</div>
			</div>
		{/each}
	</div>
{:else}
	<div>
		{#each flatRows() as row, idx}
			{#if row.kind === 'thread-header'}
				{@const group = row.group}
				{@const unread = group.hasUnread}
				{@const flagged = group.hasFlagged}
				{@const email = group.latestEmail}
				{@const selected = mail.selectedEmail?.threadId === group.threadId}
				{@const checked = ui.isThreadSelected(group.threadId)}
				{@const focused = ui.focusedEmailIndex === idx}
				{@const hovered = hoveredIdx === idx}
				{@const hasDraft =
					!!group.latestEmail.keywords?.$draft ||
					mail.hasDraftForThread(group.threadId, group.latestEmail.subject)}
				{@const showCheckbox = ui.selectionCount > 0 || hovered}
				{@const expanded = ui.isThreadExpanded(group.threadId)}
				{@const hasMultiple = group.messageCount > 1}

				<!-- Comfortable density (3-line) -->
				{#if preferences.density === 'comfortable'}
					<SwipeAction
						leftAction={{
							icon: ICON_TRASH,
							color: 'var(--color-danger)',
							label: $i18nText('web.routes.mail.EmailList.svelte.b1d8d2da27'),
							handler: () => handleSwipeDelete(group)
						}}
						rightAction={{
							icon: ICON_ARCHIVE,
							color: 'var(--color-accent)',
							label: group.hasUnread
								? $i18nText('context.0d758a37b23d8c60')
								: $i18nText('context.a82e1c1a869c86b9'),
							handler: () => handleSwipeToggleRead(group)
						}}
					>
						<div
							data-email-index={idx}
							draggable="true"
							ondragstart={(e) => handleDragStart(e, group)}
							onclick={() => handleSelect(group)}
							onkeydown={(e) => e.key === 'Enter' && handleSelect(group)}
							onmouseenter={() => (hoveredIdx = idx)}
							onmouseleave={() => (hoveredIdx = -1)}
							role="button"
							tabindex="0"
							class="email-row relative flex w-full cursor-pointer items-start gap-3 border-b px-4 py-3 text-left"
							style="
							border-color: var(--color-border-secondary);
							background-color: {checked
								? 'var(--color-accent-subtle)'
								: selected
									? 'var(--color-accent-selection)'
									: unread
										? 'var(--color-bg-primary)'
										: 'transparent'};
							border-left: 3px solid {checked
								? 'var(--color-accent)'
								: selected
									? 'var(--color-accent-selection-border)'
									: 'transparent'};
							{focused && !selected && !checked && mail.selectedEmail
								? 'outline: 1px solid var(--color-border-focus); outline-offset: -1px; border-radius: var(--radius-sm);'
								: ''}
							transition: background-color 80ms ease;
						"
						>
							<!-- Chevron for multi-message threads -->
							{#if hasMultiple}
								<button
									onclick={(e) => handleChevronClick(e, group)}
									class="mt-1 flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded"
									style="color: var(--color-text-tertiary);"
									title={expanded
										? $i18nText('context.eadd44d14a09c58d')
										: $i18nText('context.33f26bb4ff27422e')}
									aria-label={expanded
										? $i18nText('context.eadd44d14a09c58d')
										: $i18nText('context.33f26bb4ff27422e')}
								>
									<svg
										class="h-3 w-3"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										viewBox="0 0 24 24"
										style="transform: {expanded
											? 'rotate(90deg)'
											: 'none'}; transition: transform 120ms ease;"
									>
										<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_RIGHT} />
									</svg>
								</button>
							{:else}
								<div class="mt-1 h-4 w-4 shrink-0"></div>
							{/if}

							<!-- Checkbox / Avatar -->
							{#if showCheckbox}
								<button
									onclick={(e) => handleCheckboxClick(e, group)}
									class="mt-0.5 flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded border"
									style="
									border-color: {checked ? 'var(--color-accent)' : 'var(--color-checkbox-border)'};
									background-color: {checked ? 'var(--color-accent)' : 'transparent'};
								"
								>
									{#if checked}
										<svg
											class="h-3 w-3"
											fill="none"
											stroke="var(--color-text-inverse)"
											stroke-width="3"
											viewBox="0 0 24 24"
										>
											<path stroke-linecap="round" stroke-linejoin="round" d="M20 6L9 17l-5-5" />
										</svg>
									{/if}
								</button>
							{:else}
								<Avatar email={senderEmail(group)} name={displayName(group)} size={36} />
							{/if}

							<div class="flex flex-1 flex-col gap-0.5 overflow-hidden">
								<div class="flex items-center gap-2">
									{#if unread}
										<div
											class="h-1.5 w-1.5 shrink-0 rounded-full"
											style="background-color: var(--color-accent);"
										></div>
									{/if}
									<span
										class="flex-1 truncate text-[13px]"
										style="color: {unread
											? 'var(--color-text-primary)'
											: 'var(--color-text-secondary)'}; font-weight: {unread ? '600' : '400'};"
									>
										{displayName(group)}
									</span>
									{#if hasMultiple}
										<span
											class="shrink-0 rounded-full px-1.5 text-[10px] font-medium"
											style="background-color: var(--color-bg-tertiary); color: var(--color-text-secondary);"
										>
											{group.messageCount}
										</span>
									{/if}
									{#if hasDraft}
										<span
											class="inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium"
											style="border-color: var(--color-border-primary); color: var(--color-accent);"
											title={$i18nText('web.routes.mail.EmailList.svelte.8d5d1d4f28')}
										>
											<svg
												class="h-2.5 w-2.5"
												fill="none"
												stroke="currentColor"
												stroke-width="2"
												viewBox="0 0 24 24"
											>
												<path stroke-linecap="round" stroke-linejoin="round" d={ICON_DRAFTS} />
											</svg>
											{$i18nText('web.routes.mail.EmailList.svelte.48edd21d4a')}
										</span>
									{/if}
									{#if flagged}
										<svg
											class="h-3.5 w-3.5 shrink-0"
											fill="var(--color-warning)"
											stroke="var(--color-warning)"
											stroke-width="1"
											viewBox="0 0 24 24"
										>
											<path d={ICON_STAR} />
										</svg>
									{/if}
									{#if !hovered}
										<span class="shrink-0 text-xs" style="color: var(--color-text-tertiary);"
											>{formatDate(email.receivedAt, $languageLocale)}</span
										>
									{/if}
								</div>
								<div class="flex items-baseline gap-1.5 overflow-hidden">
									<span
										class="shrink-0 truncate text-[13px]"
										style="max-width: 70%; color: {unread
											? 'var(--color-text-primary)'
											: 'var(--color-text-secondary)'}; font-weight: {unread ? '600' : '400'};"
									>
										{email.subject || $i18nText('web.routes.mail.EmailList.svelte.1f1468a284')}
									</span>
									<span class="truncate text-xs" style="color: var(--color-text-tertiary);"> </span>
								</div>
							</div>

							<!-- Hover quick actions (only when not in selection mode) -->
							{#if hovered && ui.selectionCount === 0}
								<div
									class="absolute right-3 top-1/2 flex -translate-y-1/2 gap-0.5 rounded-md p-0.5"
									style="background-color: var(--color-bg-elevated); box-shadow: var(--shadow-sm);"
								>
									<button
										onclick={(e) => handleQuickAction('Delete', group, e)}
										class="quick-action flex h-7 w-7 cursor-pointer items-center justify-center rounded"
										style="color: var(--color-text-secondary);"
										title={$i18nText('web.routes.mail.EmailList.svelte.5f1804a125')}
										aria-label={$i18nText('web.routes.mail.EmailList.svelte.81b636b27a')}
									>
										<svg
											class="h-3.5 w-3.5"
											fill="none"
											stroke="currentColor"
											stroke-width="2"
											viewBox="0 0 24 24"
										>
											<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
										</svg>
									</button>
								</div>
							{/if}
						</div>
					</SwipeAction>

					<!-- Default density (2-line) -->
				{:else if preferences.density === 'default'}
					<SwipeAction
						leftAction={{
							icon: ICON_TRASH,
							color: 'var(--color-danger)',
							label: $i18nText('web.routes.mail.EmailList.svelte.0f7fd61de5'),
							handler: () => handleSwipeDelete(group)
						}}
						rightAction={{
							icon: ICON_ARCHIVE,
							color: 'var(--color-accent)',
							label: group.hasUnread
								? $i18nText('context.0d758a37b23d8c60')
								: $i18nText('context.a82e1c1a869c86b9'),
							handler: () => handleSwipeToggleRead(group)
						}}
					>
						<div
							data-email-index={idx}
							draggable="true"
							ondragstart={(e) => handleDragStart(e, group)}
							onclick={() => handleSelect(group)}
							onkeydown={(e) => e.key === 'Enter' && handleSelect(group)}
							onmouseenter={() => (hoveredIdx = idx)}
							onmouseleave={() => (hoveredIdx = -1)}
							role="button"
							tabindex="0"
							class="email-row relative flex w-full cursor-pointer items-center gap-3 border-b px-4 py-2 text-left"
							style="
							border-color: var(--color-border-secondary);
							background-color: {checked
								? 'var(--color-accent-subtle)'
								: selected
									? 'var(--color-accent-selection)'
									: unread
										? 'var(--color-bg-primary)'
										: 'transparent'};
							border-left: 3px solid {checked
								? 'var(--color-accent)'
								: selected
									? 'var(--color-accent-selection-border)'
									: 'transparent'};
							{focused && !selected && !checked && mail.selectedEmail
								? 'outline: 1px solid var(--color-border-focus); outline-offset: -1px; border-radius: var(--radius-sm);'
								: ''}
							transition: background-color 80ms ease;
						"
						>
							<!-- Chevron for multi-message threads -->
							{#if hasMultiple}
								<button
									onclick={(e) => handleChevronClick(e, group)}
									class="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded"
									style="color: var(--color-text-tertiary);"
									title={expanded
										? $i18nText('context.eadd44d14a09c58d')
										: $i18nText('context.33f26bb4ff27422e')}
									aria-label={expanded
										? $i18nText('context.eadd44d14a09c58d')
										: $i18nText('context.33f26bb4ff27422e')}
								>
									<svg
										class="h-3 w-3"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										viewBox="0 0 24 24"
										style="transform: {expanded
											? 'rotate(90deg)'
											: 'none'}; transition: transform 120ms ease;"
									>
										<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_RIGHT} />
									</svg>
								</button>
							{:else}
								<div class="h-4 w-4 shrink-0"></div>
							{/if}

							<!-- Checkbox / Avatar -->
							{#if showCheckbox}
								<button
									onclick={(e) => handleCheckboxClick(e, group)}
									class="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded border"
									style="
									border-color: {checked ? 'var(--color-accent)' : 'var(--color-checkbox-border)'};
									background-color: {checked ? 'var(--color-accent)' : 'transparent'};
								"
								>
									{#if checked}
										<svg
											class="h-3 w-3"
											fill="none"
											stroke="var(--color-text-inverse)"
											stroke-width="3"
											viewBox="0 0 24 24"
										>
											<path stroke-linecap="round" stroke-linejoin="round" d="M20 6L9 17l-5-5" />
										</svg>
									{/if}
								</button>
							{:else}
								<Avatar email={senderEmail(group)} name={displayName(group)} size={32} />
							{/if}

							<div class="flex flex-1 flex-col gap-0.5 overflow-hidden">
								<div class="flex items-center gap-2">
									{#if unread}
										<div
											class="h-1.5 w-1.5 shrink-0 rounded-full"
											style="background-color: var(--color-accent);"
										></div>
									{/if}
									<span
										class="flex-1 truncate text-[13px]"
										style="color: {unread
											? 'var(--color-text-primary)'
											: 'var(--color-text-secondary)'}; font-weight: {unread ? '600' : '400'};"
									>
										{displayName(group)}
									</span>
									{#if hasMultiple}
										<span
											class="shrink-0 rounded-full px-1.5 text-[10px] font-medium"
											style="background-color: var(--color-bg-tertiary); color: var(--color-text-secondary);"
										>
											{group.messageCount}
										</span>
									{/if}
									{#if hasDraft}
										<span
											class="inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium"
											style="border-color: var(--color-border-primary); color: var(--color-accent);"
											title={$i18nText('web.routes.mail.EmailList.svelte.ff3b421e13')}
											>{$i18nText('web.routes.mail.EmailList.svelte.0b31b6e23f')}</span
										>
									{/if}
									{#if flagged}
										<svg
											class="h-3 w-3 shrink-0"
											fill="var(--color-warning)"
											stroke="var(--color-warning)"
											stroke-width="1"
											viewBox="0 0 24 24"
										>
											<path d={ICON_STAR} />
										</svg>
									{/if}
									{#if !hovered}
										<span class="shrink-0 text-xs" style="color: var(--color-text-tertiary);"
											>{formatDate(email.receivedAt, $languageLocale)}</span
										>
									{/if}
								</div>
								<div class="flex items-baseline gap-1.5 overflow-hidden">
									<span
										class="shrink-0 truncate text-[13px]"
										style="max-width: 60%; color: {unread
											? 'var(--color-text-primary)'
											: 'var(--color-text-secondary)'}; font-weight: {unread ? '500' : '400'};"
									>
										{email.subject || $i18nText('web.routes.mail.EmailList.svelte.c1947e1e47')}
									</span>
									<span class="truncate text-xs" style="color: var(--color-text-tertiary);"> </span>
								</div>
							</div>

							{#if hovered && ui.selectionCount === 0}
								<div
									class="absolute right-3 top-1/2 flex -translate-y-1/2 gap-0.5 rounded-md p-0.5"
									style="background-color: var(--color-bg-elevated); box-shadow: var(--shadow-sm);"
								>
									<button
										onclick={(e) => handleQuickAction('Delete', group, e)}
										class="quick-action flex h-6 w-6 cursor-pointer items-center justify-center rounded"
										style="color: var(--color-text-secondary);"
										title={$i18nText('web.routes.mail.EmailList.svelte.f4326512ab')}
										aria-label={$i18nText('web.routes.mail.EmailList.svelte.05096c908d')}
									>
										<svg
											class="h-3.5 w-3.5"
											fill="none"
											stroke="currentColor"
											stroke-width="2"
											viewBox="0 0 24 24"
										>
											<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
										</svg>
									</button>
								</div>
							{/if}
						</div>
					</SwipeAction>

					<!-- Compact density (1-line) -->
				{:else}
					<div
						data-email-index={idx}
						draggable="true"
						ondragstart={(e) => handleDragStart(e, group)}
						onclick={() => handleSelect(group)}
						onkeydown={(e) => e.key === 'Enter' && handleSelect(group)}
						onmouseenter={() => (hoveredIdx = idx)}
						onmouseleave={() => (hoveredIdx = -1)}
						role="button"
						tabindex="0"
						class="email-row relative flex w-full cursor-pointer items-center gap-3 border-b px-4 text-left"
						style="
							height: var(--density-row-height);
							border-color: var(--color-border-secondary);
							background-color: {checked
							? 'var(--color-accent-subtle)'
							: selected
								? 'var(--color-accent-selection)'
								: unread
									? 'var(--color-bg-primary)'
									: 'transparent'};
							border-left: 3px solid {checked
							? 'var(--color-accent)'
							: selected
								? 'var(--color-accent-selection-border)'
								: 'transparent'};
							{focused && !selected && !checked && mail.selectedEmail
							? 'outline: 1px solid var(--color-border-focus); outline-offset: -1px; border-radius: var(--radius-sm);'
							: ''}
							transition: background-color 80ms ease;
						"
					>
						<!-- Chevron for multi-message threads -->
						{#if hasMultiple}
							<button
								onclick={(e) => handleChevronClick(e, group)}
								class="flex h-3.5 w-3.5 shrink-0 cursor-pointer items-center justify-center rounded"
								style="color: var(--color-text-tertiary);"
								title={expanded
									? $i18nText('context.eadd44d14a09c58d')
									: $i18nText('context.33f26bb4ff27422e')}
								aria-label={expanded
									? $i18nText('context.eadd44d14a09c58d')
									: $i18nText('context.33f26bb4ff27422e')}
							>
								<svg
									class="h-2.5 w-2.5"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									viewBox="0 0 24 24"
									style="transform: {expanded
										? 'rotate(90deg)'
										: 'none'}; transition: transform 120ms ease;"
								>
									<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_RIGHT} />
								</svg>
							</button>
						{:else}
							<div class="h-3.5 w-3.5 shrink-0"></div>
						{/if}

						<!-- Checkbox -->
						{#if showCheckbox}
							<button
								onclick={(e) => handleCheckboxClick(e, group)}
								class="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded border"
								style="
									border-color: {checked ? 'var(--color-accent)' : 'var(--color-checkbox-border)'};
									background-color: {checked ? 'var(--color-accent)' : 'transparent'};
								"
							>
								{#if checked}
									<svg
										class="h-2.5 w-2.5"
										fill="none"
										stroke="var(--color-text-inverse)"
										stroke-width="3"
										viewBox="0 0 24 24"
									>
										<path stroke-linecap="round" stroke-linejoin="round" d="M20 6L9 17l-5-5" />
									</svg>
								{/if}
							</button>
						{/if}

						{#if unread && !showCheckbox}
							<div
								class="h-1.5 w-1.5 shrink-0 rounded-full"
								style="background-color: var(--color-accent);"
							></div>
						{/if}
						<span
							class="w-28 shrink-0 truncate text-xs"
							style="color: {unread
								? 'var(--color-text-primary)'
								: 'var(--color-text-secondary)'}; font-weight: {unread ? '600' : '400'};"
						>
							{displayName(group)}
						</span>
						{#if hasMultiple}
							<span
								class="shrink-0 rounded-full px-1 text-[9px] font-medium"
								style="background-color: var(--color-bg-tertiary); color: var(--color-text-secondary);"
							>
								{group.messageCount}
							</span>
						{/if}
						{#if hasDraft}
							<span
								class="shrink-0 rounded border px-1 text-[9px] font-medium"
								style="border-color: var(--color-border-primary); color: var(--color-accent);"
								title={$i18nText('web.routes.mail.EmailList.svelte.5554221842')}
								>{$i18nText('mail.draftBadge')}</span
							>
						{/if}
						<span
							class="shrink-0 truncate text-xs"
							style="max-width: 40%; color: {unread
								? 'var(--color-text-primary)'
								: 'var(--color-text-secondary)'}; font-weight: {unread ? '500' : '400'};"
						>
							{email.subject || $i18nText('web.routes.mail.EmailList.svelte.7ca4cc8fb4')}
						</span>
						<span class="flex-1 truncate text-xs" style="color: var(--color-text-tertiary);">
						</span>
						{#if flagged}
							<svg
								class="h-3 w-3 shrink-0"
								fill="var(--color-warning)"
								stroke="var(--color-warning)"
								stroke-width="1"
								viewBox="0 0 24 24"
							>
								<path d={ICON_STAR} />
							</svg>
						{/if}
						{#if !hovered}
							<span
								class="w-14 shrink-0 text-right text-xs"
								style="color: var(--color-text-tertiary);"
								>{formatDate(email.receivedAt, $languageLocale)}</span
							>
						{/if}
					</div>
				{/if}
			{:else if row.kind === 'sub-row'}
				<!-- Sub-row: individual email within an expanded thread -->
				{@const email = row.email}
				{@const group = row.group}
				{@const subUnread = !email.keywords?.['$seen']}
				{@const focused = ui.focusedEmailIndex === idx}
				{@const hovered = hoveredIdx === idx}

				{#if preferences.density === 'comfortable'}
					<!-- Comfortable sub-row (2-line) -->
					<div
						data-email-index={idx}
						draggable="true"
						ondragstart={(e) => handleSubRowDragStart(e, email)}
						onclick={() => handleSubRowSelect(email, group)}
						onkeydown={(e) => e.key === 'Enter' && handleSubRowSelect(email, group)}
						onmouseenter={() => (hoveredIdx = idx)}
						onmouseleave={() => (hoveredIdx = -1)}
						role="button"
						tabindex="0"
						class="email-row subrow relative flex cursor-pointer items-center gap-2 text-left"
						style="
							margin-left: var(--density-subrow-indent);
							padding-left: 25px;
							padding-right: 1rem;
							padding-top: 0.375rem;
							padding-bottom: 0.375rem;
							background-color: var(--color-bg-secondary);
							border-left: 2px solid var(--color-subrow-border);
							{focused
							? 'outline: 2px solid var(--color-accent); outline-offset: -2px; border-radius: var(--radius-sm);'
							: ''}
						"
					>
						<Avatar email={emailSenderEmail(email)} name={emailDisplayName(email)} size={24} />
						<div class="flex flex-1 flex-col gap-0.5 overflow-hidden">
							<div class="flex items-center gap-2">
								{#if subUnread}
									<div
										class="h-1.5 w-1.5 shrink-0 rounded-full"
										style="background-color: var(--color-accent);"
									></div>
								{/if}
								<span
									class="shrink-0 text-xs"
									style="color: {subUnread
										? 'var(--color-text-primary)'
										: 'var(--color-text-secondary)'}; font-weight: {subUnread ? '600' : '400'};"
								>
									{emailDisplayName(email)}
								</span>
								{#if !hovered}
									<span class="ml-auto shrink-0 text-xs" style="color: var(--color-text-tertiary);"
										>{formatDate(email.receivedAt, $languageLocale)}</span
									>
								{/if}
							</div>
							<span class="truncate text-xs" style="color: var(--color-text-tertiary);"> </span>
						</div>

						{#if hovered && ui.selectionCount === 0}
							<div
								class="absolute right-3 top-1/2 flex -translate-y-1/2 gap-0.5 rounded-md p-0.5"
								style="background-color: var(--color-bg-elevated); box-shadow: var(--shadow-sm);"
							>
								<button
									onclick={(e) => handleSubRowQuickAction('Delete', email, group, e)}
									class="quick-action flex h-6 w-6 cursor-pointer items-center justify-center rounded"
									style="color: var(--color-text-secondary);"
									title={$i18nText('web.routes.mail.EmailList.svelte.3ae2089218')}
									aria-label={$i18nText('web.routes.mail.EmailList.svelte.9545bcd7f1')}
								>
									<svg
										class="h-3.5 w-3.5"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										viewBox="0 0 24 24"
									>
										<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
									</svg>
								</button>
							</div>
						{/if}
					</div>
				{:else if preferences.density === 'default'}
					<!-- Default sub-row (1-line with preview) -->
					<div
						data-email-index={idx}
						draggable="true"
						ondragstart={(e) => handleSubRowDragStart(e, email)}
						onclick={() => handleSubRowSelect(email, group)}
						onkeydown={(e) => e.key === 'Enter' && handleSubRowSelect(email, group)}
						onmouseenter={() => (hoveredIdx = idx)}
						onmouseleave={() => (hoveredIdx = -1)}
						role="button"
						tabindex="0"
						class="email-row subrow relative flex cursor-pointer items-center gap-2 text-left"
						style="
							height: var(--density-subrow-height);
							margin-left: var(--density-subrow-indent);
							padding-left: 25px;
							padding-right: 1rem;
							background-color: var(--color-bg-secondary);
							border-left: 2px solid var(--color-subrow-border);
							{focused
							? 'outline: 2px solid var(--color-accent); outline-offset: -2px; border-radius: var(--radius-sm);'
							: ''}
						"
					>
						<Avatar email={emailSenderEmail(email)} name={emailDisplayName(email)} size={20} />
						{#if subUnread}
							<div
								class="h-1.5 w-1.5 shrink-0 rounded-full"
								style="background-color: var(--color-accent);"
							></div>
						{/if}
						<span
							class="w-24 shrink-0 truncate text-xs"
							style="color: {subUnread
								? 'var(--color-text-primary)'
								: 'var(--color-text-secondary)'}; font-weight: {subUnread ? '600' : '400'};"
						>
							{emailDisplayName(email)}
						</span>
						<span class="flex-1 truncate text-xs" style="color: var(--color-text-tertiary);">
						</span>
						{#if !hovered}
							<span class="shrink-0 text-xs" style="color: var(--color-text-tertiary);"
								>{formatDate(email.receivedAt, $languageLocale)}</span
							>
						{/if}

						{#if hovered && ui.selectionCount === 0}
							<div
								class="absolute right-3 top-1/2 flex -translate-y-1/2 gap-0.5 rounded-md p-0.5"
								style="background-color: var(--color-bg-elevated); box-shadow: var(--shadow-sm);"
							>
								<button
									onclick={(e) => handleSubRowQuickAction('Delete', email, group, e)}
									class="quick-action flex h-5 w-5 cursor-pointer items-center justify-center rounded"
									style="color: var(--color-text-secondary);"
									title={$i18nText('web.routes.mail.EmailList.svelte.40a456331d')}
									aria-label={$i18nText('web.routes.mail.EmailList.svelte.e45326fb4b')}
								>
									<svg
										class="h-3 w-3"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										viewBox="0 0 24 24"
									>
										<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
									</svg>
								</button>
							</div>
						{/if}
					</div>
				{:else}
					<!-- Compact sub-row (1-line condensed) -->
					<div
						data-email-index={idx}
						draggable="true"
						ondragstart={(e) => handleSubRowDragStart(e, email)}
						onclick={() => handleSubRowSelect(email, group)}
						onkeydown={(e) => e.key === 'Enter' && handleSubRowSelect(email, group)}
						onmouseenter={() => (hoveredIdx = idx)}
						onmouseleave={() => (hoveredIdx = -1)}
						role="button"
						tabindex="0"
						class="email-row subrow relative flex cursor-pointer items-center gap-2 text-left"
						style="
							height: var(--density-subrow-height);
							margin-left: var(--density-subrow-indent);
							padding-left: 10px;
							padding-right: 1rem;
							background-color: var(--color-bg-secondary);
							border-left: 2px solid var(--color-subrow-border);
							{focused
							? 'outline: 2px solid var(--color-accent); outline-offset: -2px; border-radius: var(--radius-sm);'
							: ''}
						"
					>
						<Avatar email={emailSenderEmail(email)} name={emailDisplayName(email)} size={16} />
						{#if subUnread}
							<div
								class="h-1 w-1 shrink-0 rounded-full"
								style="background-color: var(--color-accent);"
							></div>
						{/if}
						<span
							class="w-24 shrink-0 truncate text-[11px]"
							style="color: {subUnread
								? 'var(--color-text-primary)'
								: 'var(--color-text-secondary)'}; font-weight: {subUnread ? '600' : '400'};"
						>
							{emailDisplayName(email)}
						</span>
						<span class="flex-1 truncate text-[11px]" style="color: var(--color-text-tertiary);">
						</span>
						{#if !hovered}
							<span
								class="w-12 shrink-0 text-right text-[11px]"
								style="color: var(--color-text-tertiary);"
								>{formatDate(email.receivedAt, $languageLocale)}</span
							>
						{/if}
					</div>
				{/if}
			{:else if row.kind === 'show-more'}
				<!-- "N more" pill to expand remaining sub-rows -->
				{@const focused = ui.focusedEmailIndex === idx}
				<div
					data-email-index={idx}
					onclick={() => ui.fullyExpandThread(row.group.threadId)}
					onkeydown={(e) => e.key === 'Enter' && ui.fullyExpandThread(row.group.threadId)}
					role="button"
					tabindex="0"
					class="email-row show-more-pill flex cursor-pointer items-center text-left"
					style="
						height: var(--density-subrow-height);
						margin-left: var(--density-subrow-indent);
						padding-left: 25px;
						padding-right: 1rem;
						border-left: 2px solid var(--color-subrow-border);
						{focused
						? 'outline: 2px solid var(--color-accent); outline-offset: -2px; border-radius: var(--radius-sm);'
						: ''}
					"
				>
					<span
						class="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs"
						style="border-color: var(--color-border-primary); color: var(--color-text-tertiary);"
					>
						<svg
							class="h-2.5 w-2.5 shrink-0"
							fill="none"
							stroke="currentColor"
							stroke-width="2.5"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_RIGHT} />
						</svg>
						{$i18nText('bound.3f4cbff43028dd7d8eec.2', { p0: String(row.hiddenCount) })}
					</span>
				</div>
			{/if}
		{/each}
		{#if !threadsProp && mail.hasMoreEmails}
			<div
				use:infiniteScroll
				class="flex items-center justify-center py-4"
				style="color: var(--color-text-tertiary);"
			>
				{#if mail.loadingMore}
					<span class="text-xs">{$i18nText('web.routes.mail.EmailList.svelte.853681b4ea')}</span>
				{/if}
			</div>
		{/if}
	</div>
{/if}

<style>
	.bulk-btn {
		transition:
			background-color 80ms ease,
			color 80ms ease;
	}
	.bulk-btn:hover {
		background-color: var(--color-bg-tertiary);
	}
	.move-menu-item {
		transition: background-color 80ms ease;
	}
	.move-menu-item:hover {
		background-color: var(--color-bg-tertiary);
	}
	.email-row {
		transition:
			background-image 80ms ease,
			background-color 80ms ease;
		border-color: var(--color-border-secondary);
	}
	.email-row:hover {
		background-image: linear-gradient(90deg, var(--color-row-hover), transparent) !important;
	}

	@media (max-width: 768px) {
		.email-row {
			min-height: var(--mobile-touch-target);
		}

		/* Disable hover effects on touch devices */
		.email-row:hover {
			background-image: none !important;
		}
	}
</style>

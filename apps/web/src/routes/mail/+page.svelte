<script lang="ts">
	import { mailboxLabel } from '@faral/i18n';
	import { t as i18nText } from '@faral/i18n';

	import SearchStatusNote from './SearchStatusNote.svelte';
	import { mail } from '$lib/stores/mail.svelte.js';
	import { compose } from '$lib/stores/compose.svelte.js';
	import { preferences } from '$lib/stores/preferences.svelte.js';
	import { isMobile } from '$lib/stores/mobile.svelte.js';
	import { toast } from '$lib/stores/toast.svelte.js';
	import { emptyMailTrash } from '$lib/api/mail.js';
	import EmailList from './EmailList.svelte';
	import EmailViewer from './EmailViewer.svelte';
	import ComposePanel from './ComposePanel.svelte';
	import ResizeHandle from '$lib/components/ResizeHandle.svelte';
	import MobileStack from '$lib/components/MobileStack.svelte';
	import { ICON_CHEVRON_LEFT, ICON_CLOSE, ICON_TRASH } from '$lib/icons.js';

	let panelSize = $state(380);
	const MIN_PANEL = 280;
	const MAX_PANEL_H = 600;
	const MAX_PANEL_V = 500;

	function handleResizeH(delta: number) {
		panelSize = Math.max(MIN_PANEL, Math.min(MAX_PANEL_H, panelSize + delta));
	}

	function handleResizeV(delta: number) {
		panelSize = Math.max(180, Math.min(MAX_PANEL_V, panelSize + delta));
	}

	function handleBack() {
		mail.clearSelection();
	}

	function handleClearSearch() {
		mail.clearSearch();
	}

	// Current mailbox name or search label
	function headerLabel(): string {
		if (mail.searchQuery) {
			return $i18nText('dynamic.28fa20131dc88b00', { p0: String(mail.searchQuery) });
		}
		const m = mail.mailboxes.find((mb) => mb.id === mail.selectedMailboxId);
		return m ? $mailboxLabel(m) : '';
	}

	function headerCount(): number {
		if (mail.searchQuery) return mail.searchTotal;
		return mail.totalEmails;
	}

	function mailboxName(): string {
		const m = mail.mailboxes.find((mb) => mb.id === mail.selectedMailboxId);
		return m ? $mailboxLabel(m) : '';
	}

	function isTrashMailbox(): boolean {
		const m = mail.mailboxes.find((mb) => mb.id === mail.selectedMailboxId);
		return m?.role === 'trash';
	}

	let emptyingTrash = $state(false);
	async function handleEmptyTrash() {
		emptyingTrash = true;
		try {
			const result = await emptyMailTrash();
			toast.success($i18nText('mail.deletedCount', { count: result.destroyed }));
			mail.loadEmails();
		} catch {
			toast.error($i18nText('web.routes.mail.page.svelte.8fd082b1ce'));
		} finally {
			emptyingTrash = false;
		}
	}
</script>

<svelte:head><title>{$i18nText('web.routes.mail.page.svelte.ab6b30b4b5')}</title></svelte:head>

<!-- Layout: right (disabled on mobile) -->
{#if preferences.layoutMode === 'right'}
	<div class="flex flex-1 overflow-hidden" style="max-width: 100vw;">
		<!-- Email list -->
		<div
			class="flex h-full flex-col overflow-hidden"
			style="width: {mail.selectedEmail || compose.isOpen
				? panelSize + 'px'
				: '100%'}; min-width: {mail.selectedEmail || compose.isOpen
				? MIN_PANEL + 'px'
				: 'auto'}; background-color: var(--color-pane-list);"
		>
			<div
				class="flex h-11 shrink-0 items-center border-b px-4"
				style="border-color: var(--color-border-primary);"
			>
				<h2 class="flex-1 truncate text-sm font-semibold" style="color: var(--color-text-primary);">
					{headerLabel()}
				</h2>
				{#if headerCount() > 0}
					<span class="ml-2 text-xs" style="color: var(--color-text-tertiary);"
						>{headerCount()}</span
					>
				{/if}
				{#if isTrashMailbox() && mail.emails.length > 0}
					<button
						onclick={handleEmptyTrash}
						disabled={emptyingTrash}
						class="ml-2 cursor-pointer text-xs font-medium disabled:opacity-50"
						style="color: var(--color-danger);"
					>
						{emptyingTrash
							? $i18nText('context.7108f8433d52a046')
							: $i18nText('context.61c77d31df414432')}
					</button>
				{/if}
				{#if mail.searchQuery}
					<button
						onclick={handleClearSearch}
						class="ml-2 flex h-5 w-5 cursor-pointer items-center justify-center rounded"
						style="color: var(--color-text-tertiary);"
						title={$i18nText('web.routes.mail.page.svelte.af29d96e8b')}
					>
						<svg
							class="h-3.5 w-3.5"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
							><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} /></svg
						>
					</button>
				{/if}
			</div>
			<div class="flex-1 overflow-y-auto">
				{#if mail.emailsLoading}
					<!-- Empty during fast load — no skeleton flash -->
				{:else if mail.isSearching}
					<EmailList loading />
				{:else if mail.searchQuery}
					<SearchStatusNote />
					{#if mail.searchResults.length === 0}
						<div
							class="flex flex-col items-center justify-center py-16"
							style="color: var(--color-text-tertiary);"
						>
							<p class="text-sm">{$i18nText('web.routes.mail.page.svelte.2b5e48d2db')}</p>
						</div>
					{:else}
						<EmailList threads={mail.threadedSearchResults} />
					{/if}
				{:else if mail.emails.length === 0}
					<div
						class="flex flex-1 flex-col items-center justify-center py-16"
						style="color: var(--color-text-tertiary);"
					>
						<svg
							class="mb-3 h-10 w-10 opacity-40"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							viewBox="0 0 24 24"
						>
							{#if isTrashMailbox()}
								<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
							{:else}
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
								/>
							{/if}
						</svg>
						<p class="text-sm">
							{isTrashMailbox()
								? $i18nText('context.7c1ed7feae4eae97')
								: $i18nText('context.71b3b705d9611f73')}
						</p>
					</div>
				{:else}
					<EmailList />
				{/if}
			</div>
		</div>

		{#if compose.isOpen}
			<ResizeHandle direction="horizontal" onresize={handleResizeH} />
			<div
				class="flex flex-1 flex-col overflow-hidden"
				style="background-color: var(--color-pane-reader); animation: fadeIn 120ms ease;"
			>
				<ComposePanel />
			</div>
		{:else if mail.selectedEmail}
			<ResizeHandle direction="horizontal" onresize={handleResizeH} />
			<div
				class="flex flex-1 flex-col overflow-hidden"
				style="background-color: var(--color-pane-reader); animation: fadeIn 120ms ease;"
			>
				<EmailViewer />
			</div>
		{/if}
	</div>

	<!-- Layout: bottom -->
{:else if preferences.layoutMode === 'bottom'}
	<div class="flex flex-1 flex-col overflow-hidden">
		<!-- Email list -->
		<div
			class="flex flex-col overflow-hidden"
			style="height: {mail.selectedEmail || compose.isOpen
				? panelSize + 'px'
				: '100%'}; min-height: {mail.selectedEmail || compose.isOpen
				? '150px'
				: 'auto'}; background-color: var(--color-pane-list);"
		>
			<div
				class="flex h-11 shrink-0 items-center border-b px-4"
				style="border-color: var(--color-border-primary);"
			>
				<h2 class="flex-1 truncate text-sm font-semibold" style="color: var(--color-text-primary);">
					{headerLabel()}
				</h2>
				{#if headerCount() > 0}
					<span class="ml-2 text-xs" style="color: var(--color-text-tertiary);"
						>{headerCount()}</span
					>
				{/if}
				{#if isTrashMailbox() && mail.emails.length > 0}
					<button
						onclick={handleEmptyTrash}
						disabled={emptyingTrash}
						class="ml-2 cursor-pointer text-xs font-medium disabled:opacity-50"
						style="color: var(--color-danger);"
					>
						{emptyingTrash
							? $i18nText('context.7108f8433d52a046')
							: $i18nText('context.61c77d31df414432')}
					</button>
				{/if}
				{#if mail.searchQuery}
					<button
						onclick={handleClearSearch}
						class="ml-2 flex h-5 w-5 cursor-pointer items-center justify-center rounded"
						style="color: var(--color-text-tertiary);"
						title={$i18nText('web.routes.mail.page.svelte.157da7bbd6')}
					>
						<svg
							class="h-3.5 w-3.5"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
							><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} /></svg
						>
					</button>
				{/if}
			</div>
			<div class="flex-1 overflow-y-auto">
				{#if mail.emailsLoading}
					<!-- Empty during fast load — no skeleton flash -->
				{:else if mail.isSearching}
					<EmailList loading />
				{:else if mail.searchQuery}
					<SearchStatusNote />
					{#if mail.searchResults.length === 0}
						<div
							class="flex flex-col items-center justify-center py-16"
							style="color: var(--color-text-tertiary);"
						>
							<p class="text-sm">{$i18nText('web.routes.mail.page.svelte.6a3645a485')}</p>
						</div>
					{:else}
						<EmailList threads={mail.threadedSearchResults} />
					{/if}
				{:else if mail.emails.length === 0}
					<div
						class="flex flex-1 flex-col items-center justify-center py-16"
						style="color: var(--color-text-tertiary);"
					>
						<svg
							class="mb-3 h-10 w-10 opacity-40"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							viewBox="0 0 24 24"
						>
							{#if isTrashMailbox()}
								<path stroke-linecap="round" stroke-linejoin="round" d={ICON_TRASH} />
							{:else}
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
								/>
							{/if}
						</svg>
						<p class="text-sm">
							{isTrashMailbox()
								? $i18nText('context.7c1ed7feae4eae97')
								: $i18nText('context.71b3b705d9611f73')}
						</p>
					</div>
				{:else}
					<EmailList />
				{/if}
			</div>
		</div>

		{#if compose.isOpen}
			<ResizeHandle direction="vertical" onresize={handleResizeV} />
			<div
				class="flex flex-1 flex-col overflow-hidden"
				style="background-color: var(--color-pane-reader); animation: fadeIn 120ms ease;"
			>
				<ComposePanel />
			</div>
		{:else if mail.selectedEmail}
			<ResizeHandle direction="vertical" onresize={handleResizeV} />
			<div
				class="flex flex-1 flex-col overflow-hidden"
				style="background-color: var(--color-pane-reader); animation: fadeIn 120ms ease;"
			>
				<EmailViewer />
			</div>
		{/if}
	</div>

	<!-- Layout: off -->
{:else if isMobile.value}
	<!-- Mobile: stack navigation with slide transitions -->
	<MobileStack
		showDetail={!!mail.selectedEmail || compose.isOpen}
		onback={() => {
			if (compose.isOpen) {
				if (compose.dirty) window.dispatchEvent(new CustomEvent('compose-autosave'));
				compose.close();
			} else {
				mail.clearSelection();
			}
		}}
	>
		{#snippet list()}
			<div
				class="flex h-11 shrink-0 items-center border-b px-4"
				style="border-color: var(--color-border-primary); background-color: var(--color-pane-list);"
			>
				<h2 class="flex-1 truncate text-sm font-semibold" style="color: var(--color-text-primary);">
					{headerLabel()}
				</h2>
				{#if headerCount() > 0}
					<span class="ml-2 text-xs" style="color: var(--color-text-tertiary);"
						>{headerCount()}</span
					>
				{/if}
				{#if mail.searchQuery}
					<button
						onclick={handleClearSearch}
						class="ml-2 flex h-5 w-5 cursor-pointer items-center justify-center rounded"
						style="color: var(--color-text-tertiary);"
						title={$i18nText('web.routes.mail.page.svelte.0cd1743266')}
					>
						<svg
							class="h-3.5 w-3.5"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
							><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} /></svg
						>
					</button>
				{/if}
			</div>
			<div class="flex-1 overflow-y-auto" style="background-color: var(--color-pane-list);">
				{#if mail.emailsLoading}
					<!-- Empty during fast load -->
				{:else if mail.isSearching}
					<EmailList loading />
				{:else if mail.searchQuery}
					<SearchStatusNote />
					{#if mail.searchResults.length === 0}
						<div
							class="flex flex-col items-center justify-center py-16"
							style="color: var(--color-text-tertiary);"
						>
							<svg
								class="mb-3 h-10 w-10 opacity-40"
								fill="none"
								stroke="currentColor"
								stroke-width="1.5"
								viewBox="0 0 24 24"
							>
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
								/>
							</svg>
							<p class="text-sm">{$i18nText('web.routes.mail.page.svelte.771c56a732')}</p>
						</div>
					{:else}
						<EmailList threads={mail.threadedSearchResults} />
					{/if}
				{:else if mail.emails.length === 0}
					<div
						class="flex flex-col items-center justify-center py-16"
						style="color: var(--color-text-tertiary);"
					>
						<svg
							class="mb-3 h-10 w-10 opacity-40"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							viewBox="0 0 24 24"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
							/>
						</svg>
						<p class="text-sm">{$i18nText('web.routes.mail.page.svelte.7d17e4c8d6')}</p>
					</div>
				{:else}
					<EmailList />
				{/if}
			</div>
		{/snippet}

		{#snippet detail()}
			{#if compose.isOpen}
				<div
					class="flex h-11 shrink-0 items-center gap-2 border-b px-4"
					style="border-color: var(--color-border-primary); background-color: var(--color-pane-reader);"
				>
					<button
						onclick={() => {
							if (compose.dirty) window.dispatchEvent(new CustomEvent('compose-autosave'));
							compose.close();
						}}
						class="mobile-back-btn flex cursor-pointer items-center justify-center rounded-md transition-colors"
						style="color: var(--color-text-secondary);"
						title={$i18nText('web.routes.mail.page.svelte.7864c83a88')}
					>
						<svg
							class="h-5 w-5"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_LEFT} />
						</svg>
					</button>
					<span class="text-sm font-medium" style="color: var(--color-text-secondary);">
						{mailboxName()}
					</span>
				</div>
				<div
					class="flex flex-1 flex-col overflow-hidden"
					style="background-color: var(--color-pane-reader);"
				>
					<ComposePanel />
				</div>
			{:else if mail.selectedEmail}
				<div
					class="flex h-11 shrink-0 items-center gap-2 border-b px-4"
					style="border-color: var(--color-border-primary); background-color: var(--color-pane-reader);"
				>
					<button
						onclick={handleBack}
						class="mobile-back-btn flex cursor-pointer items-center justify-center rounded-md transition-colors"
						style="color: var(--color-text-secondary);"
						title={$i18nText('web.routes.mail.page.svelte.127abb70af')}
					>
						<svg
							class="h-5 w-5"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_LEFT} />
						</svg>
					</button>
					<span class="text-sm font-medium" style="color: var(--color-text-secondary);">
						{mailboxName()}
					</span>
				</div>
				<div
					class="flex flex-1 flex-col overflow-hidden"
					style="background-color: var(--color-pane-reader);"
				>
					<EmailViewer />
				</div>
			{/if}
		{/snippet}
	</MobileStack>
{:else}
	<!-- Desktop: existing off-layout behavior -->
	<div
		class="flex flex-1 flex-col overflow-hidden"
		style="background-color: var(--color-pane-list);"
	>
		{#if compose.isOpen}
			<div
				class="flex h-11 shrink-0 items-center gap-2 border-b px-4"
				style="border-color: var(--color-border-primary); background-color: var(--color-pane-reader);"
			>
				<button
					onclick={() => {
						if (compose.dirty) window.dispatchEvent(new CustomEvent('compose-autosave'));
						compose.close();
					}}
					class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors"
					style="color: var(--color-text-secondary);"
					title={$i18nText('web.routes.mail.page.svelte.5f0d851334')}
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_LEFT} />
					</svg>
				</button>
				<span class="text-sm font-medium" style="color: var(--color-text-secondary);">
					{mailboxName()}
				</span>
			</div>
			<div
				class="flex flex-1 flex-col overflow-hidden"
				style="background-color: var(--color-pane-reader); animation: slideInRight 120ms ease;"
			>
				<ComposePanel />
			</div>
		{:else if mail.selectedEmail}
			<div
				class="flex h-11 shrink-0 items-center gap-2 border-b px-4"
				style="border-color: var(--color-border-primary); background-color: var(--color-pane-reader);"
			>
				<button
					onclick={handleBack}
					class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md transition-colors"
					style="color: var(--color-text-secondary);"
					title={$i18nText('web.routes.mail.page.svelte.eecefbd95e')}
				>
					<svg
						class="h-4 w-4"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CHEVRON_LEFT} />
					</svg>
				</button>
				<span class="text-sm font-medium" style="color: var(--color-text-secondary);">
					{mailboxName()}
				</span>
			</div>
			<div
				class="flex flex-1 flex-col overflow-hidden"
				style="background-color: var(--color-pane-reader); animation: slideInRight 120ms ease;"
			>
				<EmailViewer />
			</div>
		{:else}
			<div
				class="flex h-11 shrink-0 items-center border-b px-4"
				style="border-color: var(--color-border-primary);"
			>
				<h2 class="flex-1 truncate text-sm font-semibold" style="color: var(--color-text-primary);">
					{headerLabel()}
				</h2>
				{#if headerCount() > 0}
					<span class="ml-2 text-xs" style="color: var(--color-text-tertiary);"
						>{headerCount()}</span
					>
				{/if}
				{#if mail.searchQuery}
					<button
						onclick={handleClearSearch}
						class="ml-2 flex h-5 w-5 cursor-pointer items-center justify-center rounded"
						style="color: var(--color-text-tertiary);"
						title={$i18nText('web.routes.mail.page.svelte.00cfa47b45')}
					>
						<svg
							class="h-3.5 w-3.5"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
							><path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} /></svg
						>
					</button>
				{/if}
			</div>
			<div class="flex-1 overflow-y-auto">
				{#if mail.emailsLoading}
					<!-- Empty during fast load — no skeleton flash -->
				{:else if mail.isSearching}
					<EmailList loading />
				{:else if mail.searchQuery}
					<SearchStatusNote />
					{#if mail.searchResults.length === 0}
						<div
							class="flex flex-col items-center justify-center py-16"
							style="color: var(--color-text-tertiary);"
						>
							<svg
								class="mb-3 h-10 w-10 opacity-40"
								fill="none"
								stroke="currentColor"
								stroke-width="1.5"
								viewBox="0 0 24 24"
							>
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
								/>
							</svg>
							<p class="text-sm">{$i18nText('web.routes.mail.page.svelte.6faccfb5d0')}</p>
						</div>
					{:else}
						<EmailList threads={mail.threadedSearchResults} />
					{/if}
				{:else if mail.emails.length === 0}
					<div
						class="flex flex-col items-center justify-center py-16"
						style="color: var(--color-text-tertiary);"
					>
						<svg
							class="mb-3 h-10 w-10 opacity-40"
							fill="none"
							stroke="currentColor"
							stroke-width="1.5"
							viewBox="0 0 24 24"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z"
							/>
						</svg>
						<p class="text-sm">{$i18nText('web.routes.mail.page.svelte.f10cc0be52')}</p>
					</div>
				{:else}
					<EmailList />
				{/if}
			</div>
		{/if}
	</div>
{/if}

<style>
	.mobile-back-btn {
		width: var(--mobile-touch-target, 44px);
		height: var(--mobile-touch-target, 44px);
	}
</style>

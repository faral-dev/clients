<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { auth } from '$lib/stores/auth.svelte.js';
	import { chat } from '$lib/stores/chat.svelte.js';
	import { presence } from '$lib/stores/presence.svelte.js';
	import { ICON_PLUS, ICON_HASH } from '$lib/icons.js';
	import Avatar from '$lib/components/Avatar.svelte';
	import AutocompleteInput from '$lib/components/AutocompleteInput.svelte';
	import CreateChannelModal from './CreateChannelModal.svelte';
	import { stripHtml } from '$lib/utils/chat-formatting.js';
	import type { ThreadSummary } from '$lib/api/chat.js';
	import UnencryptedMark from './UnencryptedMark.svelte';

	let showCreateModal = $state(false);
	let showDMInput = $state(false);
	let dmLoading = $state(false);
	let showInviteInput = $state(false);
	let inviteLoading = $state(false);
	let showAllThreads = $state(false);

	let selectedChannel = $derived(chat.filteredChannels.find((c) => c.id === chat.selectedId));

	const THREAD_LIMIT = 6;
	let visibleThreads = $derived(
		showAllThreads ? chat.userThreads : chat.userThreads.slice(0, THREAD_LIMIT)
	);

	function handleSelectChannel(id: string) {
		chat.selectChannel(id);
	}

	function handleSelectDM(dm: { id: string; status: string; other_email?: string }) {
		if (dm.status === 'none' && dm.other_email) {
			chat.startDMByEmail(dm.other_email);
		} else {
			chat.selectDM(dm.id);
		}
	}

	async function handleStartDM(email: string) {
		if (!email.trim()) return;
		dmLoading = true;
		try {
			await chat.startDMByEmail(email.trim());
			showDMInput = false;
		} finally {
			dmLoading = false;
		}
	}

	async function handleInviteMember(email: string) {
		if (!email.trim() || !chat.selectedId) return;
		inviteLoading = true;
		try {
			const ok = await chat.inviteByEmail(chat.selectedId, email.trim());
			if (ok) {
				showInviteInput = false;
			}
		} finally {
			inviteLoading = false;
		}
	}

	function handleOpenThread(thread: ThreadSummary) {
		// First ensure the right conversation is selected, then open the thread.
		const msg = {
			id: thread.parent_id,
			channel_id: thread.channel_id,
			dm_id: thread.dm_id,
			user_id: '',
			content: thread.content,
			type: thread.type ?? 'text',
			unencrypted: thread.unencrypted,
			created_at: thread.last_reply_at,
			sender_name: thread.sender_name,
			sender_email: thread.sender_email
		};

		if (thread.channel_id && chat.selectedId !== thread.channel_id) {
			chat.selectChannel(thread.channel_id).then(() => chat.openThread(msg));
		} else if (thread.dm_id && chat.selectedId !== thread.dm_id) {
			chat.selectDM(thread.dm_id).then(() => chat.openThread(msg));
		} else {
			chat.openThread(msg);
		}
	}

	function threadLabel(thread: ThreadSummary): string {
		if (thread.channel_name) return `#${thread.channel_name}`;
		if (thread.dm_other_name) return thread.dm_other_name;
		return '';
	}
</script>

<nav class="flex flex-col gap-0.5 px-2">
	<!-- Pending invites section -->
	{#if chat.invites.length > 0}
		<div class="mb-2">
			<div class="mb-1.5 px-2.5">
				<span
					class="text-[11px] font-semibold uppercase tracking-wide"
					style="color: var(--color-text-tertiary);"
					>{$i18nText('dynamic.31c940db192bcd05', { p0: String(chat.invites.length) })}</span
				>
			</div>

			{#each chat.invites as invite}
				<div
					class="mx-1 mb-1 rounded-md border px-2.5 py-2"
					style="border-color: var(--color-border-primary); background-color: var(--color-bg-secondary);"
				>
					<p class="mb-1.5 text-xs" style="color: var(--color-text-secondary);">
						{#if invite.type === 'channel'}
							<strong style="color: var(--color-text-primary);"
								>{invite.inviter_name || invite.inviter_email}</strong
							>
							{$i18nText('manual.d3762e1803e99d92d343.1', { value: invite.name ?? '' })}
						{:else}
							<strong style="color: var(--color-text-primary);"
								>{invite.inviter_name || invite.inviter_email}</strong
							>
							{$i18nText('context.32b923626a60c7c9')}
						{/if}
					</p>
					<div class="flex gap-1.5">
						<button
							type="button"
							onclick={() => {
								if (invite.type === 'channel') chat.acceptChannelInvite(invite.id);
								else chat.acceptDMInvite(invite.id);
							}}
							class="cursor-pointer rounded px-2 py-0.5 text-xs font-medium"
							style="background-color: var(--color-accent); color: var(--color-text-inverse);"
						>
							{$i18nText('web.routes.chat.Sidebar.svelte.4901ab2ca1')}
						</button>
						<button
							type="button"
							onclick={() => {
								if (invite.type === 'channel') chat.declineChannelInvite(invite.id);
								else chat.declineDMInvite(invite.id);
							}}
							class="cursor-pointer rounded px-2 py-0.5 text-xs font-medium"
							style="background-color: var(--color-bg-tertiary); color: var(--color-text-secondary);"
						>
							{$i18nText('web.routes.chat.Sidebar.svelte.66e98e0a34')}
						</button>
					</div>
				</div>
			{/each}
		</div>
	{/if}

	<!-- Channels section: always for org, only when member for personal -->
	{#if auth.isOrganization || chat.filteredChannels.length > 0}
		<div class="mb-1">
			<div class="mb-1.5 flex items-center justify-between px-2.5">
				<span
					class="text-[11px] font-semibold uppercase tracking-wide"
					style="color: var(--color-text-tertiary);"
					>{$i18nText('web.routes.chat.Sidebar.svelte.8805e902eb')}</span
				>
				{#if auth.isOrganization}
					<button
						onclick={() => {
							showCreateModal = true;
						}}
						class="flex h-5 w-5 cursor-pointer items-center justify-center rounded"
						style="color: var(--color-text-tertiary);"
						title={$i18nText('web.routes.chat.Sidebar.svelte.834cbebdf5')}
					>
						<svg
							class="h-3.5 w-3.5"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} />
						</svg>
					</button>
				{/if}
			</div>

			{#each chat.filteredChannels as channel}
				{@const unread = chat.getUnreadCount(channel.id)}
				<button
					onclick={() => handleSelectChannel(channel.id)}
					class="sidebar-item flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm"
					style="
					background-color: {chat.selectedId === channel.id && chat.selectedType === 'channel'
						? 'var(--color-accent-subtle)'
						: 'transparent'};
					color: {chat.selectedId === channel.id && chat.selectedType === 'channel'
						? 'var(--color-accent)'
						: 'var(--color-text-secondary)'};
				"
				>
					<svg
						class="h-4 w-4 shrink-0"
						fill="none"
						stroke="currentColor"
						stroke-width="1.8"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_HASH} />
					</svg>
					<span class="flex-1 truncate {unread > 0 ? 'font-semibold' : ''}"
						>{channel.display_name || channel.name}</span
					>
					{#if unread > 0}
						<span
							class="rounded-full bg-[var(--color-danger)] text-white text-[10px] px-1.5 min-w-[18px] text-center leading-[18px]"
							>{unread}</span
						>
					{/if}
				</button>
			{/each}

			{#if chat.filteredChannels.length === 0 && !chat.loading && auth.isOrganization}
				<p class="px-2.5 py-2 text-xs" style="color: var(--color-text-tertiary);">
					{$i18nText('web.routes.chat.Sidebar.svelte.8fb0f28819')}
				</p>
			{/if}

			<!-- Invite member to selected channel (org users only, not for public channels) -->
			{#if auth.isOrganization && chat.selectedType === 'channel' && chat.selectedId && selectedChannel && selectedChannel.type !== 'public'}
				{#if showInviteInput}
					<div class="mt-1 px-2.5">
						<AutocompleteInput
							placeholder={selectedChannel.type === 'shared'
								? $i18nText('context.e7b07cd5f2bcec8c')
								: $i18nText('context.9bbc701b9992a8f3')}
							disabled={inviteLoading}
							onselect={handleInviteMember}
							mode={selectedChannel.type === 'shared' ? 'all' : 'members-only'}
						/>
					</div>
				{:else}
					<button
						type="button"
						onclick={() => {
							showInviteInput = true;
						}}
						class="sidebar-item mt-0.5 flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1 text-left text-xs"
						style="color: var(--color-text-tertiary);"
					>
						<svg
							class="h-3 w-3"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} />
						</svg>
						{selectedChannel.type === 'shared'
							? $i18nText('context.25e385513b418736')
							: $i18nText('context.b7a9243606643155')}
					</button>
				{/if}
			{/if}
		</div>
	{/if}

	<!-- DMs section -->
	<div class="mt-2 border-t pt-2" style="border-color: var(--color-border-primary);">
		<div class="mb-1.5 flex items-center justify-between px-2.5">
			<span
				class="text-[11px] font-semibold uppercase tracking-wide"
				style="color: var(--color-text-tertiary);"
				>{$i18nText('web.routes.chat.Sidebar.svelte.e693befe12')}</span
			>
			<button
				onclick={() => {
					showDMInput = !showDMInput;
				}}
				class="flex h-5 w-5 cursor-pointer items-center justify-center rounded"
				style="color: var(--color-text-tertiary);"
				title={$i18nText('web.routes.chat.Sidebar.svelte.a0bdf537ca')}
			>
				<svg
					class="h-3.5 w-3.5"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d={ICON_PLUS} />
				</svg>
			</button>
		</div>

		{#if showDMInput}
			<div class="mb-1.5 px-2.5">
				<AutocompleteInput
					placeholder={$i18nText('web.routes.chat.Sidebar.svelte.6af5a44796')}
					disabled={dmLoading}
					onselect={handleStartDM}
				/>
			</div>
		{/if}

		{#each chat.filteredDMs as dm}
			{@const dmUnread = chat.getUnreadCount(dm.id)}
			<button
				onclick={() => handleSelectDM(dm)}
				class="sidebar-item flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm"
				style="
					background-color: {chat.selectedId === dm.id && chat.selectedType === 'dm'
					? 'var(--color-accent-subtle)'
					: 'transparent'};
					color: {chat.selectedId === dm.id && chat.selectedType === 'dm'
					? 'var(--color-accent)'
					: 'var(--color-text-secondary)'};
				"
			>
				<Avatar
					email={dm.other_email || dm.id}
					name={dm.other_name || ''}
					size={24}
					showPresence={true}
					online={presence.isOnline(dm.other_email || '')}
				/>
				<span
					class="flex-1 truncate text-xs {dmUnread > 0 ? 'font-semibold' : ''}"
					style={dm.status === 'none' ? 'color: var(--color-text-tertiary);' : ''}
				>
					{dm.other_name || dm.other_email || dm.id.slice(0, 8)}
				</span>
				{#if dm.status === 'pending'}
					<span
						class="rounded px-1 py-0.5 text-[10px]"
						style="background-color: var(--color-warning-subtle); color: var(--color-warning);"
						>{$i18nText('web.routes.chat.Sidebar.svelte.87b9ac237a')}</span
					>
				{:else if dmUnread > 0}
					<span
						class="rounded-full bg-[var(--color-danger)] text-white text-[10px] px-1.5 min-w-[18px] text-center leading-[18px]"
						>{dmUnread}</span
					>
				{/if}
			</button>
		{/each}

		{#if chat.filteredDMs.length === 0}
			<p class="px-2.5 py-2 text-xs" style="color: var(--color-text-tertiary);">
				{$i18nText('web.routes.chat.Sidebar.svelte.0032778d73')}
			</p>
		{/if}
	</div>

	<!-- Threads section -->
	{#if chat.userThreads.length > 0}
		<div class="mt-2 border-t pt-2" style="border-color: var(--color-border-primary);">
			<div class="mb-1.5 px-2.5">
				<span
					class="text-[11px] font-semibold uppercase tracking-wide"
					style="color: var(--color-text-tertiary);"
					>{$i18nText('web.routes.chat.Sidebar.svelte.7a8aadf4ff')}</span
				>
			</div>

			{#each visibleThreads as thread (thread.parent_id)}
				<button
					onclick={() => handleOpenThread(thread)}
					class="sidebar-item flex w-full cursor-pointer items-start gap-2 rounded-md px-2.5 py-1.5 text-left"
					style="color: var(--color-text-secondary);"
				>
					<svg
						class="mt-0.5 h-3.5 w-3.5 shrink-0"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
						style="color: var(--color-text-tertiary);"
					>
						<path
							stroke-linecap="round"
							stroke-linejoin="round"
							d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4"
						/>
					</svg>
					<div class="min-w-0 flex-1">
						<p class="truncate text-xs">
							{#if thread.unencrypted}<UnencryptedMark compact />{/if}
							{stripHtml(thread.content)}
						</p>
						<div class="flex items-center gap-1.5">
							<span class="text-[10px]" style="color: var(--color-text-tertiary);">
								{threadLabel(thread)}
							</span>
							<span class="text-[10px]" style="color: var(--color-text-tertiary);">
								{$i18nText('count.replies', { count: thread.reply_count })}
							</span>
						</div>
					</div>
				</button>
			{/each}

			{#if chat.userThreads.length > THREAD_LIMIT}
				<button
					type="button"
					onclick={() => {
						showAllThreads = !showAllThreads;
					}}
					class="sidebar-item mt-0.5 flex w-full cursor-pointer items-center gap-2 rounded-md px-2.5 py-1 text-left text-[11px]"
					style="color: var(--color-text-tertiary);"
				>
					{#if showAllThreads}
						{$i18nText('web.routes.chat.Sidebar.svelte.98484066f0')}
					{:else}
						{$i18nText('bound.c4ffbebdfc8ba2f5c9f5.2', {
							p0: String(chat.userThreads.length - THREAD_LIMIT)
						})}
					{/if}
				</button>
			{/if}
		</div>
	{/if}
</nav>

{#if showCreateModal && auth.isOrganization}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="fixed inset-0 z-50 flex items-center justify-center"
		style="background-color: rgba(0,0,0,0.4);"
		onkeydown={(e) => {
			if (e.key === 'Escape') showCreateModal = false;
		}}
	>
		<div
			class="absolute inset-0"
			onclick={() => {
				showCreateModal = false;
			}}
			role="presentation"
		></div>
		<CreateChannelModal
			onclose={() => {
				showCreateModal = false;
			}}
		/>
	</div>
{/if}

<style>
	.sidebar-item {
		transition: background-color 80ms ease;
	}
	.sidebar-item:hover {
		background-color: var(--color-accent-subtle) !important;
	}
</style>

<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { tick } from 'svelte';
	import 'emoji-picker-element';
	import { chat } from '$lib/stores/chat.svelte.js';
	import { callStore } from '$lib/stores/call.svelte.js';
	import { auth } from '$lib/stores/auth.svelte.js';
	import { presence } from '$lib/stores/presence.svelte.js';
	import { ICON_HASH } from '$lib/icons.js';
	import Avatar from '$lib/components/Avatar.svelte';
	import ChatComposer from './ChatComposer.svelte';
	import ThreadPanel from './ThreadPanel.svelte';
	import UnencryptedMark from './UnencryptedMark.svelte';
	import {
		isHTML,
		sanitize,
		stripHtml,
		formatTime,
		formatDate
	} from '$lib/utils/chat-formatting.js';
	import type { ChatMessage } from '$lib/api/chat.js';

	let messagesContainer: HTMLDivElement | undefined = $state();
	let prevMessageCount = $state(0);
	let reactionPickerMsgId = $state<string | null>(null);

	const QUICK_EMOJIS = ['\u{1F44D}', '\u{2764}\u{FE0F}', '\u{1F602}', '\u{1F440}'];

	// Auto-scroll when new messages arrive.
	$effect(() => {
		const count = chat.messages.length;
		if (count > prevMessageCount && messagesContainer) {
			prevMessageCount = count;
			tick().then(() => {
				if (messagesContainer) {
					messagesContainer.scrollTop = messagesContainer.scrollHeight;
				}
			});
		}
	});

	function handleSend(html: string) {
		if (!html.trim()) return;
		chat.sendMessage(html);
	}

	/** Whether this message starts a new visual group (different sender, >5min gap, or system message). */
	function isNewGroup(idx: number): boolean {
		if (idx === 0) return true;
		const prev = chat.messages[idx - 1];
		const curr = chat.messages[idx];
		if (curr.type === 'system' || prev.type === 'system') return true;
		if (prev.user_id !== curr.user_id) return true;
		const gap = new Date(curr.created_at).getTime() - new Date(prev.created_at).getTime();
		return gap > 5 * 60 * 1000; // 5 minutes
	}

	/** Pre-compute message groups for rendering. */
	interface MsgGroup {
		messages: ChatMessage[];
		startIdx: number;
	}

	let messageGroups: MsgGroup[] = $derived.by(() => {
		const groups: MsgGroup[] = [];
		let current: ChatMessage[] = [];
		let startIdx = 0;
		for (let i = 0; i < chat.messages.length; i++) {
			if (isNewGroup(i) && current.length > 0) {
				groups.push({ messages: current, startIdx });
				current = [];
				startIdx = i;
			}
			current.push(chat.messages[i]);
		}
		if (current.length > 0) groups.push({ messages: current, startIdx });
		return groups;
	});

	/** Whether a date divider should be shown before this message. */
	function isNewDay(idx: number): boolean {
		if (idx === 0) return true;
		const prev = new Date(chat.messages[idx - 1].created_at);
		const curr = new Date(chat.messages[idx].created_at);
		return prev.toDateString() !== curr.toDateString();
	}

	// Check if the selected DM is pending (initiator sees "waiting").
	function isDMPending(): boolean {
		if (chat.selectedType !== 'dm') return false;
		const dm = chat.selectedDM;
		return dm?.status === 'pending';
	}

	function toggleReactionPicker(msgId: string) {
		reactionPickerMsgId = reactionPickerMsgId === msgId ? null : msgId;
	}

	function handleReactionPick(msgId: string, e: Event) {
		const detail = (e as CustomEvent).detail;
		if (!detail?.unicode) return;
		chat.addReaction(msgId, detail.unicode);
		reactionPickerMsgId = null;
	}

	function handleReactionClick(msgId: string, emoji: string, users: string[]) {
		// If user already reacted (by email match), remove; otherwise add.
		const email = auth.user?.email;
		if (email && users.includes(email)) {
			chat.removeReaction(msgId, emoji);
		} else {
			chat.addReaction(msgId, emoji);
		}
	}

	function currentUserReacted(users: string[]): boolean {
		const email = auth.user?.email;
		return !!email && users.includes(email);
	}

	function handleQuickReaction(msgId: string, emoji: string) {
		chat.addReaction(msgId, emoji);
	}

	function handleReply(msg: ChatMessage) {
		chat.setReplyTo(msg);
	}

	function getParentMessage(threadId: string): ChatMessage | undefined {
		return chat.messages.find((m) => m.id === threadId);
	}

	function scrollToMessage(msgId: string) {
		const el = messagesContainer?.querySelector(`[data-msg-id="${msgId}"]`);
		if (el) {
			el.scrollIntoView({ behavior: 'smooth', block: 'center' });
			el.classList.add('msg-highlight');
			setTimeout(() => el.classList.remove('msg-highlight'), 1500);
		}
	}
</script>

<svelte:head><title>{$i18nText('web.routes.chat.page.svelte.97f4e5a8f9')}</title></svelte:head>

{#snippet hoverToolbar(msg: ChatMessage)}
	<div class="relative mt-0.5 ml-11.5 hidden w-fit group-hover/block:block">
		<div
			class="flex items-center gap-px rounded-md border shadow-sm"
			style="border-color: var(--color-border-primary); background-color: var(--color-bg-primary);"
		>
			{#each QUICK_EMOJIS as emoji}
				<button
					type="button"
					class="flex h-7 w-7 cursor-pointer items-center justify-center text-sm hover:bg-[var(--color-bg-hover)] first:rounded-l-md"
					title={emoji}
					onclick={() => handleQuickReaction(msg.id, emoji)}>{emoji}</button
				>
			{/each}
			<button
				type="button"
				class="flex h-7 w-7 cursor-pointer items-center justify-center text-xs hover:bg-[var(--color-bg-hover)]"
				style="color: var(--color-text-tertiary);"
				title={$i18nText('web.routes.chat.page.svelte.8e0499ee1f')}
				onclick={() => toggleReactionPicker(msg.id)}>+</button
			>
			<div class="mx-0.5 h-4 w-px" style="background-color: var(--color-border-secondary);"></div>
			<button
				type="button"
				class="flex h-7 cursor-pointer items-center gap-1 px-2 text-xs hover:bg-[var(--color-bg-hover)]"
				style="color: var(--color-text-tertiary);"
				title={$i18nText('web.routes.chat.page.svelte.d2351ef613')}
				onclick={() => handleReply(msg)}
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
						d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3"
					/>
				</svg>
				{$i18nText('web.routes.chat.page.svelte.617541344c')}
			</button>
			<button
				type="button"
				class="flex h-7 cursor-pointer items-center gap-1 rounded-r-md px-2 text-xs hover:bg-[var(--color-bg-hover)]"
				style="color: var(--color-text-tertiary);"
				title={$i18nText('web.routes.chat.page.svelte.9e8fc6502d')}
				onclick={() => chat.openThread(msg)}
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
						d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4"
					/>
				</svg>
				{$i18nText('web.routes.chat.page.svelte.c4e3c27686')}
			</button>
		</div>
		{#if reactionPickerMsgId === msg.id}
			<div
				class="fixed inset-0 z-40"
				onclick={() => {
					reactionPickerMsgId = null;
				}}
				role="none"
			></div>
			<div class="absolute bottom-full left-0 z-50 mb-1">
				<emoji-picker onemoji-click={(e: Event) => handleReactionPick(msg.id, e)}></emoji-picker>
			</div>
		{/if}
	</div>
{/snippet}

{#snippet replyIndicator(msg: ChatMessage)}
	{#if msg.reply_to_id}
		{@const parent = getParentMessage(msg.reply_to_id)}
		<button
			type="button"
			class="mb-0.5 flex cursor-pointer items-center gap-1.5 text-[11px]"
			style="color: var(--color-text-tertiary);"
			onclick={() => scrollToMessage(msg.reply_to_id!)}
		>
			<svg
				class="h-3 w-3 shrink-0"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				viewBox="0 0 24 24"
			>
				<path
					stroke-linecap="round"
					stroke-linejoin="round"
					d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3"
				/>
			</svg>
			<span class="font-medium" style="color: var(--color-accent);">
				{parent?.sender_name ||
					parent?.sender_email ||
					$i18nText('web.routes.chat.page.svelte.33a1845a3f')}
			</span>
			{#if parent}
				{#if parent.unencrypted}<UnencryptedMark compact />{/if}
				<span class="max-w-[200px] truncate">{stripHtml(parent.content)}</span>
			{/if}
		</button>
	{/if}
{/snippet}

{#snippet reactionPills(msgId: string)}
	{@const groups = chat.getReactions(msgId)}
	{#if groups.length > 0}
		<div class="mt-1 flex flex-wrap gap-1">
			{#each groups as rg (rg.emoji)}
				<button
					type="button"
					class="inline-flex cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors"
					style="border-color: {currentUserReacted(rg.users)
						? 'var(--color-accent)'
						: 'var(--color-border-primary)'}; background-color: {currentUserReacted(rg.users)
						? 'var(--color-accent-subtle)'
						: 'var(--color-bg-secondary)'}; color: var(--color-text-secondary);"
					title={rg.users.join(', ')}
					onclick={() => handleReactionClick(msgId, rg.emoji, rg.users)}
				>
					<span>{rg.emoji}</span>
					<span class="text-[10px] font-medium">{rg.count}</span>
				</button>
			{/each}
			<button
				type="button"
				class="inline-flex cursor-pointer items-center rounded-full border px-2 py-0.5 text-xs hover:bg-[var(--color-bg-hover)]"
				style="border-color: var(--color-border-primary); color: var(--color-text-tertiary);"
				title={$i18nText('web.routes.chat.page.svelte.3014d05573')}
				onclick={() => toggleReactionPicker(msgId)}>+</button
			>
		</div>
	{/if}
{/snippet}

{#snippet threadSourceBadge(msg: ChatMessage)}
	{#if msg.thread_id}
		{@const parent = getParentMessage(msg.thread_id)}
		<button
			type="button"
			class="mb-0.5 flex cursor-pointer items-center gap-1 text-[11px] hover:underline"
			style="color: var(--color-text-tertiary);"
			onclick={() => {
				if (parent) chat.openThread(parent);
			}}
		>
			<svg
				class="h-3 w-3 shrink-0"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				viewBox="0 0 24 24"
			>
				<path
					stroke-linecap="round"
					stroke-linejoin="round"
					d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4"
				/>
			</svg>
			<span>{$i18nText('web.routes.chat.page.svelte.0518ae7fc2')}</span>
		</button>
	{/if}
{/snippet}

{#snippet systemMessage(msg: ChatMessage)}
	<div class="flex items-center justify-center py-1.5" data-msg-id={msg.id}>
		<div
			class="rounded-full px-3 py-0.5 text-xs"
			style="background: var(--color-bg-secondary); color: var(--color-text-tertiary);"
		>
			{msg.content}
			<span class="ml-1 text-[10px]">{formatTime(msg.created_at)}</span>
		</div>
	</div>
	{@render threadIndicator(msg)}
{/snippet}

{#snippet threadIndicator(msg: ChatMessage)}
	{#if msg.reply_count && msg.reply_count > 0}
		<button
			type="button"
			class="mt-1 flex cursor-pointer items-center gap-1.5 text-xs font-medium hover:underline"
			style="color: var(--color-accent);"
			onclick={() => chat.openThread(msg)}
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
					d="M20 13V6a2 2 0 00-2-2H6a2 2 0 00-2 2v7m16 0v5a2 2 0 01-2 2H6a2 2 0 01-2-2v-5m16 0h-2.586a1 1 0 00-.707.293l-2.414 2.414a1 1 0 01-.707.293h-3.172a1 1 0 01-.707-.293l-2.414-2.414A1 1 0 006.586 13H4"
				/>
			</svg>
			{$i18nText('count.replies', { count: msg.reply_count })}
		</button>
	{/if}
{/snippet}

{#if !chat.selectedId}
	<!-- No selection placeholder -->
	<div
		class="flex flex-1 items-center justify-center"
		style="background-color: var(--color-pane-reader);"
	>
		<div class="text-center">
			<svg
				class="mx-auto mb-3 h-12 w-12"
				fill="none"
				stroke="currentColor"
				stroke-width="1"
				viewBox="0 0 24 24"
				style="color: var(--color-text-tertiary);"
			>
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_HASH} />
			</svg>
			<p class="text-sm" style="color: var(--color-text-tertiary);">
				{$i18nText('web.routes.chat.page.svelte.434a825eeb')}
			</p>
		</div>
	</div>
{:else}
	<div class="relative flex flex-1 overflow-hidden">
		<div
			class="flex flex-1 flex-col overflow-hidden"
			style="background-color: var(--color-pane-reader);"
		>
			<!-- Header -->
			<div
				class="flex items-center gap-2 border-b px-4 py-2.5"
				style="border-color: var(--color-border-primary);"
			>
				{#if chat.selectedType === 'channel' && chat.selectedChannel}
					<svg
						class="h-5 w-5 shrink-0"
						fill="none"
						stroke="currentColor"
						stroke-width="1.8"
						viewBox="0 0 24 24"
						style="color: var(--color-text-tertiary);"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_HASH} />
					</svg>
					<span class="font-medium text-sm" style="color: var(--color-text-primary);">
						{chat.selectedChannel.display_name || chat.selectedChannel.name}
					</span>
					{#if chat.selectedChannel.topic}
						<span class="mx-2 text-xs" style="color: var(--color-text-tertiary);">|</span>
						<span class="truncate text-xs" style="color: var(--color-text-tertiary);">
							{chat.selectedChannel.topic}
						</span>
					{/if}
					<button
						type="button"
						class="ml-auto flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-[var(--color-bg-hover)]"
						style="color: var(--color-text-tertiary);"
						title={$i18nText('web.routes.chat.page.svelte.d69435cb2d')}
						onclick={() => {
							const ch = chat.selectedChannel;
							if (ch) callStore.startChannelCall(ch.id, ch.display_name || ch.name);
						}}
					>
						<svg
							class="h-4.5 w-4.5"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path
								stroke-linecap="round"
								stroke-linejoin="round"
								d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z"
							/>
						</svg>
					</button>
				{:else if chat.selectedType === 'dm'}
					{#if chat.selectedDM}
						<Avatar
							email={chat.selectedDM.other_email || chat.selectedDM.id}
							name={chat.selectedDM.other_name || ''}
							size={24}
							showPresence={true}
							online={presence.isOnline(chat.selectedDM.other_email || '')}
						/>
					{/if}
					<span class="font-medium text-sm" style="color: var(--color-text-primary);">
						{chat.selectedDM?.other_name ||
							chat.selectedDM?.other_email ||
							$i18nText('web.routes.chat.page.svelte.b97115d43c')}
					</span>
					{#if isDMPending()}
						<span
							class="rounded px-1.5 py-0.5 text-[10px]"
							style="background-color: var(--color-warning-subtle); color: var(--color-warning);"
							>{$i18nText('web.routes.chat.page.svelte.fa63c99d17')}</span
						>
					{/if}
					{#if !isDMPending() && chat.selectedDM}
						<button
							type="button"
							class="ml-auto flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-md hover:bg-[var(--color-bg-hover)]"
							style="color: var(--color-text-tertiary);"
							title={$i18nText('web.routes.chat.page.svelte.ee1389686b')}
							onclick={() => {
								const dm = chat.selectedDM;
								if (dm) callStore.initiateCall(dm.id, dm.other_name ?? '', dm.other_email ?? '');
							}}
						>
							<svg
								class="h-4.5 w-4.5"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								viewBox="0 0 24 24"
							>
								<path
									stroke-linecap="round"
									stroke-linejoin="round"
									d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z"
								/>
							</svg>
						</button>
					{/if}
				{/if}
			</div>

			<!-- Channel call banner -->
			{#if chat.selectedType === 'channel' && chat.selectedId && callStore.activeChannelCalls.has(chat.selectedId)}
				{@const info = callStore.activeChannelCalls.get(chat.selectedId)}
				{@const inThisCall =
					callStore.activeCall?.roomType === 'channel' &&
					callStore.activeCall?.channelId === chat.selectedId}
				<div
					class="flex items-center gap-2 border-b px-4 py-2"
					style="border-color: var(--color-border-primary); background-color: {inThisCall
						? 'rgba(139, 92, 246, 0.1)'
						: 'var(--color-success-subtle, #dcfce7)'};"
				>
					<div
						class="h-2 w-2 animate-pulse rounded-full {inThisCall
							? 'bg-purple-500'
							: 'bg-green-500'}"
					></div>
					<span
						class="text-xs font-medium"
						style="color: {inThisCall ? 'rgb(139, 92, 246)' : 'var(--color-success, #16a34a)'};"
					>
						{#if inThisCall}
							{$i18nText('context.019d9ad362badedf')}{info?.participantCount
								? ` \u00B7 ${info.participantCount} participant${info.participantCount === 1 ? '' : 's'}`
								: ''}
						{:else}
							{$i18nText('context.b4314f43de0423a3')}{info?.participantCount
								? ` \u00B7 ${info.participantCount} participant${info.participantCount === 1 ? '' : 's'}`
								: ''}
						{/if}
					</span>
					{#if !inThisCall}
						<button
							type="button"
							class="ml-auto rounded-md px-3 py-1 text-xs font-medium text-white"
							style="background-color: var(--color-success, #16a34a);"
							onclick={() => {
								const ch = chat.selectedChannel;
								const i = callStore.activeChannelCalls.get(chat.selectedId!);
								if (ch && i) callStore.joinChannelCall(ch.id, i.callId, ch.display_name || ch.name);
							}}
						>
							{$i18nText('web.routes.chat.page.svelte.87a50b64c2')}
						</button>
					{/if}
				</div>
			{/if}

			<!-- Messages -->
			<div bind:this={messagesContainer} class="flex-1 overflow-y-auto px-4 py-3">
				{#if chat.messagesLoading}
					<div class="flex items-center justify-center py-8">
						<span class="text-sm" style="color: var(--color-text-tertiary);"
							>{$i18nText('web.routes.chat.page.svelte.effcb22484')}</span
						>
					</div>
				{:else if isDMPending()}
					<div class="flex items-center justify-center py-8">
						<span class="text-sm" style="color: var(--color-text-tertiary);">
							{$i18nText('web.routes.chat.page.svelte.48529d40fb')}
						</span>
					</div>
				{:else if chat.messages.length === 0}
					<div class="flex items-center justify-center py-8">
						<span class="text-sm" style="color: var(--color-text-tertiary);">
							{$i18nText('web.routes.chat.page.svelte.9769eb86f9')}
						</span>
					</div>
				{:else}
					<div class="flex flex-col">
						{#each messageGroups as grp (grp.messages[0].id)}
							{@const firstMsg = grp.messages[0]}
							{@const lastMsg = grp.messages[grp.messages.length - 1]}
							{#if isNewDay(grp.startIdx)}
								<div class="relative my-4 flex items-center px-1">
									<div
										class="flex-1 border-t"
										style="border-color: var(--color-border-primary);"
									></div>
									<span
										class="mx-3 shrink-0 rounded-full border px-3 py-0.5 text-[11px] font-medium"
										style="border-color: var(--color-border-primary); color: var(--color-text-tertiary); background-color: var(--color-pane-reader);"
									>
										{formatDate(firstMsg.created_at)}
									</span>
									<div
										class="flex-1 border-t"
										style="border-color: var(--color-border-primary);"
									></div>
								</div>
							{:else if grp.startIdx > 0}
								<div
									class="mx-4 mt-4 mb-1 border-t"
									style="border-color: var(--color-border-primary);"
								></div>
							{/if}
							<!-- System message group -->
							{#if firstMsg.type === 'system'}
								{#each grp.messages as msg (msg.id)}
									{@render systemMessage(msg)}
								{/each}
							{:else}
								<!-- Message group -->
								<div class="group/block rounded-sm pb-0.5 hover:bg-[var(--color-bg-hover)]">
									<!-- Group header: avatar + name + first message -->
									<div
										class="relative flex items-start gap-2.5 px-4 pt-2 pb-0.5"
										data-msg-id={firstMsg.id}
									>
										<div class="mt-0.5">
											<Avatar
												email={firstMsg.sender_email || firstMsg.user_id}
												name={firstMsg.sender_name}
												size={36}
												showPresence={true}
												online={presence.isOnline(firstMsg.sender_email || '')}
											/>
										</div>
										<div class="min-w-0 flex-1">
											{@render replyIndicator(firstMsg)}
											{@render threadSourceBadge(firstMsg)}
											<div class="flex items-baseline gap-2">
												<span
													class="text-[13px] font-bold"
													style="color: var(--color-text-primary);"
												>
													{firstMsg.sender_name ||
														firstMsg.sender_email ||
														$i18nText('web.routes.chat.page.svelte.d313d700ae')}
												</span>
												<span class="text-[11px]" style="color: var(--color-text-tertiary);">
													{formatTime(firstMsg.created_at)}
												</span>
												{#if firstMsg.edited_at}
													<span class="text-[10px]" style="color: var(--color-text-tertiary);"
														>{$i18nText('web.routes.chat.page.svelte.190e4937df')}</span
													>
												{/if}
												{#if firstMsg.unencrypted}<UnencryptedMark />{/if}
											</div>
											{#if isHTML(firstMsg.content)}
												<div
													class="chat-msg-body break-words text-sm leading-[1.46]"
													style="color: var(--color-text-secondary);"
												>
													<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitize() is DOMPurify with a tag allowlist (chat-formatting.ts) -->
													{@html sanitize(firstMsg.content)}
												</div>
											{:else}
												<p
													class="whitespace-pre-wrap break-words text-sm leading-[1.46]"
													style="color: var(--color-text-secondary);"
												>
													{firstMsg.content}
												</p>
											{/if}
											{@render reactionPills(firstMsg.id)}
											{@render threadIndicator(firstMsg)}
										</div>
									</div>
									<!-- Continuation messages -->
									{#each grp.messages.slice(1) as msg (msg.id)}
										<div
											class="group/msg relative flex items-start gap-2.5 px-4 py-px"
											data-msg-id={msg.id}
										>
											<div class="flex h-0 w-9 shrink-0 items-center justify-center">
												<span
													class="hidden text-[10px] group-hover/msg:inline"
													style="color: var(--color-text-tertiary);"
												>
													{formatTime(msg.created_at)}
												</span>
											</div>
											<div class="min-w-0 flex-1">
												{@render replyIndicator(msg)}
												{@render threadSourceBadge(msg)}
												{#if msg.unencrypted}<div><UnencryptedMark /></div>{/if}
												{#if isHTML(msg.content)}
													<div
														class="chat-msg-body break-words text-sm leading-[1.46]"
														style="color: var(--color-text-secondary);"
													>
														<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitize() is DOMPurify with a tag allowlist (chat-formatting.ts) -->
														{@html sanitize(msg.content)}
														{#if msg.edited_at}
															<span class="text-[10px]" style="color: var(--color-text-tertiary);">
																{$i18nText('web.routes.chat.page.svelte.ee7066b621')}</span
															>
														{/if}
													</div>
												{:else}
													<p
														class="whitespace-pre-wrap break-words text-sm leading-[1.46]"
														style="color: var(--color-text-secondary);"
													>
														{msg.content}
														{#if msg.edited_at}
															<span class="text-[10px]" style="color: var(--color-text-tertiary);">
																{$i18nText('web.routes.chat.page.svelte.4296415a2c')}</span
															>
														{/if}
													</p>
												{/if}
												{@render reactionPills(msg.id)}
												{@render threadIndicator(msg)}
											</div>
										</div>
									{/each}
									<!-- Single toolbar for the whole group -->
									{@render hoverToolbar(lastMsg)}
								</div>
							{/if}
						{/each}
					</div>
				{/if}
			</div>

			<!-- Reply-to preview bar -->
			{#if chat.replyingTo}
				<div
					class="flex items-center gap-2 border-t px-4 py-2"
					style="border-color: var(--color-border-primary); background-color: var(--color-bg-secondary);"
				>
					<svg
						class="h-3.5 w-3.5 shrink-0"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
						style="color: var(--color-text-tertiary);"
					>
						<path
							stroke-linecap="round"
							stroke-linejoin="round"
							d="M9 15L3 9m0 0l6-6M3 9h12a6 6 0 010 12h-3"
						/>
					</svg>
					<span class="text-xs" style="color: var(--color-text-tertiary);"
						>{$i18nText('web.routes.chat.page.svelte.429dd8a50c')}</span
					>
					<span class="text-xs font-medium" style="color: var(--color-text-primary);">
						{chat.replyingTo.sender_name || chat.replyingTo.sender_email}
					</span>
					{#if chat.replyingTo.unencrypted}<UnencryptedMark compact />{/if}
					<span class="max-w-[300px] truncate text-xs" style="color: var(--color-text-tertiary);">
						{stripHtml(chat.replyingTo.content)}
					</span>
					<button
						type="button"
						class="ml-auto flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded hover:bg-[var(--color-bg-hover)]"
						style="color: var(--color-text-tertiary);"
						title={$i18nText('web.routes.chat.page.svelte.b1dc540fdc')}
						onclick={() => chat.clearReplyTo()}
					>
						<svg
							class="h-3.5 w-3.5"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
						</svg>
					</button>
				</div>
			{/if}

			<!-- Composer (hidden when DM is pending) -->
			{#if !isDMPending()}
				<ChatComposer
					onSend={handleSend}
					placeholder={chat.replyingTo
						? $i18nText('context.e963f21cc2c3ba2d', {
								p0: String(chat.replyingTo.sender_name || chat.replyingTo.sender_email)
							})
						: $i18nText('context.8900964c4a46a446')}
					mentionContext={() => ({
						selectedId: chat.selectedId,
						selectedType: chat.selectedType,
						dmOtherName: chat.selectedDM?.other_name,
						dmOtherEmail: chat.selectedDM?.other_email,
						currentUserEmail: auth.user?.email
					})}
				/>
			{/if}
		</div>
	</div>

	{#if chat.threadOpen}
		<!-- Backdrop -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="absolute inset-0 z-30 bg-black/25 transition-opacity"
			onclick={() => chat.closeThread()}
			onkeydown={(e) => {
				if (e.key === 'Escape') chat.closeThread();
			}}
		></div>
		<!-- Thread overlay — full-screen on mobile, side panel on desktop -->
		<div class="chat-thread-panel absolute inset-y-0 right-0 z-40 w-[480px] shadow-xl">
			<ThreadPanel />
		</div>
	{/if}
{/if}

<style>
	:global(.chat-msg-body p) {
		margin: 0;
	}

	:global(.chat-msg-body code) {
		background-color: var(--color-bg-tertiary);
		border-radius: 3px;
		padding: 0.15em 0.3em;
		font-size: 0.85em;
		font-family: 'JetBrains Mono', 'Berkeley Mono', monospace;
	}

	:global(.chat-msg-body pre) {
		background-color: var(--color-bg-tertiary);
		border-radius: 6px;
		padding: 0.75em 1em;
		font-family: 'JetBrains Mono', 'Berkeley Mono', monospace;
		font-size: 0.85em;
		overflow-x: auto;
		margin: 0.25em 0;
	}

	:global(.chat-msg-body pre code) {
		background: none;
		padding: 0;
		border-radius: 0;
	}

	:global(.chat-msg-body blockquote) {
		border-left: 3px solid var(--color-border-primary);
		padding-left: 1em;
		margin: 0.25em 0;
		color: var(--color-text-tertiary);
	}

	:global(.chat-msg-body ul),
	:global(.chat-msg-body ol) {
		padding-left: 1.5em;
		margin: 0.25em 0;
	}

	:global(.chat-msg-body a) {
		color: var(--color-accent);
		text-decoration: underline;
	}

	:global(.chat-msg-body .mention) {
		background-color: var(--color-accent-subtle);
		color: var(--color-accent);
		border-radius: 3px;
		padding: 0 2px;
		font-weight: 500;
	}

	:global(.msg-highlight) {
		animation: highlight-flash 1.5s ease-out;
	}

	@keyframes highlight-flash {
		0% {
			background-color: var(--color-accent-subtle);
		}
		100% {
			background-color: transparent;
		}
	}

	@media (max-width: 768px) {
		/* Thread panel full-screen on mobile */
		.chat-thread-panel {
			width: 100% !important;
			left: 0;
		}
	}
</style>

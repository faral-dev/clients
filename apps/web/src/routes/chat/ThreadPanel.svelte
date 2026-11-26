<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { tick } from 'svelte';
	import { auth } from '$lib/stores/auth.svelte.js';
	import { chat } from '$lib/stores/chat.svelte.js';
	import { presence } from '$lib/stores/presence.svelte.js';
	import Avatar from '$lib/components/Avatar.svelte';
	import ChatComposer from './ChatComposer.svelte';
	import UnencryptedMark from './UnencryptedMark.svelte';
	import { isHTML, sanitize, formatTime } from '$lib/utils/chat-formatting.js';

	let repliesContainer: HTMLDivElement | undefined = $state();
	let prevReplyCount = $state(0);

	// Auto-scroll when new thread replies arrive.
	$effect(() => {
		const count = chat.threadReplies.length;
		if (count > prevReplyCount && repliesContainer) {
			prevReplyCount = count;
			tick().then(() => {
				if (repliesContainer) {
					repliesContainer.scrollTop = repliesContainer.scrollHeight;
				}
			});
		}
	});

	let alsoSendToChannel = $state(false);

	function handleThreadSend(html: string) {
		if (!html.trim()) return;
		chat.sendThreadReply(html, alsoSendToChannel);
	}
</script>

<div
	class="flex h-full flex-col border-l"
	style="border-color: var(--color-border-primary); background-color: var(--color-pane-reader);"
>
	<!-- Header -->
	<div
		class="flex items-center justify-between border-b px-4 py-2.5"
		style="border-color: var(--color-border-primary);"
	>
		<span class="text-sm font-medium" style="color: var(--color-text-primary);"
			>{$i18nText('web.routes.chat.ThreadPanel.svelte.79107293f2')}</span
		>
		<button
			type="button"
			class="flex h-6 w-6 cursor-pointer items-center justify-center rounded hover:bg-[var(--color-bg-hover)]"
			style="color: var(--color-text-tertiary);"
			title={$i18nText('web.routes.chat.ThreadPanel.svelte.4bce10161a')}
			onclick={() => chat.closeThread()}
		>
			<svg class="h-4 w-4" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
				<path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
			</svg>
		</button>
	</div>

	<!-- Scrollable area -->
	<div bind:this={repliesContainer} class="flex-1 overflow-y-auto px-4 py-3">
		{#if chat.threadLoading}
			<div class="flex items-center justify-center py-8">
				<span class="text-sm" style="color: var(--color-text-tertiary);"
					>{$i18nText('web.routes.chat.ThreadPanel.svelte.c87c2d1298')}</span
				>
			</div>
		{:else}
			<!-- Parent message -->
			{#if chat.threadParent}
				<div class="flex items-start gap-2.5 pb-3">
					<div class="mt-0.5">
						<Avatar
							email={chat.threadParent.sender_email || chat.threadParent.user_id}
							name={chat.threadParent.sender_name}
							size={36}
							showPresence={true}
							online={presence.isOnline(chat.threadParent.sender_email || '')}
						/>
					</div>
					<div class="min-w-0 flex-1">
						<div class="flex items-baseline gap-2">
							<span class="text-[13px] font-bold" style="color: var(--color-text-primary);">
								{chat.threadParent.sender_name ||
									chat.threadParent.sender_email ||
									$i18nText('web.routes.chat.ThreadPanel.svelte.47bf95f9e1')}
							</span>
							<span class="text-[11px]" style="color: var(--color-text-tertiary);">
								{formatTime(chat.threadParent.created_at)}
							</span>
							{#if chat.threadParent.unencrypted}<UnencryptedMark />{/if}
						</div>
						{#if isHTML(chat.threadParent.content)}
							<div
								class="chat-msg-body break-words text-sm leading-[1.46]"
								style="color: var(--color-text-secondary);"
							>
								<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitize() is DOMPurify with a tag allowlist (chat-formatting.ts) -->
								{@html sanitize(chat.threadParent.content)}
							</div>
						{:else}
							<p
								class="whitespace-pre-wrap break-words text-sm leading-[1.46]"
								style="color: var(--color-text-secondary);"
							>
								{chat.threadParent.content}
							</p>
						{/if}
					</div>
				</div>
			{/if}

			<!-- Divider with reply count -->
			<div class="relative my-2 flex items-center">
				<div class="flex-1 border-t" style="border-color: var(--color-border-primary);"></div>
				<span
					class="mx-3 shrink-0 text-[11px] font-medium"
					style="color: var(--color-text-tertiary);"
				>
					{$i18nText('count.replies', { count: chat.threadReplies.length })}
				</span>
				<div class="flex-1 border-t" style="border-color: var(--color-border-primary);"></div>
			</div>

			<!-- Replies -->
			{#each chat.threadReplies as reply (reply.id)}
				{#if reply.type === 'system'}
					<div class="flex items-center justify-center py-1.5">
						<div
							class="rounded-full px-3 py-0.5 text-xs"
							style="background: var(--color-bg-secondary); color: var(--color-text-tertiary);"
						>
							{reply.content}
							<span class="ml-1 text-[10px]">{formatTime(reply.created_at)}</span>
						</div>
					</div>
				{:else}
					<div class="flex items-start gap-2.5 py-1.5">
						<div class="mt-0.5">
							<Avatar
								email={reply.sender_email || reply.user_id}
								name={reply.sender_name}
								size={28}
								showPresence={true}
								online={presence.isOnline(reply.sender_email || '')}
							/>
						</div>
						<div class="min-w-0 flex-1">
							<div class="flex items-baseline gap-2">
								<span class="text-[12px] font-bold" style="color: var(--color-text-primary);">
									{reply.sender_name ||
										reply.sender_email ||
										$i18nText('web.routes.chat.ThreadPanel.svelte.5bca44f97f')}
								</span>
								<span class="text-[10px]" style="color: var(--color-text-tertiary);">
									{formatTime(reply.created_at)}
								</span>
								{#if reply.edited_at}
									<span class="text-[10px]" style="color: var(--color-text-tertiary);"
										>{$i18nText('web.routes.chat.ThreadPanel.svelte.d20964eaed')}</span
									>
								{/if}
								{#if reply.unencrypted}<UnencryptedMark />{/if}
							</div>
							{#if isHTML(reply.content)}
								<div
									class="chat-msg-body break-words text-sm leading-[1.46]"
									style="color: var(--color-text-secondary);"
								>
									<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitize() is DOMPurify with a tag allowlist (chat-formatting.ts) -->
									{@html sanitize(reply.content)}
								</div>
							{:else}
								<p
									class="whitespace-pre-wrap break-words text-sm leading-[1.46]"
									style="color: var(--color-text-secondary);"
								>
									{reply.content}
								</p>
							{/if}
						</div>
					</div>
				{/if}
			{/each}

			{#if chat.threadReplies.length === 0}
				<div class="flex items-center justify-center py-4">
					<span class="text-xs" style="color: var(--color-text-tertiary);">
						{$i18nText('web.routes.chat.ThreadPanel.svelte.0dabaf9b2c')}
					</span>
				</div>
			{/if}
		{/if}
	</div>

	<!-- Also send to conversation checkbox -->
	<label
		class="flex cursor-pointer items-center gap-2 border-t px-4 py-1.5"
		style="border-color: var(--color-border-primary);"
	>
		<button
			type="button"
			onclick={() => {
				alsoSendToChannel = !alsoSendToChannel;
			}}
			class="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded border"
			style="
				border-color: {alsoSendToChannel ? 'var(--color-accent)' : 'var(--color-checkbox-border)'};
				background-color: {alsoSendToChannel ? 'var(--color-accent)' : 'transparent'};
			"
		>
			{#if alsoSendToChannel}
				<svg
					class="h-2.5 w-2.5"
					fill="none"
					stroke="var(--color-text-inverse)"
					stroke-width="3"
					viewBox="0 0 24 24"
				>
					<path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
				</svg>
			{/if}
		</button>
		<span class="text-xs" style="color: var(--color-text-tertiary);">
			{#if chat.selectedType === 'channel'}
				{$i18nText('bound.d18aa2f4666c25dfd3ec.1', {
					p0: String(
						chat.selectedChannel?.display_name ||
							chat.selectedChannel?.name ||
							$i18nText('fallback.context.3')
					)
				})}
			{:else}
				{$i18nText('web.routes.chat.ThreadPanel.svelte.16e8f959a9')}
			{/if}
		</span>
	</label>

	<!-- Composer -->
	<ChatComposer
		onSend={handleThreadSend}
		placeholder={$i18nText('web.routes.chat.ThreadPanel.svelte.9e134ad552')}
		mentionContext={() => ({
			selectedId: chat.selectedId,
			selectedType: chat.selectedType,
			dmOtherName: chat.selectedDM?.other_name,
			dmOtherEmail: chat.selectedDM?.other_email,
			currentUserEmail: auth.user?.email
		})}
	/>
</div>

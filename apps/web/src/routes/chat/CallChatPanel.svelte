<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { tick, onMount } from 'svelte';
	import { chat } from '$lib/stores/chat.svelte.js';
	import { auth } from '$lib/stores/auth.svelte.js';
	import ChatComposer from './ChatComposer.svelte';
	import UnencryptedMark from './UnencryptedMark.svelte';
	import { isHTML, sanitize, formatTime } from '$lib/utils/chat-formatting.js';
	import * as chatApi from '$lib/api/chat.js';

	interface Props {
		threadMessageId: string;
		channelId: string;
	}

	let { threadMessageId, channelId }: Props = $props();

	let repliesContainer: HTMLDivElement | undefined = $state();
	let prevReplyCount = $state(0);
	let initialLoading = $state(true);

	onMount(() => {
		loadReplies();
		return () => {
			chat.clearCallChatThread();
		};
	});

	async function loadReplies() {
		try {
			const result = await chatApi.getThreadReplies(threadMessageId);
			await chat.setCallChatThread(threadMessageId, result.replies ?? []);
		} catch {
			await chat.setCallChatThread(threadMessageId);
		} finally {
			initialLoading = false;
		}
	}

	// Auto-scroll when new replies arrive.
	$effect(() => {
		const count = chat.callChatReplies.length;
		if (count > prevReplyCount && repliesContainer) {
			prevReplyCount = count;
			tick().then(() => {
				if (repliesContainer) {
					repliesContainer.scrollTop = repliesContainer.scrollHeight;
				}
			});
		}
	});

	function handleSend(html: string) {
		if (!html.trim()) return;
		// Through the store, so this reply is encrypted like every other message. It used to
		// post the plaintext straight to the API.
		void chat.sendCallThreadReply(channelId, threadMessageId, html);
	}
</script>

<div
	class="flex h-full w-[300px] flex-col border-l"
	style="border-color: var(--color-border-primary); background-color: rgba(0, 0, 0, 0.85);"
>
	<!-- Header -->
	<div class="flex items-center border-b px-3 py-2" style="border-color: rgba(255, 255, 255, 0.1);">
		<span class="text-xs font-medium text-white/80"
			>{$i18nText('web.routes.chat.CallChatPanel.svelte.98df4c9769')}</span
		>
	</div>

	<!-- Messages -->
	<div bind:this={repliesContainer} class="flex-1 overflow-y-auto px-3 py-2">
		{#if initialLoading}
			<div class="flex items-center justify-center py-4">
				<span class="text-xs text-white/40"
					>{$i18nText('web.routes.chat.CallChatPanel.svelte.5cd8f9628e')}</span
				>
			</div>
		{:else if chat.callChatReplies.length === 0}
			<div class="flex items-center justify-center py-4">
				<span class="text-xs text-white/40"
					>{$i18nText('web.routes.chat.CallChatPanel.svelte.baeb91d127')}</span
				>
			</div>
		{:else}
			{#each chat.callChatReplies as msg (msg.id)}
				{#if msg.type === 'system'}
					<div class="flex items-center justify-center py-1">
						<div class="rounded-full bg-white/10 px-2 py-0.5 text-[10px] text-white/50">
							{msg.content}
						</div>
					</div>
				{:else}
					<div class="py-1">
						<div class="flex items-baseline gap-1.5">
							<span class="text-[11px] font-semibold text-white/90">
								{msg.sender_name ||
									msg.sender_email ||
									$i18nText('web.routes.chat.CallChatPanel.svelte.5742af99bc')}
							</span>
							<span class="text-[9px] text-white/40">
								{formatTime(msg.created_at)}
							</span>
							{#if msg.unencrypted}
								<span class="text-white/80"><UnencryptedMark /></span>
							{/if}
						</div>
						{#if isHTML(msg.content)}
							<div class="call-chat-body break-words text-xs leading-relaxed text-white/70">
								<!-- eslint-disable-next-line svelte/no-at-html-tags -- sanitize() is DOMPurify with a tag allowlist (chat-formatting.ts) -->
								{@html sanitize(msg.content)}
							</div>
						{:else}
							<p class="whitespace-pre-wrap break-words text-xs leading-relaxed text-white/70">
								{msg.content}
							</p>
						{/if}
					</div>
				{/if}
			{/each}
		{/if}
	</div>

	<!-- Composer -->
	<div class="border-t" style="border-color: rgba(255, 255, 255, 0.1);">
		<ChatComposer
			onSend={handleSend}
			placeholder={$i18nText('web.routes.chat.CallChatPanel.svelte.9acb072708')}
			mentionContext={() => ({
				selectedId: channelId,
				selectedType: 'channel' as const,
				dmOtherName: undefined,
				dmOtherEmail: undefined,
				currentUserEmail: auth.user?.email
			})}
		/>
	</div>
</div>

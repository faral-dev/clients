<script lang="ts">
	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import { page } from '$app/state';
	import { onMount } from 'svelte';
	import {
		getPortalMetadata,
		getPortalMessages,
		sendPortalReply,
		type PortalMetadataResponse
	} from '$lib/api/portal.js';
	import { decryptFromPortal, encryptForPortal } from '$lib/vault/portal-crypto.js';
	import { NO_REPLY_KEY, openPortalBody, replyKeyOf } from '$lib/vault/portal-envelope.js';
	import { sanitizeHTML } from '$lib/utils/sanitize.js';
	import { splitQuoted } from './split-quoted.js';

	let loading = $state(true);
	let errorMsg = $state<string | null>(null);
	let portal = $state<PortalMetadataResponse | null>(null);
	let passphrase = $state('');
	let decrypting = $state(false);

	// Decrypted conversation
	interface DecryptedMessage {
		id: number;
		direction: 'outbound' | 'inbound';
		subject: string;
		text: string;
		html?: string;
		messageId: string;
		inReplyTo: string;
		threadId: string;
		createdAt: string;
	}
	let messages = $state<DecryptedMessage[]>([]);
	let keySalt = $state('');
	// The key a reply is encrypted to. It comes out of a message the passphrase opened; the key
	// the server names is never used (portal-envelope.ts).
	let replyKey = $state<string | null>(null);
	let unlocked = $state(false);

	// Threading: group messages by server-assigned threadId (same as Faral inbox groups by JMAP threadId)
	interface Thread {
		threadId: string;
		subject: string;
		messages: DecryptedMessage[];
		latest: string;
		messageCount: number;
	}

	function normalizeSubject(s: string): string {
		return (
			s.replace(/^(?:Re|Fwd|Fw)\s*:\s*/gi, '').trim() ||
			$i18nText('web.routes.portal.token.page.svelte.ef473cb1ee')
		);
	}

	let threads = $derived.by(() => {
		if (messages.length === 0) return [];
		const threadMap = new Map<string, DecryptedMessage[]>();
		for (const m of messages) {
			const tid = m.threadId || `orphan-${m.id}`;
			if (!threadMap.has(tid)) threadMap.set(tid, []);
			threadMap.get(tid)!.push(m);
		}
		const result: Thread[] = [];
		for (const [tid, msgs] of threadMap) {
			msgs.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
			result.push({
				threadId: tid,
				subject: normalizeSubject(msgs[0].subject),
				messages: msgs,
				latest: msgs[msgs.length - 1].createdAt,
				messageCount: msgs.length
			});
		}
		result.sort((a, b) => new Date(b.latest).getTime() - new Date(a.latest).getTime());
		return result;
	});

	let selectedThreadId = $state<string | null>(null);
	let activeThread = $derived(
		selectedThreadId
			? (threads.find((t) => t.threadId === selectedThreadId) ?? threads[0])
			: threads[0]
	);

	// Reply state
	let showReply = $state(false);
	let replyText = $state('');
	let replySending = $state(false);
	let replySent = $state(false);

	// Quoted text collapse/expand per message
	let expandedQuoted = $state(new Set<number>());
	function toggleQuoted(id: number) {
		const next = new Set(expandedQuoted);
		if (next.has(id)) next.delete(id);
		else next.add(id);
		expandedQuoted = next;
	}

	const portalToken = page.params.token as string;
	// The passphrase lives in this page's memory only. Earlier versions kept it in session storage,
	// where any script on this origin, and anyone with the browser profile until the tab closed,
	// could read it as text; a reload now asks for it again. The entry such a version left is removed.
	const legacySessionKey = `faral:portal:${portalToken}`;

	// Auto-scroll to bottom when thread changes or messages load
	$effect(() => {
		if (activeThread) {
			// Touch messages length to track changes
			void activeThread.messages.length;
			scrollToBottom();
		}
	});

	onMount(async () => {
		try {
			try {
				sessionStorage.removeItem(legacySessionKey);
			} catch {
				// storage blocked: nothing was kept there either
			}
			portal = await getPortalMetadata(portalToken);
		} catch (err) {
			errorMsg =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.portal.token.page.svelte.42d09d65ef');
		} finally {
			loading = false;
		}
	});

	async function handleDecrypt() {
		if (!portal || !passphrase || decrypting) return;
		decrypting = true;
		errorMsg = null;
		try {
			const data = await getPortalMessages(portalToken);
			keySalt = data.keySalt;
			const decrypted: DecryptedMessage[] = [];
			const carried: { replyKey?: string }[] = [];
			for (const m of data.messages) {
				const opened = openPortalBody(
					await decryptFromPortal(m.encryptedBlob, passphrase, data.keySalt, m.keyIV)
				);
				carried.push(opened);
				const plaintext = opened.body;
				let text = plaintext;
				let html: string | undefined;
				const t = plaintext.trim();
				if (
					t.startsWith('<') &&
					(t.startsWith('<!') ||
						t.startsWith('<html') ||
						t.startsWith('<p') ||
						t.startsWith('<div'))
				) {
					// Rendered into this page, not a frame of its own: a style block would restyle the page.
					// No outside image either: it would tell the sender when and from where this was opened.
					html = sanitizeHTML(t, { styles: 'none', remoteImages: false });
					text = t.replace(/<[^>]+>/g, '');
				} else {
					// Legacy JSON envelope
					try {
						const parsed = JSON.parse(plaintext);
						if (parsed && typeof parsed.text === 'string') {
							text = parsed.text;
							html = parsed.html
								? sanitizeHTML(parsed.html, { styles: 'none', remoteImages: false })
								: undefined;
						}
					} catch {
						// plain text
					}
				}
				decrypted.push({
					id: m.id,
					direction: m.direction,
					subject: m.subject,
					text,
					html,
					messageId: m.messageId,
					inReplyTo: m.inReplyTo ?? '',
					threadId: m.threadId,
					createdAt: m.createdAt
				});
			}
			messages = decrypted;
			replyKey = replyKeyOf(carried);
			unlocked = true;
		} catch {
			errorMsg = $i18nText('web.routes.portal.token.page.svelte.69bb821b53');
		} finally {
			decrypting = false;
		}
	}

	async function handleReply() {
		if (!portal || !replyText.trim() || replySending || !activeThread) return;
		replySending = true;
		errorMsg = null;
		try {
			const { readPublicKey } = await import('$lib/vault/openpgp.js');
			if (!replyKey) throw new Error(NO_REPLY_KEY);
			const senderKey = await readPublicKey(replyKey);
			const { createMessage, encrypt } = await import('openpgp');

			const threadMsgs = activeThread.messages;
			const lastMsg = threadMsgs[threadMsgs.length - 1];
			const replyToMsgId = lastMsg?.messageId ?? '';
			const replySubject = 'Re: ' + activeThread.subject;

			const fullReply = replyText + buildQuotedReply(lastMsg);

			const message = await createMessage({ text: fullReply });
			const pgpEncrypted = (await encrypt({
				message,
				encryptionKeys: senderKey,
				format: 'armored'
			})) as string;

			let portalBlob: string | undefined;
			let portalIV: string | undefined;
			if (keySalt && passphrase) {
				const aesResult = await encryptForPortal(
					JSON.stringify({ text: fullReply }),
					passphrase,
					keySalt
				);
				portalBlob = aesResult.ciphertext;
				portalIV = aesResult.iv;
			}

			const result = await sendPortalReply(portalToken, {
				encryptedReply: pgpEncrypted,
				encryptedBlob: portalBlob,
				keyIV: portalIV,
				replyToMessageId: replyToMsgId,
				subject: replySubject
			});

			messages = [
				...messages,
				{
					id: Date.now(),
					direction: 'inbound',
					subject: replySubject,
					text: fullReply,
					messageId: result.messageId,
					inReplyTo: replyToMsgId,
					threadId: activeThread.threadId,
					createdAt: new Date().toISOString()
				}
			];

			scrollToBottom();

			replyText = '';
			replySent = true;
			showReply = false;
			setTimeout(() => {
				replySent = false;
			}, 3000);
		} catch (err) {
			errorMsg =
				err instanceof Error
					? err.message
					: $i18nText('web.routes.portal.token.page.svelte.813b8bea94');
		} finally {
			replySending = false;
		}
	}

	function formatDate(iso: string): string {
		const d = new Date(iso);
		const now = new Date();
		const isToday = d.toDateString() === now.toDateString();
		if (isToday) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
		return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
	}

	function formatRelativeDate(iso: string): string {
		const d = new Date(iso);
		const now = new Date();
		const diffMs = now.getTime() - d.getTime();
		const diffMins = Math.floor(diffMs / 60000);
		if (diffMins < 1) return $i18nText('web.routes.portal.token.page.svelte.c0a52c3cb6');
		if (diffMins < 60) return $i18nText('dynamic.378baaa8f0599ef9', { p0: String(diffMins) });
		const diffHours = Math.floor(diffMins / 60);
		if (diffHours < 24) return $i18nText('dynamic.d58f7239733f8997', { p0: String(diffHours) });
		return d.toLocaleDateString([], {
			month: 'short',
			day: 'numeric',
			year: d.getFullYear() !== now.getFullYear() ? 'numeric' : undefined
		});
	}

	function formatFullDate(iso: string): string {
		return new Date(iso).toLocaleString([], {
			weekday: 'short',
			month: 'short',
			day: 'numeric',
			year: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		});
	}

	/** Build quoted reply block for the message being replied to (matches Faral inbox Outlook-style format). */
	function buildQuotedReply(msg: DecryptedMessage): string {
		const from =
			msg.direction === 'outbound'
				? portal!.senderEmail
				: $i18nText('web.routes.portal.token.page.svelte.328bcf7dcc');
		const to =
			msg.direction === 'outbound'
				? $i18nText('web.routes.portal.token.page.svelte.63a3e52584')
				: portal!.senderEmail;
		const date = new Date(msg.createdAt).toLocaleString($languageLocale);
		const originalText = msg.text.trim();
		return $i18nText('bound.688eba5957b255427a64.7', {
			p0: String(from),
			p1: String(date),
			p2: String(to),
			p3: String(msg.subject || $i18nText('web.routes.portal.token.page.svelte.ef473cb1ee')),
			p4: String(originalText)
		});
	}

	let messagePane: HTMLDivElement | undefined = $state();

	function scrollToBottom() {
		if (messagePane) {
			requestAnimationFrame(() => {
				// The pane can be gone by the next frame (the page was left).
				if (messagePane) messagePane.scrollTop = messagePane.scrollHeight;
			});
		}
	}

	function senderInitial(email: string): string {
		return email[0]?.toUpperCase() ?? '?';
	}
</script>

<svelte:head>
	<title>{$i18nText('web.routes.portal.token.page.svelte.bb4c71ef17')}</title>
</svelte:head>

<div
	class="flex h-screen"
	style="background-color: var(--color-bg-primary, #fff); color: var(--color-text-primary, #1a1a1a);"
>
	{#if loading}
		<div class="flex flex-1 items-center justify-center">
			<span
				class="h-8 w-8 animate-spin rounded-full border-2 border-indigo-600 border-t-transparent"
			></span>
		</div>
	{:else if errorMsg && !portal}
		<div class="flex flex-1 items-center justify-center p-4">
			<div class="w-full max-w-md rounded-xl bg-white p-8 shadow-lg">
				<div class="rounded-lg bg-red-50 p-4 text-center">
					<p class="text-sm font-medium text-red-800">{errorMsg}</p>
				</div>
			</div>
		</div>
	{:else if unlocked && portal}
		<!-- Thread sidebar -->
		<div
			class="flex w-72 shrink-0 flex-col border-r"
			style="border-color: var(--color-border-primary, #e5e7eb); background-color: var(--color-bg-primary, #fff);"
		>
			<div class="border-b px-4 py-3" style="border-color: var(--color-border-primary, #e5e7eb);">
				<div class="flex items-center gap-2">
					<svg
						class="h-4 w-4 shrink-0 text-indigo-600"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<rect x="3" y="11" width="18" height="11" rx="2" ry="2" /><path
							d="M7 11V7a5 5 0 0 1 10 0v4"
						/>
					</svg>
					<span class="text-sm font-semibold" style="color: var(--color-text-primary, #1a1a1a);"
						>{$i18nText('web.routes.portal.token.page.svelte.1104dc614f')}</span
					>
				</div>
				<p class="mt-0.5 text-xs" style="color: var(--color-text-tertiary, #9ca3af);">
					{portal.senderEmail}
				</p>
			</div>
			<div class="flex-1 overflow-y-auto">
				{#each threads as thread (thread.threadId)}
					{@const isActive = activeThread?.threadId === thread.threadId}
					{@const lastMsg = thread.messages[thread.messages.length - 1]}
					<button
						onclick={() => {
							selectedThreadId = thread.threadId;
							showReply = false;
						}}
						class="w-full border-b px-4 py-3 text-left transition"
						style="border-color: var(--color-border-secondary, #f3f4f6); {isActive
							? 'background-color: var(--color-bg-tertiary, #f0f4ff);'
							: ''}"
					>
						<div class="flex items-start justify-between gap-2">
							<span
								class="truncate text-sm font-medium"
								style="color: var(--color-text-primary, #1a1a1a);">{thread.subject}</span
							>
							<span class="shrink-0 text-[11px]" style="color: var(--color-text-tertiary, #9ca3af);"
								>{formatDate(thread.latest)}</span
							>
						</div>
						<div class="mt-1 flex items-center gap-2">
							<p
								class="flex-1 truncate text-xs"
								style="color: var(--color-text-secondary, #6b7280);"
							>
								{lastMsg.direction === 'outbound'
									? portal.senderEmail.split('@')[0]
									: $i18nText('web.routes.portal.token.page.svelte.dcf415d2c2')}:
								{lastMsg.text.slice(0, 80)}
							</p>
							{#if thread.messages.length > 1}
								<span
									class="shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
									style="background-color: var(--color-accent-subtle, #eff6ff); color: var(--color-accent, #2563eb);"
								>
									{thread.messages.length}
								</span>
							{/if}
						</div>
					</button>
				{/each}
			</div>
			<div class="border-t px-4 py-2" style="border-color: var(--color-border-primary, #e5e7eb);">
				<p class="text-center text-[10px]" style="color: var(--color-text-tertiary, #9ca3af);">
					{$i18nText('dynamic.3169815e861f1b3a', {
						p0: String(new Date(portal.expiresAt).toLocaleDateString($languageLocale))
					})}
				</p>
			</div>
		</div>

		<!-- Message pane -->
		<div class="flex flex-1 flex-col overflow-hidden">
			{#if activeThread}
				<!-- Thread subject header -->
				<div
					class="flex items-center gap-3 border-b px-6 py-3"
					style="border-color: var(--color-border-primary, #e5e7eb);"
				>
					<div class="min-w-0 flex-1">
						<h1
							class="truncate text-sm font-semibold"
							style="color: var(--color-text-primary, #1a1a1a);"
						>
							{activeThread.subject}
						</h1>
						<p class="text-xs" style="color: var(--color-text-tertiary, #9ca3af);">
							{$i18nText('count.threadMessages', { count: activeThread.messages.length })}
						</p>
					</div>
				</div>

				<!-- Stacked messages — EmailViewer style, newest at bottom -->
				<div class="flex-1 overflow-y-auto" bind:this={messagePane}>
					{#each activeThread.messages as msg (msg.id)}
						{@const isOutbound = msg.direction === 'outbound'}
						{@const senderName = isOutbound
							? portal.senderEmail
							: $i18nText('context.8b89e697e4dff97c')}
						{@const senderEmail = isOutbound ? portal.senderEmail : ''}
						{@const recipientName = isOutbound
							? $i18nText('context.8b89e697e4dff97c')
							: portal.senderEmail}
						{@const { main: bodyMain, quoted: bodyQuoted } = splitQuoted(
							msg.html || msg.text,
							!!msg.html
						)}
						{@const isQuotedExpanded = expandedQuoted.has(msg.id)}

						<div class="border-b" style="border-color: var(--color-border-secondary, #f3f4f6);">
							<!-- Sender header -->
							<div class="px-6 pt-4 pb-3">
								<div class="flex items-start gap-3">
									<div
										class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-xs font-semibold text-white"
										class:bg-indigo-500={isOutbound}
										class:bg-emerald-500={!isOutbound}
									>
										{isOutbound ? senderInitial(portal.senderEmail) : 'Y'}
									</div>
									<div class="min-w-0 flex-1">
										<div class="flex items-baseline gap-2">
											<span
												class="text-sm font-semibold"
												style="color: var(--color-text-primary, #1a1a1a);"
											>
												{senderName}
											</span>
											{#if senderEmail}
												<span class="text-xs" style="color: var(--color-text-tertiary, #9ca3af);">
													&lt;{senderEmail}&gt;
												</span>
											{/if}
											<span
												class="shrink-0 text-xs"
												style="color: var(--color-text-tertiary, #9ca3af);"
												title={formatFullDate(msg.createdAt)}
											>
												{formatRelativeDate(msg.createdAt)}
											</span>
											<span
												class="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-medium"
												style="background-color: var(--color-accent-subtle, #eff6ff); color: var(--color-accent, #2563eb);"
											>
												<svg
													class="h-3 w-3"
													viewBox="0 0 24 24"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													><rect x="3" y="11" width="18" height="11" rx="2" ry="2" /><path
														d="M7 11V7a5 5 0 0 1 10 0v4"
													/></svg
												>
												{$i18nText('web.routes.portal.token.page.svelte.ce47615ff4')}
											</span>
										</div>
										<div
											class="mt-0.5 text-xs"
											style="color: var(--color-text-secondary, #6b7280);"
										>
											{$i18nText('dynamic.89bab66da3dfa6d8', { p0: String(recipientName) })}
										</div>
									</div>
								</div>
							</div>

							<!-- Body -->
							<div class="px-6 pb-5">
								<div
									style="
										color: var(--color-text-primary, #1a1a1a);
										font-family: var(--font-sans, system-ui, -apple-system, sans-serif);
										font-size: 14px;
										line-height: 1.65;
										word-wrap: break-word;
										overflow-wrap: break-word;
									"
								>
									{#if msg.html}
										<!-- eslint-disable-next-line svelte/no-at-html-tags -- msg.html was sanitized with styles: 'none' when it was decrypted -->
										{@html bodyMain}
									{:else}
										<pre
											class="whitespace-pre-wrap font-[inherit] text-[inherit] leading-[inherit]">{bodyMain}</pre>
									{/if}

									{#if bodyQuoted}
										{#if !isQuotedExpanded}
											<button
												class="mt-3 flex h-6 w-10 cursor-pointer items-center justify-center rounded-md border"
												style="border-color: var(--color-border-primary, #e5e7eb); background-color: var(--color-bg-secondary, #f3f4f6); color: var(--color-text-tertiary, #9ca3af);"
												onclick={() => toggleQuoted(msg.id)}
												title={$i18nText('web.routes.portal.token.page.svelte.42ed0be0ef')}
											>
												<svg class="h-3.5 w-3.5" viewBox="0 0 16 4" fill="currentColor">
													<circle cx="2" cy="2" r="1.5" />
													<circle cx="8" cy="2" r="1.5" />
													<circle cx="14" cy="2" r="1.5" />
												</svg>
											</button>
										{:else}
											<button
												class="mt-3 flex h-6 w-10 cursor-pointer items-center justify-center rounded-md border"
												style="border-color: var(--color-accent, #2563eb); background-color: var(--color-accent-subtle, #eff6ff); color: var(--color-accent, #2563eb);"
												onclick={() => toggleQuoted(msg.id)}
												title={$i18nText('web.routes.portal.token.page.svelte.f5cad0a90a')}
											>
												<svg class="h-3.5 w-3.5" viewBox="0 0 16 4" fill="currentColor">
													<circle cx="2" cy="2" r="1.5" />
													<circle cx="8" cy="2" r="1.5" />
													<circle cx="14" cy="2" r="1.5" />
												</svg>
											</button>
											<div
												class="mt-2 rounded-md border-l-2 pl-4"
												style="border-color: var(--color-border-secondary, #e5e7eb); color: var(--color-text-secondary, #6b7280); font-size: 13px; line-height: 1.55;"
											>
												{#if msg.html}
													<!-- eslint-disable-next-line svelte/no-at-html-tags -- msg.html was sanitized with styles: 'none' when it was decrypted -->
													{@html bodyQuoted}
												{:else}
													<pre
														class="whitespace-pre-wrap font-[inherit] text-[inherit] leading-[inherit]">{bodyQuoted}</pre>
												{/if}
											</div>
										{/if}
									{/if}
								</div>
							</div>
						</div>
					{/each}

					{#if replySent}
						<div
							class="border-b px-6 py-3"
							style="border-color: var(--color-border-secondary, #f3f4f6); background-color: var(--color-success-subtle, #f0fdf4);"
						>
							<p class="text-sm font-medium" style="color: var(--color-success, #16a34a);">
								{$i18nText('web.routes.portal.token.page.svelte.0cce06410b')}
							</p>
						</div>
					{/if}
				</div>

				<!-- Reply bar -->
				{#if replyKey}
					<div
						class="border-t px-6 py-3"
						style="border-color: var(--color-border-primary, #e5e7eb);"
					>
						{#if showReply}
							<div class="space-y-2">
								<div
									class="flex items-center gap-2 text-xs"
									style="color: var(--color-text-secondary, #6b7280);"
								>
									<svg
										class="h-3.5 w-3.5"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										stroke-linecap="round"
										stroke-linejoin="round"
									>
										<polyline points="9 17 4 12 9 7" /><path d="M20 18v-2a4 4 0 0 0-4-4H4" />
									</svg>
									{$i18nText('bound.b50940e8171e6222a237.1', { p0: String(portal.senderEmail) })}
								</div>
								<textarea
									bind:value={replyText}
									rows={4}
									placeholder={$i18nText('web.routes.portal.token.page.svelte.0217cb5d2c')}
									class="w-full rounded-lg border px-3 py-2 text-sm outline-none"
									style="border-color: var(--color-border-primary, #d1d5db); color: var(--color-text-primary, #1a1a1a); background-color: var(--color-bg-primary, #fff);"
									disabled={replySending}
								></textarea>
								{#if errorMsg}
									<p class="text-sm text-red-600">{errorMsg}</p>
								{/if}
								<div class="flex items-center justify-between">
									<button
										onclick={() => {
											showReply = false;
											errorMsg = null;
										}}
										class="text-sm"
										style="color: var(--color-text-tertiary, #9ca3af);"
									>
										{$i18nText('web.routes.portal.token.page.svelte.4506b46a4f')}
									</button>
									<button
										onclick={handleReply}
										disabled={!replyText.trim() || replySending}
										class="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
									>
										{replySending
											? $i18nText('context.d8802b5f51a68a12')
											: $i18nText('context.f3f52d6899310526')}
									</button>
								</div>
							</div>
						{:else}
							<button
								onclick={() => {
									showReply = true;
								}}
								class="flex items-center gap-2 rounded-lg border px-4 py-2 text-sm"
								style="border-color: var(--color-border-primary, #d1d5db); color: var(--color-text-secondary, #6b7280);"
							>
								<svg
									class="h-4 w-4"
									viewBox="0 0 24 24"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									stroke-linecap="round"
									stroke-linejoin="round"
								>
									<polyline points="9 17 4 12 9 7" /><path d="M20 18v-2a4 4 0 0 0-4-4H4" />
								</svg>
								{$i18nText('web.routes.portal.token.page.svelte.5113d12e63')}
							</button>
						{/if}
					</div>
				{:else}
					<p
						class="border-t px-6 py-3 text-sm"
						style="border-color: var(--color-border-primary, #e5e7eb); color: var(--color-text-secondary, #6b7280);"
					>
						{NO_REPLY_KEY}
					</p>
				{/if}
			{:else}
				<div
					class="flex flex-1 items-center justify-center text-sm"
					style="color: var(--color-text-tertiary, #9ca3af);"
				>
					{$i18nText('web.routes.portal.token.page.svelte.822901f6b7')}
				</div>
			{/if}
		</div>
	{:else if portal}
		<!-- Passphrase prompt -->
		<div
			class="flex flex-1 items-center justify-center p-4"
			style="background-color: var(--color-bg-secondary, #f9fafb);"
		>
			<div
				class="w-full max-w-md rounded-xl p-8 shadow-lg"
				style="background-color: var(--color-bg-primary, #fff);"
			>
				<div class="mb-6 text-center">
					<svg
						class="mx-auto mb-3 h-10 w-10 text-indigo-600"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="1.5"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<rect x="3" y="11" width="18" height="11" rx="2" ry="2" /><path
							d="M7 11V7a5 5 0 0 1 10 0v4"
						/>
					</svg>
					<h1 class="text-xl font-semibold" style="color: var(--color-text-primary, #1a1a1a);">
						{$i18nText('web.routes.portal.token.page.svelte.eb8d7b6d89')}
					</h1>
					<p class="mt-1 text-sm" style="color: var(--color-text-secondary, #6b7280);">
						{$i18nText('web.routes.portal.token.page.svelte.7e6477ff55')}
					</p>
				</div>

				<div class="space-y-4">
					<div class="text-sm" style="color: var(--color-text-secondary, #6b7280);">
						<p>{$i18nText('bound.b50940e8171e6222a237.9', { p0: String(portal.senderEmail) })}</p>
						<p class="mt-1">{$i18nText('count.messages', { count: portal.messageCount })}</p>
						<p class="mt-1">
							{$i18nText('dynamic.1d88742b92d7874f', {
								p0: String(new Date(portal.createdAt).toLocaleDateString($languageLocale))
							})}
						</p>
					</div>

					<div>
						<label
							for="passphrase"
							class="block text-sm font-medium"
							style="color: var(--color-text-primary, #1a1a1a);"
							>{$i18nText('web.routes.portal.token.page.svelte.6a1e0a6765')}</label
						>
						{#if portal.passwordHint}
							<p class="mt-0.5 text-xs" style="color: var(--color-text-secondary, #6b7280);">
								{$i18nText('dynamic.52cf7e951475d00f', { p0: String(portal.passwordHint) })}
							</p>
						{:else}
							<p class="mt-0.5 text-xs" style="color: var(--color-text-secondary, #6b7280);">
								{$i18nText('web.routes.portal.token.page.svelte.8142ad7b07')}
							</p>
						{/if}
						<input
							id="passphrase"
							type="password"
							bind:value={passphrase}
							onkeydown={(e) => {
								if (e.key === 'Enter') handleDecrypt();
							}}
							placeholder={$i18nText('web.routes.portal.token.page.svelte.df12813ec4')}
							class="mt-2 w-full rounded-lg border px-3 py-2 text-sm outline-none"
							style="border-color: var(--color-border-primary, #d1d5db); color: var(--color-text-primary, #1a1a1a); background-color: var(--color-bg-primary, #fff);"
							disabled={decrypting}
						/>
					</div>

					{#if errorMsg}
						<p class="text-sm text-red-600">{errorMsg}</p>
					{/if}

					<button
						onclick={handleDecrypt}
						disabled={!passphrase || decrypting}
						class="w-full rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:cursor-not-allowed disabled:opacity-50"
					>
						{decrypting
							? $i18nText('context.7a5b297c96861d4a')
							: $i18nText('context.8931b576990f0682')}
					</button>

					<p class="text-center text-xs" style="color: var(--color-text-tertiary, #9ca3af);">
						{$i18nText('dynamic.31ba9b98b4f85236', {
							p0: String(new Date(portal.expiresAt).toLocaleDateString($languageLocale))
						})}
					</p>
				</div>
			</div>
		</div>
	{/if}
</div>

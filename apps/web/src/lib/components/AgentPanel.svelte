<script lang="ts">
	import { locale as languageLocale } from '@faral/i18n';

	import { t as i18nText } from '@faral/i18n';

	import ConfirmDialog from '@faral/ui/ConfirmDialog.svelte';
	import { onMount } from 'svelte';
	import { agentStore, type ProposedDraft } from '$lib/stores/agent.svelte.js';
	import { markdownToHTML } from '$lib/agent/markdown.js';
	import { vault } from '$lib/vault/vault.svelte.js';
	import { compose } from '$lib/stores/compose.svelte.js';
	import type { ChatMessage } from '$lib/agent/types.js';

	const COMPOSER_MIN_HEIGHT = 64; // ~2 lines including padding
	const COMPOSER_MAX_HEIGHT = 160; // ~6 lines

	let inputEl: HTMLTextAreaElement | null = $state(null);
	let messagesEl: HTMLDivElement | null = $state(null);
	let inputText = $state('');
	let renamingId = $state<string | null>(null);
	let renameDraft = $state('');

	// Hydrate when the vault unlocks. Lock cleanly drops in-memory
	// state but leaves the encrypted blobs intact on disk.
	$effect(() => {
		const unlocked = !!vault.contentPrivateKey;
		if (unlocked && !agentStore.hydrated) {
			void agentStore.hydrate();
		} else if (!unlocked && agentStore.hydrated) {
			agentStore.lock();
		}
	});

	// Watch compose.draftId — when Stalwart's autosave assigns one shortly
	// after the user opened an Amal draft, stamp it onto the proposal so
	// reopen_draft can find it later. Reads via store method so the
	// dependency tracking on compose.draftId / compose.mode is explicit.
	$effect(() => {
		agentStore.onComposeDraftIdChange(compose.draftId, compose.mode);
	});

	// Best-effort flush on tab close. agentStore.flushPending awaits all
	// in-flight pushes; pagehide can't reliably keep them alive but this
	// at least starts the request. Some mobile browsers skip pagehide and
	// only report the page going hidden, so flush then too.
	onMount(() => {
		const handler = () => void agentStore.flushPending();
		const onVisibility = () => {
			if (document.visibilityState === 'hidden') handler();
		};
		window.addEventListener('pagehide', handler);
		document.addEventListener('visibilitychange', onVisibility);
		return () => {
			window.removeEventListener('pagehide', handler);
			document.removeEventListener('visibilitychange', onVisibility);
		};
	});

	function relativeTime(iso: string): string {
		const t = new Date(iso).getTime();
		const diff = Date.now() - t;
		const m = Math.floor(diff / 60_000);
		if (m < 1) return $i18nText('web.lib.components.AgentPanel.svelte.ddc91a12a2');
		if (m < 60) return $i18nText('dynamic.47775a89dbc686ea', { p0: String(m) });
		const h = Math.floor(m / 60);
		if (h < 24) return $i18nText('dynamic.7375fa398f2fc209', { p0: String(h) });
		const d = Math.floor(h / 24);
		if (d < 7) return $i18nText('dynamic.63035e94e3eeb137', { p0: String(d) });
		return new Date(iso).toLocaleDateString($languageLocale);
	}

	function startRename(id: string, current: string) {
		renamingId = id;
		renameDraft = current;
	}

	async function commitRename() {
		if (!renamingId) return;
		const id = renamingId;
		const title = renameDraft;
		renamingId = null;
		renameDraft = '';
		await agentStore.renameConversation(id, title);
	}

	// The conversation waiting for the reader to confirm its deletion.
	let pendingDeleteId = $state<string | null>(null);

	function confirmDelete(id: string) {
		pendingDeleteId = id;
	}

	async function deleteConfirmed() {
		const id = pendingDeleteId;
		pendingDeleteId = null;
		if (id) await agentStore.deleteConversation(id);
	}

	// Drag-to-resize from the panel's left edge. Width is captured at
	// pointerdown so the math is delta-based — works regardless of where
	// inside the handle the user grabbed.
	let resizing = $state(false);

	function startResize(e: PointerEvent) {
		e.preventDefault();
		resizing = true;
		const startX = e.clientX;
		const startWidth = agentStore.panelWidth;
		const target = e.currentTarget as HTMLElement;
		target.setPointerCapture(e.pointerId);

		const move = (ev: PointerEvent) => {
			// Panel is right-anchored, so leftward drag (smaller clientX) = wider.
			agentStore.setPanelWidth(startWidth + (startX - ev.clientX));
		};
		const up = () => {
			resizing = false;
			target.removeEventListener('pointermove', move);
			target.removeEventListener('pointerup', up);
			target.removeEventListener('pointercancel', up);
		};
		target.addEventListener('pointermove', move);
		target.addEventListener('pointerup', up);
		target.addEventListener('pointercancel', up);
	}

	// Auto-scroll the message list to the bottom whenever new content
	// arrives. Watching three reactive sources covers every case: a new
	// message lands (length grows), the streaming bubble grows token by
	// token, and a draft-card gets attached to the latest assistant turn.
	$effect(() => {
		void agentStore.messages.length;
		void agentStore.streamingContent;
		void agentStore.drafts.length;
		const el = messagesEl;
		if (!el) return;
		// Run after layout so scrollHeight reflects the new content.
		requestAnimationFrame(() => {
			el.scrollTop = el.scrollHeight;
		});
	});

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault();
			submit();
		}
	}

	// Auto-grow: grow with content up to COMPOSER_MAX_HEIGHT, then scroll
	// internally. Resets to min when the textarea empties.
	function autoGrow(node: HTMLTextAreaElement) {
		node.style.height = `${COMPOSER_MIN_HEIGHT}px`;
		const next = Math.min(node.scrollHeight, COMPOSER_MAX_HEIGHT);
		node.style.height = `${Math.max(next, COMPOSER_MIN_HEIGHT)}px`;
	}

	$effect(() => {
		// Track inputText so the textarea resizes as the user types or after submit clears.
		void inputText;
		if (inputEl) autoGrow(inputEl);
	});

	async function submit() {
		const text = inputText.trim();
		if (!text || agentStore.isStreaming) return;
		inputText = '';
		await agentStore.send(text);
		inputEl?.focus();
	}

	// Pair each assistant message with a `create_draft` proposal card (if any).
	// Revise cards (kind: 'revise') get rendered separately in slice 4 and are
	// skipped here. Drafts carry turnIndex = messages.length AT THE TIME of
	// assistant_end, so the assistant message landed at index turnIndex - 1.
	function draftForMessage(idx: number): Extract<ProposedDraft, { kind: 'create' }> | undefined {
		return agentStore.drafts.find(
			(d): d is Extract<ProposedDraft, { kind: 'create' }> =>
				d.kind === 'create' && d.turnIndex - 1 === idx && !d.discarded
		);
	}

	/** Same pairing but for revise-kind cards. If the model emits more
	 *  than one revision for a single assistant turn (rare), the most
	 *  recent one wins as the audit entry. */
	function revisionForMessage(idx: number): Extract<ProposedDraft, { kind: 'revise' }> | undefined {
		const matches = agentStore.drafts.filter(
			(d): d is Extract<ProposedDraft, { kind: 'revise' }> =>
				d.kind === 'revise' && d.turnIndex - 1 === idx && !d.discarded
		);
		return matches.at(-1);
	}

	/** All read-receipt audit cards attached to a given assistant turn.
	 *  Unlike draft/revise cards (one per turn), read_email may fire
	 *  multiple times in one turn (e.g. summarising several emails), so
	 *  we return the full list rather than picking the latest. */
	function readsForMessage(idx: number): Extract<ProposedDraft, { kind: 'read' }>[] {
		return agentStore.drafts.filter(
			(d): d is Extract<ProposedDraft, { kind: 'read' }> =>
				d.kind === 'read' && d.turnIndex - 1 === idx && !d.discarded
		);
	}

	/** Event proposal cards attached to an assistant turn. Picks the
	 *  latest non-discarded (or already-committed) of each kind, since
	 *  the model occasionally re-proposes mid-conversation. */
	function eventCreateForMessage(
		idx: number
	): Extract<ProposedDraft, { kind: 'event_create' }> | undefined {
		return agentStore.drafts
			.filter(
				(d): d is Extract<ProposedDraft, { kind: 'event_create' }> =>
					d.kind === 'event_create' && d.turnIndex - 1 === idx
			)
			.at(-1);
	}
	function eventUpdateForMessage(
		idx: number
	): Extract<ProposedDraft, { kind: 'event_update' }> | undefined {
		return agentStore.drafts
			.filter(
				(d): d is Extract<ProposedDraft, { kind: 'event_update' }> =>
					d.kind === 'event_update' && d.turnIndex - 1 === idx
			)
			.at(-1);
	}
	function eventCancelForMessage(
		idx: number
	): Extract<ProposedDraft, { kind: 'event_cancel' }> | undefined {
		return agentStore.drafts
			.filter(
				(d): d is Extract<ProposedDraft, { kind: 'event_cancel' }> =>
					d.kind === 'event_cancel' && d.turnIndex - 1 === idx
			)
			.at(-1);
	}

	/** Human-readable date/time for the chat cards. Uses Intl with the
	 *  browser's locale so it matches the rest of the calendar UI. */
	function formatWhen(iso: string): string {
		if (!iso) return '';
		const d = new Date(iso);
		if (Number.isNaN(d.getTime())) return iso;
		return d.toLocaleString($languageLocale, {
			weekday: 'short',
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit'
		});
	}

	function modLabel(mod?: 'replace' | 'append' | 'prepend'): string {
		switch (mod) {
			case 'append':
				return $i18nText('web.lib.components.AgentPanel.svelte.b8bf1a0216');
			case 'prepend':
				return $i18nText('web.lib.components.AgentPanel.svelte.ebdc777b6e');
			default:
				return $i18nText('web.lib.components.AgentPanel.svelte.e7a3997431');
		}
	}

	function visibleMessages(): { msg: ChatMessage; index: number }[] {
		return agentStore.messages
			.map((msg, index) => ({ msg, index }))
			.filter(({ msg }) => msg.role === 'user' || msg.role === 'assistant');
	}
</script>

{#if agentStore.panelOpen}
	<aside
		class="panel"
		class:panel--resizing={resizing}
		style="width: {agentStore.panelWidth}px;"
		aria-label={$i18nText('web.lib.components.AgentPanel.svelte.ff8b040189')}
	>
		<div
			class="resize-handle"
			class:resize-handle--active={resizing}
			role="separator"
			aria-orientation="vertical"
			aria-label={$i18nText('web.lib.components.AgentPanel.svelte.d4c1d2322b')}
			onpointerdown={startResize}
		></div>
		<header class="header">
			<div class="header-title">
				<svg
					width="18"
					height="18"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="2"
					stroke-linecap="round"
					stroke-linejoin="round"
				>
					<path d="M12 3l1.9 5.5L19 10l-5.1 1.5L12 17l-1.9-5.5L5 10l5.1-1.5z" />
					<path d="M19 4v3M21 5h-3M5 17v3M7 18H4" />
				</svg>
				<span
					>{agentStore.viewMode === 'history'
						? $i18nText('web.lib.components.AgentPanel.svelte.18a882f1ac')
						: $i18nText('web.lib.components.AgentPanel.svelte.0361417804')}</span
				>
			</div>
			<div class="header-actions">
				{#if vault.contentPrivateKey}
					<button
						type="button"
						class="icon-btn"
						onclick={() => agentStore.startNew()}
						title={$i18nText('web.lib.components.AgentPanel.svelte.2be097b0cc')}
						aria-label={$i18nText('web.lib.components.AgentPanel.svelte.2be097b0cc')}
					>
						<svg
							width="16"
							height="16"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<path d="M12 5v14M5 12h14" />
						</svg>
					</button>
					<button
						type="button"
						class="icon-btn"
						class:icon-btn-active={agentStore.viewMode === 'history'}
						onclick={() =>
							agentStore.setView(agentStore.viewMode === 'history' ? 'chat' : 'history')}
						title={agentStore.viewMode === 'history'
							? $i18nText('web.lib.components.AgentPanel.svelte.559bf67f11')
							: $i18nText('web.lib.components.AgentPanel.svelte.d0e0f4aa5d')}
						aria-label={$i18nText('web.lib.components.AgentPanel.svelte.1ed25e6eea')}
					>
						<svg
							width="16"
							height="16"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linecap="round"
							stroke-linejoin="round"
						>
							<line x1="3" y1="6" x2="21" y2="6" />
							<line x1="3" y1="12" x2="21" y2="12" />
							<line x1="3" y1="18" x2="21" y2="18" />
						</svg>
					</button>
				{/if}
				<button
					type="button"
					class="icon-btn"
					onclick={() => agentStore.closePanel()}
					title={$i18nText('web.lib.components.AgentPanel.svelte.7f5716dc06')}
					aria-label={$i18nText('web.lib.components.AgentPanel.svelte.7f5716dc06')}
				>
					<svg
						width="16"
						height="16"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						stroke-linecap="round"
						stroke-linejoin="round"
					>
						<polyline points="9 18 15 12 9 6" />
					</svg>
				</button>
			</div>
		</header>

		{#if !vault.contentPrivateKey}
			<div class="locked">
				<svg
					width="32"
					height="32"
					viewBox="0 0 24 24"
					fill="none"
					stroke="currentColor"
					stroke-width="1.5"
				>
					<rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
					<path d="M7 11V7a5 5 0 0 1 10 0v4" />
				</svg>
				<p class="locked-title">{$i18nText('web.lib.components.AgentPanel.svelte.af509b7877')}</p>
				<p class="locked-hint">{$i18nText('web.lib.components.AgentPanel.svelte.4c3aca0baa')}</p>
			</div>
		{:else if agentStore.viewMode === 'history'}
			<div class="history" role="list">
				{#if agentStore.summaries.length === 0}
					<div class="empty">
						<p class="empty-title">
							{$i18nText('web.lib.components.AgentPanel.svelte.aca71bcb0f')}
						</p>
						<p class="empty-hint">{$i18nText('web.lib.components.AgentPanel.svelte.8327c7f9bd')}</p>
					</div>
				{/if}
				{#each agentStore.summaries as s (s.id)}
					<div class="conv-row" role="listitem">
						{#if renamingId === s.id}
							<form
								class="conv-rename"
								onsubmit={(e) => {
									e.preventDefault();
									void commitRename();
								}}
							>
								<input
									type="text"
									bind:value={renameDraft}
									onblur={() => void commitRename()}
									onkeydown={(e) => {
										if (e.key === 'Escape') {
											renamingId = null;
											renameDraft = '';
										}
									}}
									{@attach (el) => el.focus()}
								/>
							</form>
						{:else}
							<button
								type="button"
								class="conv-row__main"
								onclick={() => void agentStore.switchTo(s.id)}
								title={$i18nText('web.lib.components.AgentPanel.svelte.dcc86bfc8a')}
							>
								<span class="conv-title"
									>{s.title || $i18nText('web.lib.components.AgentPanel.svelte.8b73df93a0')}</span
								>
								<span class="conv-meta">{relativeTime(s.updatedAt)}</span>
								{#if s.preview}
									<span class="conv-preview">{s.preview}</span>
								{/if}
							</button>
							<div class="conv-actions">
								<button
									type="button"
									class="icon-btn"
									title={$i18nText('web.lib.components.AgentPanel.svelte.8c13965824')}
									aria-label={$i18nText('web.lib.components.AgentPanel.svelte.8c13965824')}
									onclick={() => startRename(s.id, s.title)}
								>
									<svg
										width="14"
										height="14"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										><path d="M12 20h9" /><path
											d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"
										/></svg
									>
								</button>
								<button
									type="button"
									class="icon-btn"
									title={$i18nText('web.lib.components.AgentPanel.svelte.e47e02576e')}
									aria-label={$i18nText('web.lib.components.AgentPanel.svelte.e47e02576e')}
									onclick={() => void confirmDelete(s.id)}
								>
									<svg
										width="14"
										height="14"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										><polyline points="3 6 5 6 21 6" /><path
											d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"
										/><path d="M10 11v6M14 11v6" /></svg
									>
								</button>
							</div>
						{/if}
					</div>
				{/each}
			</div>
		{:else}
			<div class="messages" role="log" aria-live="polite" bind:this={messagesEl}>
				{#if visibleMessages().length === 0 && !agentStore.streamingContent}
					<div class="empty">
						<p class="empty-title">
							{$i18nText('web.lib.components.AgentPanel.svelte.4cb3318e80')}
						</p>
						<p class="empty-hint">
							<em>{$i18nText('assistant.example')}</em>
						</p>
					</div>
				{/if}

				{#each visibleMessages() as { msg, index } (index)}
					<div class="msg msg-{msg.role}">
						{#if msg.content}
							{#if msg.role === 'assistant'}
								<!-- Trusted: server-side proxy is the only writer of assistant content;
							     marked escapes raw HTML in input, so model-generated tags become text. -->
								<!-- eslint-disable-next-line svelte/no-at-html-tags -- markdownToHTML sanitizes its output (lib/agent/markdown.ts) -->
								<div class="bubble markdown">{@html markdownToHTML(msg.content)}</div>
							{:else}
								<div class="bubble">{msg.content}</div>
							{/if}
						{/if}
						{#if msg.role === 'assistant'}
							{@const draft = draftForMessage(index)}
							{#if draft}
								<div class="draft-card" class:draft-card--committed={draft.openedInCompose}>
									<div class="draft-card__head">
										<svg
											width="14"
											height="14"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											stroke-width="2"
											><path d="M4 4h16v16H4z" /><polyline points="22 6 12 13 2 6" /></svg
										>
										{$i18nText('web.lib.components.AgentPanel.svelte.370ea33d98')}
									</div>
									<div class="draft-card__body">
										<div class="draft-row">
											<span class="draft-label"
												>{$i18nText('web.lib.components.AgentPanel.svelte.2bf097d4f2')}</span
											><span
												>{draft.draft.to.join(', ') ||
													$i18nText('web.lib.components.AgentPanel.svelte.3c635f124f')}</span
											>
										</div>
										{#if draft.draft.cc?.length}
											<div class="draft-row">
												<span class="draft-label"
													>{$i18nText('web.lib.components.AgentPanel.svelte.c72ebad057')}</span
												><span>{draft.draft.cc.join(', ')}</span>
											</div>
										{/if}
										<div class="draft-row">
											<span class="draft-label"
												>{$i18nText('web.lib.components.AgentPanel.svelte.2caafd59f3')}</span
											><span>{draft.draft.subject}</span>
										</div>
										<!-- Render markdown to match what the compose surface will show
									     after Open in compose runs the body through markdownToHTML. -->
										<!-- eslint-disable-next-line svelte/no-at-html-tags -- markdownToHTML sanitizes its output (lib/agent/markdown.ts) -->
										<div class="draft-body markdown">{@html markdownToHTML(draft.draft.body)}</div>
									</div>
									<div class="draft-card__actions">
										{#if draft.openedInCompose}
											<span class="draft-status"
												>{$i18nText('web.lib.components.AgentPanel.svelte.bfedb02c3a')}</span
											>
										{:else if draft.keptCurrent}
											<span class="draft-status"
												>{$i18nText('web.lib.components.AgentPanel.svelte.6787dcc9bf')}</span
											>
										{:else if draft.requiresConfirm}
											<button
												type="button"
												class="btn-primary"
												onclick={() => agentStore.openDraftInCompose(draft.id)}
											>
												{$i18nText('web.lib.components.AgentPanel.svelte.231b83b317')}
											</button>
											<button
												type="button"
												class="btn-ghost"
												onclick={() => agentStore.keepCurrentDraft(draft.id)}
											>
												{$i18nText('web.lib.components.AgentPanel.svelte.aeb07610f5')}
											</button>
										{:else}
											<button
												type="button"
												class="btn-primary"
												onclick={() => agentStore.openDraftInCompose(draft.id)}
											>
												{$i18nText('web.lib.components.AgentPanel.svelte.79ce877a14')}
											</button>
											<button
												type="button"
												class="btn-ghost"
												onclick={() => agentStore.discardDraft(draft.id)}
											>
												{$i18nText('web.lib.components.AgentPanel.svelte.03857ad44e')}
											</button>
										{/if}
									</div>
								</div>
							{/if}
							{@const revision = revisionForMessage(index)}
							{#if revision}
								<!-- Revision card: light-weight audit trail of an in-place
							     change applied via revise_draft. No buttons — the user
							     reviews the actual change in the compose pane. -->
								<div class="revise-card">
									<div class="revise-card__head">
										<svg
											width="13"
											height="13"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											stroke-width="2"
											stroke-linecap="round"
											stroke-linejoin="round"
										>
											<path d="M12 20h9" /><path
												d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"
											/>
										</svg>
										{$i18nText('web.lib.components.AgentPanel.svelte.a56b7745b8')}
									</div>
									<div class="revise-card__body">
										{#if revision.revision.changedTo}
											<div class="revise-row">
												<span class="revise-label"
													>{$i18nText('web.lib.components.AgentPanel.svelte.7b46fa5e5d')}</span
												>
												<span
													>{revision.revision.changedTo.join(', ') ||
														$i18nText('web.lib.components.AgentPanel.svelte.2130cafb6e')}</span
												>
											</div>
										{/if}
										{#if revision.revision.changedCc}
											<div class="revise-row">
												<span class="revise-label"
													>{$i18nText('web.lib.components.AgentPanel.svelte.15667a8dec')}</span
												>
												<span
													>{revision.revision.changedCc.join(', ') ||
														$i18nText('web.lib.components.AgentPanel.svelte.e66905a268')}</span
												>
											</div>
										{/if}
										{#if revision.revision.changedBcc}
											<div class="revise-row">
												<span class="revise-label"
													>{$i18nText('web.lib.components.AgentPanel.svelte.b2ff1f2408')}</span
												>
												<span
													>{revision.revision.changedBcc.join(', ') ||
														$i18nText('web.lib.components.AgentPanel.svelte.27cb910d97')}</span
												>
											</div>
										{/if}
										{#if revision.revision.changedSubject !== undefined}
											<div class="revise-row">
												<span class="revise-label"
													>{$i18nText('web.lib.components.AgentPanel.svelte.3eeb33e9f9')}</span
												>
												<span
													>{revision.revision.changedSubject ||
														$i18nText('web.lib.components.AgentPanel.svelte.433baea4ff')}</span
												>
											</div>
										{/if}
										{#if revision.revision.changedBody !== undefined}
											<div class="revise-row revise-row--stack">
												<span class="revise-label"
													>{modLabel(revision.revision.bodyModification)}</span
												>
												<div class="revise-body markdown">
													<!-- eslint-disable-next-line svelte/no-at-html-tags -- markdownToHTML sanitizes its output (lib/agent/markdown.ts) -->
													{@html markdownToHTML(revision.revision.changedBody)}
												</div>
											</div>
										{/if}
									</div>
								</div>
							{/if}
							<!-- read_email audit cards: lightweight rows showing which
						     emails Amal pulled in. Multiple per turn possible. -->
							{#each readsForMessage(index) as read (read.id)}
								<div class="read-card">
									<svg
										width="13"
										height="13"
										viewBox="0 0 24 24"
										fill="none"
										stroke="currentColor"
										stroke-width="2"
										stroke-linecap="round"
										stroke-linejoin="round"
									>
										<path d="M4 4h16v16H4z" />
										<polyline points="22 6 12 13 2 6" />
									</svg>
									<span
										class="read-card__subject"
										title={read.emailRef.subject ||
											$i18nText('web.lib.components.AgentPanel.svelte.f13859d4e3')}
									>
										{read.emailRef.subject ||
											$i18nText('web.lib.components.AgentPanel.svelte.6c0e9b264e')}
									</span>
									<span class="read-card__from" title={read.emailRef.from}>
										{read.emailRef.from}
									</span>
								</div>
							{/each}
							<!-- propose_event card. Title + start–end + attendees + conflicts. -->
							{@const eventCreate = eventCreateForMessage(index)}
							{#if eventCreate}
								<div class="event-card" class:event-card--committed={eventCreate.committed}>
									<div class="event-card__head">
										<svg
											width="13"
											height="13"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											stroke-width="2"
											stroke-linecap="round"
											stroke-linejoin="round"
										>
											<rect x="3" y="4" width="18" height="18" rx="2" />
											<line x1="16" y1="2" x2="16" y2="6" />
											<line x1="8" y1="2" x2="8" y2="6" />
											<line x1="3" y1="10" x2="21" y2="10" />
										</svg>
										{$i18nText('web.lib.components.AgentPanel.svelte.1edb451ee3')}
									</div>
									<div class="event-card__body">
										<div class="event-row">
											<span class="event-label"
												>{$i18nText('web.lib.components.AgentPanel.svelte.8748e7c545')}</span
											><span>{eventCreate.proposal.title}</span>
										</div>
										<div class="event-row">
											<span class="event-label"
												>{$i18nText('web.lib.components.AgentPanel.svelte.cc989ff2dd')}</span
											><span
												>{formatWhen(eventCreate.proposal.start)} – {formatWhen(
													eventCreate.proposal.end
												)}</span
											>
										</div>
										{#if eventCreate.proposal.location}
											<div class="event-row">
												<span class="event-label"
													>{$i18nText('web.lib.components.AgentPanel.svelte.a85fa37da6')}</span
												><span>{eventCreate.proposal.location}</span>
											</div>
										{/if}
										{#if eventCreate.proposal.attendees && eventCreate.proposal.attendees.length}
											<div class="event-row">
												<span class="event-label"
													>{$i18nText('web.lib.components.AgentPanel.svelte.5e64d3b298')}</span
												><span>{eventCreate.proposal.attendees.join(', ')}</span>
											</div>
										{/if}
										{#if eventCreate.proposal.description}
											<div class="event-row event-row--stack">
												<span class="event-label"
													>{$i18nText('web.lib.components.AgentPanel.svelte.e3448f76b5')}</span
												><span class="event-notes">{eventCreate.proposal.description}</span>
											</div>
										{/if}
										{#if eventCreate.conflicts.length > 0}
											<div class="event-conflicts">
												<svg
													width="12"
													height="12"
													viewBox="0 0 24 24"
													fill="none"
													stroke="currentColor"
													stroke-width="2"
													stroke-linecap="round"
													stroke-linejoin="round"
												>
													<path
														d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"
													/>
													<line x1="12" y1="9" x2="12" y2="13" />
													<line x1="12" y1="17" x2="12.01" y2="17" />
												</svg>
												<span>
													{$i18nText('calendar.conflicts', { count: eventCreate.conflicts.length })}
													{eventCreate.conflicts
														.map(
															(c) =>
																c.title ||
																$i18nText('web.lib.components.AgentPanel.svelte.f56899434d')
														)
														.join(', ')}
												</span>
											</div>
										{/if}
									</div>
									<div class="event-card__actions">
										{#if eventCreate.committed}
											<span class="event-status"
												>{$i18nText('web.lib.components.AgentPanel.svelte.17e1c02f7a')}</span
											>
										{:else if eventCreate.discarded}
											<span class="event-status"
												>{$i18nText('web.lib.components.AgentPanel.svelte.33b46f6b6f')}</span
											>
										{:else}
											<button
												type="button"
												class="btn-primary"
												onclick={() => agentStore.commitEventCreate(eventCreate.id)}
											>
												{$i18nText('web.lib.components.AgentPanel.svelte.4f20d1161f')}
											</button>
											<button
												type="button"
												class="btn-ghost"
												onclick={() => agentStore.discardEventProposal(eventCreate.id)}
											>
												{$i18nText('web.lib.components.AgentPanel.svelte.c161bac9f4')}
											</button>
										{/if}
									</div>
								</div>
							{/if}
							<!-- propose_event_update card. Shows current title + start, then patch fields. -->
							{@const eventUpdate = eventUpdateForMessage(index)}
							{#if eventUpdate}
								<div class="event-card" class:event-card--committed={eventUpdate.committed}>
									<div class="event-card__head">
										<svg
											width="13"
											height="13"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											stroke-width="2"
											stroke-linecap="round"
											stroke-linejoin="round"
										>
											<path d="M12 20h9" /><path
												d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"
											/>
										</svg>
										{$i18nText('web.lib.components.AgentPanel.svelte.5277a12bb4')}
										{eventUpdate.eventSummary.title ||
											$i18nText('web.lib.components.AgentPanel.svelte.e4dca8f8dd')}
									</div>
									<div class="event-card__body">
										<div class="event-row event-row--muted">
											<span class="event-label"
												>{$i18nText('web.lib.components.AgentPanel.svelte.50f2e04c05')}</span
											>
											<span>{formatWhen(eventUpdate.eventSummary.start)}</span>
										</div>
										{#if eventUpdate.patch.title !== undefined}
											<div class="event-row">
												<span class="event-label"
													>{$i18nText('web.lib.components.AgentPanel.svelte.791ebac358')}</span
												><span>{eventUpdate.patch.title}</span>
											</div>
										{/if}
										{#if eventUpdate.patch.start !== undefined || eventUpdate.patch.end !== undefined}
											<div class="event-row">
												<span class="event-label"
													>{$i18nText('web.lib.components.AgentPanel.svelte.90d5bc2ff3')}</span
												><span>
													{eventUpdate.patch.start
														? formatWhen(eventUpdate.patch.start)
														: $i18nText('web.lib.components.AgentPanel.svelte.70d5f4b773')}
													{eventUpdate.patch.end ? ` – ${formatWhen(eventUpdate.patch.end)}` : ''}
												</span>
											</div>
										{/if}
										{#if eventUpdate.patch.location !== undefined}
											<div class="event-row">
												<span class="event-label"
													>{$i18nText('web.lib.components.AgentPanel.svelte.f352d928ec')}</span
												><span
													>{eventUpdate.patch.location ||
														$i18nText('web.lib.components.AgentPanel.svelte.e449f4f970')}</span
												>
											</div>
										{/if}
										{#if eventUpdate.patch.attendees !== undefined}
											<div class="event-row">
												<span class="event-label"
													>{$i18nText('web.lib.components.AgentPanel.svelte.0cb86f84a5')}</span
												><span
													>{eventUpdate.patch.attendees.join(', ') ||
														$i18nText('web.lib.components.AgentPanel.svelte.9efee950d8')}</span
												>
											</div>
										{/if}
										{#if eventUpdate.patch.description !== undefined}
											<div class="event-row event-row--stack">
												<span class="event-label"
													>{$i18nText('web.lib.components.AgentPanel.svelte.b784922c53')}</span
												><span class="event-notes"
													>{eventUpdate.patch.description ||
														$i18nText('web.lib.components.AgentPanel.svelte.3b57ca6473')}</span
												>
											</div>
										{/if}
									</div>
									<div class="event-card__actions">
										{#if eventUpdate.committed}
											<span class="event-status"
												>{$i18nText('web.lib.components.AgentPanel.svelte.4353c966cf')}</span
											>
										{:else if eventUpdate.discarded}
											<span class="event-status"
												>{$i18nText('web.lib.components.AgentPanel.svelte.a67e24a4f8')}</span
											>
										{:else}
											<button
												type="button"
												class="btn-primary"
												onclick={() => agentStore.commitEventUpdate(eventUpdate.id)}
											>
												{$i18nText('web.lib.components.AgentPanel.svelte.a4fa025962')}
											</button>
											<button
												type="button"
												class="btn-ghost"
												onclick={() => agentStore.discardEventProposal(eventUpdate.id)}
											>
												{$i18nText('web.lib.components.AgentPanel.svelte.a8e3cca02f')}
											</button>
										{/if}
									</div>
								</div>
							{/if}
							<!-- propose_event_cancel card. Tighter than update — just a confirm. -->
							{@const eventCancel = eventCancelForMessage(index)}
							{#if eventCancel}
								<div
									class="event-card event-card--cancel"
									class:event-card--committed={eventCancel.committed}
								>
									<div class="event-card__head">
										<svg
											width="13"
											height="13"
											viewBox="0 0 24 24"
											fill="none"
											stroke="currentColor"
											stroke-width="2"
											stroke-linecap="round"
											stroke-linejoin="round"
										>
											<circle cx="12" cy="12" r="10" />
											<line x1="15" y1="9" x2="9" y2="15" />
											<line x1="9" y1="9" x2="15" y2="15" />
										</svg>
										{$i18nText('web.lib.components.AgentPanel.svelte.4f7757a4c6')}
										{eventCancel.eventSummary.title ||
											$i18nText('web.lib.components.AgentPanel.svelte.2f53e6764c')}
									</div>
									<div class="event-card__body">
										<div class="event-row event-row--muted">
											<span class="event-label"
												>{$i18nText('web.lib.components.AgentPanel.svelte.abd123ab87')}</span
											>
											<span>{formatWhen(eventCancel.eventSummary.start)}</span>
										</div>
									</div>
									<div class="event-card__actions">
										{#if eventCancel.committed}
											<span class="event-status"
												>{$i18nText('web.lib.components.AgentPanel.svelte.51abfb04fe')}</span
											>
										{:else if eventCancel.discarded}
											<span class="event-status"
												>{$i18nText('web.lib.components.AgentPanel.svelte.30fb405958')}</span
											>
										{:else}
											<button
												type="button"
												class="btn-primary"
												onclick={() => agentStore.commitEventCancel(eventCancel.id)}
											>
												{$i18nText('web.lib.components.AgentPanel.svelte.f6a11535aa')}
											</button>
											<button
												type="button"
												class="btn-ghost"
												onclick={() => agentStore.discardEventProposal(eventCancel.id)}
											>
												{$i18nText('web.lib.components.AgentPanel.svelte.f46cc48d85')}
											</button>
										{/if}
									</div>
								</div>
							{/if}
						{/if}
					</div>
				{/each}

				{#if agentStore.isStreaming}
					<div class="msg msg-assistant">
						<div class="bubble bubble-streaming markdown">
							{#if agentStore.streamingContent}
								<!-- eslint-disable-next-line svelte/no-at-html-tags -- markdownToHTML sanitizes its output (lib/agent/markdown.ts) -->
								{@html markdownToHTML(agentStore.streamingContent)}
								<!-- Trailing dots that ripple while tokens are still arriving.
							     Disappears the instant assistant_end fires (isStreaming flips). -->
								<span class="typing-trail" aria-hidden="true"><i></i><i></i><i></i></span>
							{:else}
								<span class="dots"><i></i><i></i><i></i></span>
							{/if}
						</div>
					</div>
				{/if}

				{#if agentStore.error}
					<div class="error">{agentStore.error}</div>
				{/if}
			</div>

			{#if agentStore.softCapReached}
				<div class="soft-cap" role="note">
					{$i18nText('context.92aac1ecafe09835')}
					<button type="button" class="link-btn" onclick={() => agentStore.startNew()}
						>{$i18nText('context.86e2ee6104b8dde3')}</button
					>
					{$i18nText('context.873ae0692ea0de40')}
				</div>
			{/if}

			<form
				class="composer"
				onsubmit={(e) => {
					e.preventDefault();
					submit();
				}}
			>
				<textarea
					bind:this={inputEl}
					bind:value={inputText}
					onkeydown={handleKeydown}
					placeholder={agentStore.isStreaming
						? $i18nText('web.lib.components.AgentPanel.svelte.8cd35ef5c1')
						: $i18nText('web.lib.components.AgentPanel.svelte.a0151c905f')}
					rows="1"
					disabled={agentStore.isStreaming}
					aria-label={$i18nText('web.lib.components.AgentPanel.svelte.57e0ed9025')}
				></textarea>
				<div class="composer-actions">
					<button
						type="submit"
						class="btn-primary send"
						disabled={agentStore.isStreaming || !inputText.trim()}
					>
						{agentStore.isStreaming
							? '...'
							: $i18nText('web.lib.components.AgentPanel.svelte.4d326583e3')}
					</button>
				</div>
			</form>
		{/if}

		<footer class="footer" title={$i18nText('label.141dab5a178c6270b97f.11')}>
			<svg
				width="11"
				height="11"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /></svg
			>
			{$i18nText('web.lib.components.AgentPanel.svelte.492d8c9871')}
		</footer>
	</aside>
{/if}

{#if pendingDeleteId}
	<ConfirmDialog
		title={$i18nText('web.lib.components.AgentPanel.svelte.1edefc4945')}
		message={$i18nText('web.lib.components.AgentPanel.svelte.6d85a84a15')}
		onconfirm={deleteConfirmed}
		oncancel={() => (pendingDeleteId = null)}
	/>
{/if}

<style>
	.panel {
		position: fixed;
		top: 0;
		right: 0;
		bottom: 0;
		max-width: 100vw;
		background: var(--color-bg-secondary, #f7f7f8);
		/* Use a soft shadow at the leading edge instead of a hard border —
		   reads as depth in both light and dark themes. */
		box-shadow: -8px 0 24px rgba(0, 0, 0, 0.18);
		display: flex;
		flex-direction: column;
		z-index: 60;
	}
	/* Suspend the body's text-selection while a resize is in progress —
	   otherwise dragging a few pixels selects whatever's underneath. */
	.panel--resizing {
		user-select: none;
	}

	/* Resize handle: a thin invisible strip on the left edge with a wide
	   hit area. Hover or active reveals an accent strip so the affordance
	   is discoverable without being noisy at rest. */
	.resize-handle {
		position: absolute;
		top: 0;
		bottom: 0;
		left: 0;
		width: 6px;
		transform: translateX(-3px);
		cursor: col-resize;
		z-index: 1;
		touch-action: none;
	}
	.resize-handle::after {
		content: '';
		position: absolute;
		top: 0;
		bottom: 0;
		left: 50%;
		width: 2px;
		transform: translateX(-1px);
		background: var(--color-accent);
		opacity: 0;
		transition: opacity var(--transition-fast, 150ms ease);
	}
	.resize-handle:hover::after,
	.resize-handle--active::after {
		opacity: 0.7;
	}

	.header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 14px 16px 12px;
		background: transparent;
	}

	.header-title {
		display: flex;
		align-items: center;
		gap: 8px;
		font-weight: 600;
		font-size: 14px;
		color: var(--color-text-primary, #111);
	}

	.header-actions {
		display: flex;
		gap: 4px;
	}

	.icon-btn {
		background: transparent;
		border: 0;
		padding: 6px;
		border-radius: 6px;
		color: var(--color-text-secondary, #555);
		cursor: pointer;
		display: inline-flex;
		align-items: center;
		justify-content: center;
	}
	.icon-btn:hover {
		background: var(--color-bg-tertiary, #ececec);
		color: var(--color-text-primary, #111);
	}
	.icon-btn-active {
		background: var(--color-bg-tertiary, #ececec);
		color: var(--color-text-primary, #111);
	}

	.locked {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 12px;
		padding: 32px 24px;
		text-align: center;
		color: var(--color-text-tertiary);
	}
	.locked-title {
		margin: 0;
		font-size: 15px;
		font-weight: 600;
		color: var(--color-text-secondary);
	}
	.locked-hint {
		margin: 0;
		font-size: 13px;
		max-width: 280px;
	}

	.history {
		flex: 1;
		overflow-y: auto;
		padding: 8px 0;
		display: flex;
		flex-direction: column;
	}
	.conv-row {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 0 8px;
	}
	.conv-row:hover {
		background: var(--color-bg-tertiary, #ececec);
	}
	.conv-row__main {
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
		gap: 2px;
		padding: 10px 8px;
		background: transparent;
		border: 0;
		text-align: left;
		cursor: pointer;
		font: inherit;
		color: var(--color-text-primary);
		min-width: 0;
	}
	.conv-title {
		font-size: 14px;
		font-weight: 500;
		line-height: 1.3;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: 100%;
	}
	.conv-meta {
		font-size: 11px;
		color: var(--color-text-tertiary);
	}
	.conv-preview {
		font-size: 12px;
		color: var(--color-text-secondary);
		line-height: 1.3;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		max-width: 100%;
	}
	.conv-actions {
		display: flex;
		gap: 2px;
		opacity: 0;
		transition: opacity var(--transition-fast, 150ms ease);
	}
	.conv-row:hover .conv-actions,
	.conv-row:focus-within .conv-actions {
		opacity: 1;
	}
	.conv-rename {
		flex: 1;
		padding: 8px;
	}
	.conv-rename input {
		width: 100%;
		font: inherit;
		font-size: 14px;
		padding: 4px 6px;
		border: 1px solid var(--color-border-primary);
		border-radius: var(--radius-sm);
		background: var(--color-bg-primary);
		color: var(--color-text-primary);
	}
	.conv-rename input:focus {
		outline: none;
		border-color: var(--color-border-focus);
	}

	.soft-cap {
		margin: 0 14px 8px;
		padding: 8px 10px;
		font-size: 12px;
		color: var(--color-text-secondary);
		background: var(--color-bg-tertiary, #ececec);
		border-radius: var(--radius-sm);
		line-height: 1.4;
	}
	.link-btn {
		background: none;
		border: 0;
		padding: 0;
		font: inherit;
		color: var(--color-accent);
		cursor: pointer;
		text-decoration: underline;
	}

	.messages {
		flex: 1;
		overflow-y: auto;
		padding: 14px;
		display: flex;
		flex-direction: column;
		gap: 10px;
	}

	.empty {
		text-align: center;
		padding: 32px 16px;
		color: var(--color-text-tertiary, #888);
	}
	.empty-title {
		font-weight: 600;
		font-size: 15px;
		color: var(--color-text-secondary, #555);
		margin: 0 0 8px;
	}
	.empty-hint {
		font-size: 13px;
		margin: 0;
	}
	.empty-hint em {
		font-style: italic;
	}

	.msg {
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.msg-user {
		align-items: flex-end;
	}
	.msg-assistant {
		align-items: flex-start;
	}

	.bubble {
		max-width: 88%;
		padding: 9px 12px;
		border-radius: 12px;
		font-size: 14px;
		line-height: 1.45;
		white-space: pre-wrap;
		word-break: break-word;
	}
	.msg-user .bubble {
		background: var(--color-accent, #4a7bf7);
		color: #fff;
		border-bottom-right-radius: 4px;
	}
	.msg-assistant .bubble {
		background: var(--color-bg-primary, #fff);
		color: var(--color-text-primary, #111);
		border: 1px solid var(--color-border-secondary);
		border-bottom-left-radius: 4px;
	}

	.bubble-streaming {
		min-height: 18px;
	}

	/* Tight markdown styling for in-bubble rendering. Marked emits standard
	   block elements (<p>, <ul>, <ol>, <h1-3>) that would otherwise pick up
	   browser defaults with too much vertical space for a chat bubble. */
	.bubble.markdown {
		white-space: normal;
	}
	.bubble.markdown :global(p) {
		margin: 0;
	}
	.bubble.markdown :global(p + p) {
		margin-top: 8px;
	}
	.bubble.markdown :global(ul),
	.bubble.markdown :global(ol) {
		margin: 6px 0 0;
		padding-left: 22px;
	}
	.bubble.markdown :global(li) {
		margin: 2px 0;
	}
	.bubble.markdown :global(h1),
	.bubble.markdown :global(h2),
	.bubble.markdown :global(h3),
	.bubble.markdown :global(h4) {
		font-size: 1em;
		font-weight: 600;
		margin: 8px 0 4px;
	}
	.bubble.markdown :global(strong) {
		font-weight: 600;
	}
	.bubble.markdown :global(code) {
		background: var(--color-bg-tertiary, #ececec);
		padding: 1px 4px;
		border-radius: 3px;
		font-size: 0.92em;
	}
	.bubble.markdown :global(pre) {
		background: var(--color-bg-tertiary, #ececec);
		padding: 8px 10px;
		border-radius: 4px;
		overflow-x: auto;
		font-size: 0.92em;
		margin: 6px 0;
	}
	.bubble.markdown :global(a) {
		color: var(--color-accent);
		text-decoration: underline;
	}

	.dots {
		display: inline-flex;
		gap: 4px;
	}
	.dots i {
		width: 5px;
		height: 5px;
		border-radius: 50%;
		background: var(--color-text-tertiary, #aaa);
		animation: blink 1.2s infinite ease-in-out;
	}
	.dots i:nth-child(2) {
		animation-delay: 0.15s;
	}
	.dots i:nth-child(3) {
		animation-delay: 0.3s;
	}
	@keyframes blink {
		0%,
		80%,
		100% {
			opacity: 0.2;
		}
		40% {
			opacity: 1;
		}
	}

	/* Trailing dots that ripple while tokens are still arriving. Sits inline
	   right after the streamed content so it visually anchors at the typing
	   cursor position. Slightly accented colour distinguishes it from the
	   "request started, no tokens yet" placeholder dots above. */
	.typing-trail {
		display: inline-flex;
		gap: 3px;
		margin-left: 4px;
		vertical-align: baseline;
	}
	.typing-trail i {
		width: 4px;
		height: 4px;
		border-radius: 50%;
		background: var(--color-accent, #4a7bf7);
		opacity: 0.55;
		animation: typing-trail 1s infinite ease-in-out;
	}
	.typing-trail i:nth-child(2) {
		animation-delay: 0.18s;
	}
	.typing-trail i:nth-child(3) {
		animation-delay: 0.36s;
	}
	@keyframes typing-trail {
		0%,
		100% {
			transform: translateY(0);
			opacity: 0.35;
		}
		50% {
			transform: translateY(-3px);
			opacity: 1;
		}
	}

	.draft-card {
		/* Stretch the full message-column width — the user is reviewing a
		   structured draft, not a chat utterance, and at wider panel
		   sizes 88% wastes the room. */
		align-self: stretch;
		width: 100%;
		background: var(--color-bg-primary, #fff);
		border: 1px solid var(--color-border-secondary);
		border-radius: 10px;
		font-size: 13px;
		overflow: hidden;
	}
	.draft-card--committed {
		opacity: 0.6;
	}
	.draft-card__head {
		display: flex;
		align-items: center;
		gap: 6px;
		padding: 8px 12px;
		font-weight: 600;
		color: var(--color-text-secondary, #555);
		background: var(--color-bg-tertiary, #f3f4f6);
		border-bottom: 1px solid var(--color-border-secondary);
		font-size: 12px;
	}
	.draft-card__body {
		padding: 10px 12px;
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.draft-row {
		display: flex;
		gap: 8px;
		align-items: baseline;
	}
	.draft-label {
		min-width: 56px;
		color: var(--color-text-tertiary, #888);
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.draft-body {
		margin: 6px 0 0;
		padding: 8px 10px;
		background: var(--color-bg-secondary, #f7f7f8);
		border-radius: 6px;
		max-height: 180px;
		overflow-y: auto;
		font-family: inherit;
		font-size: 13px;
		line-height: 1.45;
		color: var(--color-text-primary, #111);
	}
	/* Mirror the bubble markdown styling so the draft preview matches the
	   chat aesthetic (and matches what compose will render). */
	.draft-body.markdown :global(p) {
		margin: 0;
	}
	.draft-body.markdown :global(p + p) {
		margin-top: 6px;
	}
	.draft-body.markdown :global(ul),
	.draft-body.markdown :global(ol) {
		margin: 4px 0 0;
		padding-left: 22px;
	}
	.draft-body.markdown :global(li) {
		margin: 2px 0;
	}
	.draft-body.markdown :global(strong) {
		font-weight: 600;
	}
	.draft-body.markdown :global(h1),
	.draft-body.markdown :global(h2),
	.draft-body.markdown :global(h3),
	.draft-body.markdown :global(h4) {
		font-size: 1em;
		font-weight: 600;
		margin: 6px 0 3px;
	}
	.draft-body.markdown :global(a) {
		color: var(--color-accent);
		text-decoration: underline;
	}
	.draft-card__actions {
		display: flex;
		justify-content: flex-end;
		gap: 6px;
		padding: 8px 10px;
		border-top: 1px solid var(--color-border-secondary);
	}
	.draft-status {
		font-size: 12px;
		color: var(--color-text-tertiary, #888);
		font-style: italic;
	}

	/* Revision card — visually lighter than the full proposal card. The
	   draft is already live in compose; this card exists purely as the
	   "what just changed" audit trail. No commit affordances. */
	.revise-card {
		align-self: stretch;
		width: 100%;
		background: transparent;
		border: 1px dashed var(--color-border-secondary);
		border-radius: 8px;
		padding: 6px 10px 8px;
		font-size: 12px;
		color: var(--color-text-secondary);
	}
	.revise-card__head {
		display: flex;
		align-items: center;
		gap: 5px;
		font-weight: 500;
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
		color: var(--color-text-tertiary);
		padding-bottom: 4px;
	}
	.revise-card__body {
		display: flex;
		flex-direction: column;
		gap: 4px;
	}
	.revise-row {
		display: flex;
		gap: 8px;
		align-items: baseline;
	}
	.revise-row--stack {
		flex-direction: column;
		align-items: stretch;
		gap: 4px;
	}
	.revise-label {
		min-width: 56px;
		color: var(--color-text-tertiary);
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.revise-body {
		max-height: 140px;
		overflow-y: auto;
		font-size: 12px;
		color: var(--color-text-primary);
		line-height: 1.4;
	}
	.revise-body :global(p) {
		margin: 0;
	}
	.revise-body :global(p + p) {
		margin-top: 4px;
	}
	.revise-body :global(ul),
	.revise-body :global(ol) {
		margin: 4px 0 0;
		padding-left: 20px;
	}
	.revise-body :global(strong) {
		font-weight: 600;
	}

	/* Read-receipt card — minimal one-line row for read_email audit. The
	   user just needs to see "Amal looked at this", not the whole body. */
	.read-card {
		align-self: stretch;
		display: flex;
		align-items: center;
		gap: 6px;
		font-size: 12px;
		color: var(--color-text-tertiary);
		padding: 4px 8px;
		border-radius: 6px;
		background: transparent;
		border: 1px dashed var(--color-border-secondary);
		min-width: 0;
	}
	.read-card__subject {
		color: var(--color-text-secondary);
		font-weight: 500;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		flex: 1 1 auto;
		min-width: 0;
	}
	.read-card__from {
		font-size: 11px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		flex: 0 1 auto;
		max-width: 40%;
	}

	/* Calendar event proposal card. Visual weight between the full
	   draft card and the lightweight revise/read audit lines — the
	   user is making a real decision here, but the payload is small. */
	.event-card {
		align-self: stretch;
		width: 100%;
		background: var(--color-surface-elevated, transparent);
		border: 1px solid var(--color-border-primary);
		border-radius: 8px;
		padding: 8px 10px 10px;
		font-size: 12px;
		color: var(--color-text-primary);
		display: flex;
		flex-direction: column;
		gap: 6px;
	}
	.event-card--committed {
		opacity: 0.7;
		border-style: dashed;
	}
	.event-card--cancel {
		border-color: var(--color-border-danger, var(--color-border-primary));
	}
	.event-card__head {
		display: flex;
		align-items: center;
		gap: 5px;
		font-weight: 600;
		font-size: 11px;
		color: var(--color-text-secondary);
	}
	.event-card__body {
		display: flex;
		flex-direction: column;
		gap: 3px;
	}
	.event-row {
		display: flex;
		gap: 8px;
		align-items: baseline;
		min-width: 0;
	}
	.event-row--stack {
		flex-direction: column;
		align-items: stretch;
		gap: 3px;
	}
	.event-row--muted {
		color: var(--color-text-tertiary);
	}
	.event-label {
		min-width: 64px;
		flex-shrink: 0;
		color: var(--color-text-tertiary);
		font-size: 11px;
		text-transform: uppercase;
		letter-spacing: 0.04em;
	}
	.event-notes {
		font-size: 12px;
		color: var(--color-text-secondary);
		white-space: pre-wrap;
	}
	.event-conflicts {
		display: flex;
		gap: 6px;
		align-items: flex-start;
		padding: 6px 8px;
		margin-top: 4px;
		border-radius: 6px;
		background: var(--color-warning-bg, rgba(255, 196, 0, 0.08));
		color: var(--color-warning-fg, var(--color-text-primary));
		font-size: 11px;
		line-height: 1.4;
	}
	.event-card__actions {
		display: flex;
		gap: 6px;
		margin-top: 4px;
	}
	.event-status {
		font-size: 11px;
		color: var(--color-text-tertiary);
		font-style: italic;
	}

	.error {
		background: var(--color-warning-subtle, #fff7ed);
		color: var(--color-warning, #ea580c);
		border: 1px solid var(--color-warning, #ea580c);
		border-radius: 8px;
		padding: 8px 10px;
		font-size: 13px;
	}

	.composer {
		display: flex;
		flex-direction: column;
		gap: 6px;
		padding: 10px 14px 8px;
		padding-bottom: max(8px, env(safe-area-inset-bottom));
		border-top: 1px solid var(--color-border-secondary);
		background: transparent;
	}
	.composer textarea {
		width: 100%;
		min-height: 64px;
		max-height: 160px;
		resize: none;
		overflow-y: auto;
		border: 1px solid var(--color-border-secondary);
		border-radius: var(--radius-sm);
		padding: 8px 10px;
		font: inherit;
		font-size: 14px;
		line-height: 1.4;
		background: var(--color-bg-primary, #fff);
		color: var(--color-text-primary, #111);
		box-sizing: border-box;
	}
	.composer textarea:focus {
		outline: none;
		border-color: var(--color-border-focus);
	}
	.composer-actions {
		display: flex;
		justify-content: flex-end;
	}

	.btn-primary {
		background: var(--color-accent, #4a7bf7);
		color: #fff;
		border: 0;
		padding: 7px 14px;
		border-radius: var(--radius-sm);
		font-weight: 500;
		font-size: 13px;
		cursor: pointer;
		transition: opacity var(--transition-fast, 150ms ease);
	}
	.btn-primary:hover:not(:disabled) {
		opacity: 0.9;
	}
	.btn-primary:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.btn-ghost {
		background: transparent;
		color: var(--color-text-secondary, #555);
		border: 1px solid var(--color-border-primary);
		padding: 6px 12px;
		border-radius: var(--radius-sm);
		font-size: 13px;
		cursor: pointer;
	}
	.btn-ghost:hover {
		background: var(--color-bg-tertiary, #ececec);
	}

	.footer {
		display: flex;
		align-items: center;
		gap: 4px;
		padding: 0 14px 10px;
		font-size: 11px;
		color: var(--color-text-tertiary, #888);
		background: transparent;
	}
</style>

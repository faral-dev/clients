<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import type { Snippet } from 'svelte';
	import { isMobile } from '$lib/stores/mobile.svelte.js';

	let {
		open = false,
		title = '',
		onclose,
		fullHeight = false,
		children
	}: {
		open: boolean;
		title?: string;
		onclose: () => void;
		fullHeight?: boolean;
		children: Snippet;
	} = $props();

	let sheetEl: HTMLDivElement | undefined = $state();
	let dragging = $state(false);
	let dragY = $state(0);
	let startY = 0;

	function onTouchStart(e: TouchEvent) {
		dragging = true;
		startY = e.touches[0].clientY;
		dragY = 0;
	}

	function onTouchMove(e: TouchEvent) {
		if (!dragging) return;
		const dy = e.touches[0].clientY - startY;
		dragY = Math.max(0, dy); // only allow dragging down
	}

	function onTouchEnd() {
		if (!dragging) return;
		dragging = false;
		if (dragY > 100) {
			onclose();
		}
		dragY = 0;
	}

	function onBackdropClick() {
		onclose();
	}

	function onKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') onclose();
	}
</script>

<svelte:window onkeydown={open ? onKeydown : undefined} />

{#if open}
	{#if isMobile.value}
		<!-- Mobile: bottom sheet -->
		<!-- Click-catcher only; Escape closes the sheet through the window keydown handler. -->
		<div class="bs-backdrop" role="presentation" onclick={onBackdropClick}></div>
		<div
			bind:this={sheetEl}
			class="bs-sheet"
			class:bs-sheet--full={fullHeight}
			style="transform: translateY({dragY}px)"
			class:bs-sheet--dragging={dragging}
			role="dialog"
			aria-modal="true"
			aria-label={title || $i18nText('web.lib.components.BottomSheet.svelte.c239d3ed9e')}
		>
			<!-- Drag handle -->
			<!-- svelte-ignore a11y_no_static_element_interactions -->
			<div
				class="bs-handle-area"
				ontouchstart={onTouchStart}
				ontouchmove={onTouchMove}
				ontouchend={onTouchEnd}
			>
				<div class="bs-handle"></div>
			</div>

			{#if title}
				<div class="bs-header">
					<h2 class="bs-title">{title}</h2>
					<button
						class="bs-close"
						onclick={onclose}
						aria-label={$i18nText('web.lib.components.BottomSheet.svelte.67672454c8')}
					>
						<svg
							class="h-5 w-5"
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

			<div class="bs-content">
				{@render children()}
			</div>
		</div>
	{:else}
		<!-- Desktop: centered modal -->
		<!-- Click-catcher only; Escape closes the modal through the window keydown handler. -->
		<div class="bs-modal-backdrop" role="presentation" onclick={onBackdropClick}></div>
		<div
			class="bs-modal"
			role="dialog"
			aria-modal="true"
			aria-label={title || $i18nText('web.lib.components.BottomSheet.svelte.9a6cbac9fa')}
		>
			{#if title}
				<div class="bs-modal-header">
					<h2 class="bs-modal-title">{title}</h2>
					<button
						class="bs-close"
						onclick={onclose}
						aria-label={$i18nText('web.lib.components.BottomSheet.svelte.d55511d2d9')}
					>
						<svg
							class="h-5 w-5"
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
			<div class="bs-modal-content">
				{@render children()}
			</div>
		</div>
	{/if}
{/if}

<style>
	/* ── Mobile bottom sheet ── */

	.bs-backdrop {
		position: fixed;
		inset: 0;
		background-color: rgba(0, 0, 0, 0.4);
		z-index: 60;
		animation: bsFadeIn 200ms ease;
		-webkit-tap-highlight-color: transparent;
	}

	.bs-sheet {
		position: fixed;
		bottom: 0;
		left: 0;
		right: 0;
		max-height: 60vh;
		z-index: 61;
		background-color: var(--color-bg-elevated);
		border-top-left-radius: var(--mobile-bottom-sheet-radius, 16px);
		border-top-right-radius: var(--mobile-bottom-sheet-radius, 16px);
		display: flex;
		flex-direction: column;
		animation: bsSlideUp 250ms cubic-bezier(0.32, 0.72, 0, 1);
		transition: transform 200ms cubic-bezier(0.32, 0.72, 0, 1);
	}

	.bs-sheet--full {
		max-height: 92vh;
	}

	.bs-sheet--dragging {
		transition: none;
	}

	.bs-handle-area {
		display: flex;
		justify-content: center;
		padding: 10px 0 6px;
		cursor: grab;
		flex-shrink: 0;
	}

	.bs-handle {
		width: 36px;
		height: 4px;
		border-radius: 2px;
		background-color: var(--color-text-quaternary, var(--color-border-primary));
	}

	.bs-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 0 16px 12px;
		flex-shrink: 0;
	}

	.bs-title {
		font-size: 16px;
		font-weight: 600;
		color: var(--color-text-primary);
		margin: 0;
	}

	.bs-content {
		flex: 1;
		overflow-y: auto;
		padding: 0 16px 16px;
		padding-bottom: calc(16px + env(safe-area-inset-bottom, 0px));
		-webkit-overflow-scrolling: touch;
	}

	/* ── Desktop modal ── */

	.bs-modal-backdrop {
		position: fixed;
		inset: 0;
		background-color: rgba(0, 0, 0, 0.4);
		z-index: 60;
		animation: bsFadeIn 150ms ease;
	}

	.bs-modal {
		position: fixed;
		top: 50%;
		left: 50%;
		transform: translate(-50%, -50%);
		z-index: 61;
		background-color: var(--color-bg-elevated);
		border-radius: 12px;
		border: 1px solid var(--color-border-primary);
		box-shadow: var(--shadow-dropdown);
		max-width: 560px;
		width: 90vw;
		max-height: 80vh;
		display: flex;
		flex-direction: column;
		animation: bsFadeIn 150ms ease;
	}

	.bs-modal-header {
		display: flex;
		align-items: center;
		justify-content: space-between;
		padding: 16px 20px 0;
		flex-shrink: 0;
	}

	.bs-modal-title {
		font-size: 16px;
		font-weight: 600;
		color: var(--color-text-primary);
		margin: 0;
	}

	.bs-modal-content {
		flex: 1;
		overflow-y: auto;
		padding: 16px 20px 20px;
	}

	/* ── Shared ── */

	.bs-close {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 32px;
		height: 32px;
		border: none;
		background: transparent;
		cursor: pointer;
		color: var(--color-text-tertiary);
		border-radius: 6px;
	}

	.bs-close:hover {
		background-color: var(--color-bg-tertiary);
	}

	@keyframes bsSlideUp {
		from {
			transform: translateY(100%);
		}
		to {
			transform: translateY(0);
		}
	}

	@keyframes bsFadeIn {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}
</style>

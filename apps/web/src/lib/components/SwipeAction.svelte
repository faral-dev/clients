<script lang="ts">
	import type { Snippet } from 'svelte';
	import { isMobile } from '$lib/stores/mobile.svelte.js';

	type SwipeActionDef = {
		icon: string;
		color: string;
		label: string;
		handler: () => void;
	};

	let {
		leftAction,
		rightAction,
		children
	}: {
		leftAction?: SwipeActionDef;
		rightAction?: SwipeActionDef;
		children: Snippet;
	} = $props();

	const REVEAL_THRESHOLD = 80;
	const AUTO_TRIGGER_THRESHOLD = 200;

	let dragX = $state(0);
	let dragging = $state(false);
	let startX = 0;
	let startY = 0;
	let locked = false; // lock direction once determined

	function onTouchStart(e: TouchEvent) {
		startX = e.touches[0].clientX;
		startY = e.touches[0].clientY;
		dragging = false;
		locked = false;
		dragX = 0;
	}

	function onTouchMove(e: TouchEvent) {
		const dx = e.touches[0].clientX - startX;
		const dy = e.touches[0].clientY - startY;

		if (!locked) {
			// Determine if this is a horizontal or vertical gesture
			if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
			if (Math.abs(dy) > Math.abs(dx)) {
				// Vertical scroll — bail out
				locked = true;
				return;
			}
			locked = true;
			dragging = true;
		}

		if (!dragging) return;

		e.preventDefault(); // prevent scroll while swiping

		// Clamp: only allow left swipe if leftAction, right swipe if rightAction
		if (dx < 0 && leftAction) {
			dragX = dx;
		} else if (dx > 0 && rightAction) {
			dragX = dx;
		} else {
			dragX = 0;
		}
	}

	function onTouchEnd() {
		if (!dragging) {
			dragX = 0;
			return;
		}
		dragging = false;

		const absDx = Math.abs(dragX);

		if (absDx >= AUTO_TRIGGER_THRESHOLD) {
			// Auto-trigger
			if (dragX < 0 && leftAction) leftAction.handler();
			if (dragX > 0 && rightAction) rightAction.handler();
		}

		dragX = 0;
	}
</script>

{#if isMobile.value && (leftAction || rightAction)}
	<div class="swipe-container">
		<!-- Background action labels -->
		{#if leftAction}
			<div class="swipe-bg swipe-bg--left" style="background-color: {leftAction.color};">
				<div
					class="swipe-bg-content"
					style="opacity: {Math.min(1, Math.abs(dragX) / REVEAL_THRESHOLD)}"
				>
					<svg
						class="swipe-icon"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={leftAction.icon} />
					</svg>
					<span class="swipe-label">{leftAction.label}</span>
				</div>
			</div>
		{/if}
		{#if rightAction}
			<div class="swipe-bg swipe-bg--right" style="background-color: {rightAction.color};">
				<div
					class="swipe-bg-content"
					style="opacity: {Math.min(1, Math.abs(dragX) / REVEAL_THRESHOLD)}"
				>
					<svg
						class="swipe-icon"
						fill="none"
						stroke="currentColor"
						stroke-width="2"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={rightAction.icon} />
					</svg>
					<span class="swipe-label">{rightAction.label}</span>
				</div>
			</div>
		{/if}

		<!-- Foreground content -->
		<!-- svelte-ignore a11y_no_static_element_interactions -->
		<div
			class="swipe-content"
			class:swipe-content--dragging={dragging}
			style="transform: translateX({dragX}px)"
			ontouchstart={onTouchStart}
			ontouchmove={onTouchMove}
			ontouchend={onTouchEnd}
		>
			{@render children()}
		</div>
	</div>
{:else}
	{@render children()}
{/if}

<style>
	.swipe-container {
		position: relative;
		overflow: hidden;
	}

	.swipe-bg {
		position: absolute;
		top: 0;
		bottom: 0;
		display: flex;
		align-items: center;
	}

	.swipe-bg--left {
		right: 0;
		left: 0;
		justify-content: flex-end;
		padding-right: 20px;
	}

	.swipe-bg--right {
		left: 0;
		right: 0;
		justify-content: flex-start;
		padding-left: 20px;
	}

	.swipe-bg-content {
		display: flex;
		align-items: center;
		gap: 8px;
		color: white;
		transition: opacity 50ms ease;
	}

	.swipe-icon {
		width: 20px;
		height: 20px;
	}

	.swipe-label {
		font-size: 13px;
		font-weight: 600;
	}

	.swipe-content {
		position: relative;
		z-index: 1;
		background-color: var(--color-bg-primary);
		transition: transform 250ms cubic-bezier(0.32, 0.72, 0, 1);
	}

	.swipe-content--dragging {
		transition: none;
	}
</style>

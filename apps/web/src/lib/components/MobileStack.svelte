<script lang="ts">
	import type { Snippet } from 'svelte';
	import { isMobile } from '$lib/stores/mobile.svelte.js';

	let {
		showDetail = false,
		onback,
		list,
		detail
	}: {
		showDetail: boolean;
		onback: () => void;
		list: Snippet;
		detail: Snippet;
	} = $props();

	let listScrollY = $state(0);
	let listEl: HTMLDivElement | undefined = $state();

	// Save scroll position when navigating to detail
	$effect(() => {
		if (isMobile.value && showDetail && listEl) {
			listScrollY = listEl.scrollTop;
		}
	});

	// Restore scroll position when returning to list
	$effect(() => {
		if (isMobile.value && !showDetail && listEl) {
			requestAnimationFrame(() => {
				listEl!.scrollTop = listScrollY;
			});
		}
	});

	// Swipe-from-left-edge to go back
	let edgeStartX = 0;
	let edgeStartY = 0;
	let edgeDragX = $state(0);
	let edgeDragging = $state(false);
	let edgeLocked = false;

	function onEdgeTouchStart(e: TouchEvent) {
		if (!isMobile.value || !showDetail) return;
		const x = e.touches[0].clientX;
		if (x > 30) return; // only from left edge
		edgeStartX = x;
		edgeStartY = e.touches[0].clientY;
		edgeDragging = false;
		edgeLocked = false;
		edgeDragX = 0;
	}

	function onEdgeTouchMove(e: TouchEvent) {
		if (edgeLocked && !edgeDragging) return;
		const dx = e.touches[0].clientX - edgeStartX;
		const dy = e.touches[0].clientY - edgeStartY;

		if (!edgeLocked) {
			if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
			if (Math.abs(dy) > Math.abs(dx)) {
				edgeLocked = true;
				return;
			}
			edgeLocked = true;
			edgeDragging = true;
		}

		if (!edgeDragging) return;
		e.preventDefault();
		edgeDragX = Math.max(0, dx);
	}

	function onEdgeTouchEnd() {
		if (!edgeDragging) return;
		edgeDragging = false;
		if (edgeDragX > 100) {
			onback();
		}
		edgeDragX = 0;
	}
</script>

<svelte:window
	ontouchstart={onEdgeTouchStart}
	ontouchmove={onEdgeTouchMove}
	ontouchend={onEdgeTouchEnd}
/>

{#if isMobile.value}
	<!-- Mobile: show one at a time -->
	<div class="ms-container">
		<div bind:this={listEl} class="ms-panel ms-list" class:ms-panel--hidden={showDetail}>
			{@render list()}
		</div>

		<div
			class="ms-panel ms-detail"
			class:ms-detail--visible={showDetail}
			class:ms-detail--dragging={edgeDragging}
			style={edgeDragging ? `transform: translateX(${edgeDragX}px)` : ''}
		>
			{@render detail()}
		</div>
	</div>
{:else}
	<!-- Desktop: side by side -->
	{@render list()}
	{@render detail()}
{/if}

<style>
	.ms-container {
		display: flex;
		flex: 1;
		overflow: hidden;
		position: relative;
	}

	.ms-panel {
		flex: 1;
		overflow-y: auto;
		-webkit-overflow-scrolling: touch;
	}

	.ms-list {
		display: flex;
		flex-direction: column;
	}

	.ms-panel--hidden {
		display: none;
	}

	.ms-detail {
		position: absolute;
		inset: 0;
		background-color: var(--color-bg-primary);
		transform: translateX(100%);
		transition: transform 250ms cubic-bezier(0.32, 0.72, 0, 1);
		display: flex;
		flex-direction: column;
	}

	.ms-detail--visible {
		transform: translateX(0);
	}

	.ms-detail--dragging {
		transition: none;
	}
</style>

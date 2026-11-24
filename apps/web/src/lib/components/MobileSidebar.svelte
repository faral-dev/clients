<script lang="ts">
	import type { Snippet } from 'svelte';
	import type { Attachment } from 'svelte/attachments';
	import { on } from 'svelte/events';

	let {
		open = false,
		onclose,
		children
	}: {
		open: boolean;
		onclose: () => void;
		children: Snippet;
	} = $props();

	// Close the drawer when a button or link inside it is activated. The
	// drawer itself is not clickable: this listens for clicks that bubble up
	// from its buttons and links, which keyboard activation also fires.
	// `on` keeps the order relative to Svelte's delegated handlers, so the
	// button's own handler still runs first.
	const closeOnActivate: Attachment<HTMLElement> = (el) =>
		on(el, 'click', (e) => {
			const target = e.target as HTMLElement;
			if (target.closest('button') || target.closest('a')) onclose();
		});

	function handleKeydown(e: KeyboardEvent) {
		if (open && e.key === 'Escape') onclose();
	}
</script>

<svelte:window onkeydown={handleKeydown} />

{#if open}
	<!-- Backdrop: click-catcher only; Escape closes the drawer through the window keydown handler. -->
	<div class="mobile-sidebar-backdrop" role="presentation" onclick={onclose}></div>

	<!-- Drawer — close on any button/link click inside -->
	<aside class="mobile-sidebar-drawer" {@attach closeOnActivate}>
		{@render children()}
	</aside>
{/if}

<style>
	.mobile-sidebar-backdrop {
		display: none;
		position: fixed;
		inset: 0;
		background-color: rgba(0, 0, 0, 0.4);
		z-index: 40;
		-webkit-tap-highlight-color: transparent;
	}

	.mobile-sidebar-drawer {
		display: none;
		position: fixed;
		top: 0;
		left: 0;
		bottom: 0;
		width: 280px;
		max-width: 80vw;
		z-index: 41;
		background-color: var(--color-pane-sidebar);
		border-right: 1px solid var(--color-border-primary);
		overflow-y: auto;
		animation: slideInFromLeft 200ms ease;
	}

	@media (max-width: 768px) {
		.mobile-sidebar-backdrop {
			display: block;
		}
		.mobile-sidebar-drawer {
			display: flex;
			flex-direction: column;
		}
	}

	@keyframes slideInFromLeft {
		from {
			transform: translateX(-100%);
		}
		to {
			transform: translateX(0);
		}
	}
</style>

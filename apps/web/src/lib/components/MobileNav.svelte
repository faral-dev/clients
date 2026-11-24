<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { goto } from '$app/navigation';
	import {
		ICON_MAIL,
		ICON_CALENDAR,
		ICON_CHAT,
		ICON_CONTACTS,
		ICON_DRIVE,
		ICON_DOCS,
		ICON_MORE,
		ICON_SETTINGS
	} from '$lib/icons.js';
	import { browser } from '$app/env';
	import { auth } from '$lib/stores/auth.svelte.js';

	let { activeApp = 'mail' }: { activeApp?: string } = $props();

	let isDesktop = $state(browser && '__TAURI_INTERNALS__' in window);

	let moreOpen = $state(false);
	let moreWrapperEl = $state<HTMLDivElement | null>(null);

	// Close the "More" menu on a click outside it, or on Escape.
	function handleWindowClick(e: MouseEvent) {
		if (moreOpen && !moreWrapperEl?.contains(e.target as Node)) moreOpen = false;
	}
	function handleWindowKeydown(e: KeyboardEvent) {
		if (moreOpen && e.key === 'Escape') moreOpen = false;
	}

	const tabs = $derived([
		{ id: 'mail', icon: ICON_MAIL, label: $i18nText('context.e45926bcd2c398ad'), path: '/mail' },
		{
			id: 'calendar',
			icon: ICON_CALENDAR,
			label: $i18nText('context.e48cc12ef7825248'),
			path: '/calendar'
		},
		...(auth.isOrganization
			? [
					{
						id: 'chat',
						icon: ICON_CHAT,
						label: $i18nText('context.cf38c176de60d0dc'),
						path: '/chat'
					}
				]
			: [])
	]);

	const moreItems = $derived([
		{
			id: 'contacts',
			icon: ICON_CONTACTS,
			label: $i18nText('web.lib.components.MobileNav.svelte.629a77927a'),
			path: '/contacts'
		},
		{
			id: 'drive',
			icon: ICON_DRIVE,
			label: $i18nText('web.lib.components.MobileNav.svelte.8b4306e37b'),
			path: '/drive'
		},
		{
			id: 'docs',
			icon: ICON_DOCS,
			label: $i18nText('web.lib.components.MobileNav.svelte.1ea30912df'),
			path: '/docs'
		},
		{
			id: 'settings',
			icon: ICON_SETTINGS,
			label: $i18nText('web.lib.components.MobileNav.svelte.c5fad260be'),
			path: '/settings'
		}
	]);

	const isMoreActive = $derived(moreItems.some((item) => item.id === activeApp));

	async function navigate(path: string) {
		moreOpen = false;
		await goto(path);
	}
</script>

<svelte:window onclick={handleWindowClick} onkeydown={handleWindowKeydown} />

<nav class="mobile-nav">
	{#each tabs as tab}
		<button
			class="mobile-nav-tab"
			class:mobile-nav-tab--active={activeApp === tab.id}
			onclick={() => navigate(tab.path)}
		>
			<svg
				class="mobile-nav-icon"
				fill="none"
				stroke="currentColor"
				stroke-width="1.8"
				viewBox="0 0 24 24"
			>
				<path stroke-linecap="round" stroke-linejoin="round" d={tab.icon} />
			</svg>
			<span class="mobile-nav-label">{tab.label}</span>
		</button>
	{/each}

	<!-- More button -->
	<div class="mobile-nav-more-wrapper" bind:this={moreWrapperEl}>
		<button
			class="mobile-nav-tab"
			class:mobile-nav-tab--active={isMoreActive || moreOpen}
			onclick={(e) => {
				e.stopPropagation();
				moreOpen = !moreOpen;
			}}
		>
			<svg
				class="mobile-nav-icon"
				fill="none"
				stroke="currentColor"
				stroke-width="1.8"
				viewBox="0 0 24 24"
			>
				<path stroke-linecap="round" stroke-linejoin="round" d={ICON_MORE} />
			</svg>
			<span class="mobile-nav-label"
				>{$i18nText('web.lib.components.MobileNav.svelte.e94fd03130')}</span
			>
		</button>

		{#if moreOpen}
			<div class="mobile-nav-menu">
				{#each moreItems as item}
					{#if item.id === 'drive' && isDesktop}{:else}
						<button
							class="mobile-nav-menu-item"
							class:mobile-nav-menu-item--active={activeApp === item.id}
							onclick={() => navigate(item.path)}
						>
							<svg
								class="mobile-nav-menu-icon"
								fill="none"
								stroke="currentColor"
								stroke-width="1.8"
								viewBox="0 0 24 24"
							>
								<path stroke-linecap="round" stroke-linejoin="round" d={item.icon} />
							</svg>
							{item.label}
						</button>
					{/if}
				{/each}
			</div>
		{/if}
	</div>
</nav>

<style>
	.mobile-nav {
		display: none;
		position: fixed;
		bottom: 0;
		left: 0;
		right: 0;
		height: var(--mobile-bottom-bar-height, 56px);
		background-color: var(--color-bg-secondary);
		border-top: 1px solid var(--color-border-primary);
		z-index: 50;
		align-items: center;
		justify-content: space-around;
		padding: 0 8px;
		padding-bottom: env(safe-area-inset-bottom, 0px);
	}

	@media (max-width: 768px) {
		.mobile-nav {
			display: flex;
		}
	}

	.mobile-nav-tab {
		display: flex;
		flex-direction: column;
		align-items: center;
		justify-content: center;
		gap: 2px;
		flex: 1;
		height: 100%;
		border: none;
		background: transparent;
		cursor: pointer;
		color: var(--color-text-tertiary);
		transition: color 80ms ease;
		-webkit-tap-highlight-color: transparent;
	}

	.mobile-nav-tab:active {
		opacity: 0.7;
	}

	.mobile-nav-tab--active {
		color: var(--color-accent);
	}

	.mobile-nav-icon {
		width: 22px;
		height: 22px;
	}

	.mobile-nav-label {
		font-size: 10px;
		font-weight: 500;
		line-height: 1;
	}

	.mobile-nav-more-wrapper {
		position: relative;
		flex: 1;
		height: 100%;
		display: flex;
		align-items: center;
		justify-content: center;
	}

	.mobile-nav-menu {
		position: absolute;
		bottom: 100%;
		right: 0;
		min-width: 160px;
		padding: 6px 0;
		margin-bottom: 8px;
		border-radius: 8px;
		border: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-elevated);
		box-shadow: var(--shadow-dropdown);
	}

	.mobile-nav-menu-item {
		display: flex;
		align-items: center;
		gap: 10px;
		width: 100%;
		padding: 10px 16px;
		font-size: 14px;
		border: none;
		background: transparent;
		cursor: pointer;
		color: var(--color-text-secondary);
		text-align: left;
	}

	.mobile-nav-menu-item:active {
		background-color: var(--color-bg-tertiary);
	}

	.mobile-nav-menu-item--active {
		color: var(--color-accent);
	}

	.mobile-nav-menu-icon {
		width: 20px;
		height: 20px;
		flex-shrink: 0;
	}
</style>

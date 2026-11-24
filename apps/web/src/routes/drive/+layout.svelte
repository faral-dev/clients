<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { goto } from '$app/navigation';
	import { onMount, onDestroy } from 'svelte';
	import { auth } from '$lib/stores/auth.svelte.js';
	import { driveStore } from '$lib/stores/drive.svelte.js';
	import { vault } from '$lib/vault/vault.svelte.js';
	import {
		initDriveShortcuts,
		destroyDriveShortcuts,
		driveShortcutGroups
	} from '$lib/stores/driveShortcuts.svelte.js';
	import { ICON_VIEW_LIST, ICON_VIEW_GRID } from '$lib/icons.js';
	import { isTauri } from '$lib/utils/platform.js';
	import TopBar from '../mail/TopBar.svelte';
	import AppRail from '../mail/AppRail.svelte';
	import DriveSidebar from './DriveSidebar.svelte';
	import ShortcutsModal from '$lib/components/ShortcutsModal.svelte';
	import MobileNav from '$lib/components/MobileNav.svelte';
	import MobileSidebar from '$lib/components/MobileSidebar.svelte';

	let { children } = $props();
	let mobileSidebarOpen = $state(false);

	const viewButtons = $derived([
		{
			mode: 'list' as const,
			icon: ICON_VIEW_LIST,
			title: $i18nText('web.routes.drive.layout.svelte.96a60ed21d')
		},
		{
			mode: 'grid' as const,
			icon: ICON_VIEW_GRID,
			title: $i18nText('web.routes.drive.layout.svelte.4f194136a6')
		}
	]);

	onMount(async () => {
		// Drive is not available in Tauri — native Finder/Explorer integration planned
		if (isTauri()) {
			await goto('/mail');
			return;
		}

		initDriveShortcuts();
		if (!auth.isAuthenticated) {
			await auth.checkSession();
		}
		if (!auth.isAuthenticated) {
			window.location.href = '/api/auth/oidc/login';
			return;
		}

		// Ensure vault crypto is ready (private key restored from sessionStorage)
		await vault.checkStatus();

		try {
			const nav = driveStore.activeNav;
			if (nav === 'my-drive') {
				await driveStore.loadFolder();
			} else if (nav === 'favorites') {
				await driveStore.loadFavorites();
			} else if (nav === 'recent') {
				await driveStore.loadRecent();
			} else if (nav === 'shared') {
				await driveStore.loadSharedWithMe();
			}
			await driveStore.loadLabels();
			await driveStore.loadQuota();
		} catch (err) {
			console.error('Failed to load drive:', err);
		}
		driveStore.initSearchIndex().catch((e) => console.warn('[search] drive index init failed:', e));
	});

	onDestroy(() => {
		destroyDriveShortcuts();
	});
</script>

<div
	class="flex h-screen flex-col overflow-hidden"
	style="background-color: var(--color-bg-primary);"
>
	<TopBar
		showSearch={true}
		showLayoutControls={false}
		searchPlaceholder={$i18nText('web.routes.drive.layout.svelte.0038bfae58')}
		onsearch={(q) => driveStore.search(q)}
		onclear={() => driveStore.clearSearch()}
		onMenuToggle={() => (mobileSidebarOpen = !mobileSidebarOpen)}
	>
		{#snippet extraControls()}
			<div
				class="flex items-center gap-0.5 rounded-lg p-0.5"
				style="background-color: var(--color-bg-tertiary);"
			>
				{#each viewButtons as btn}
					<button
						onclick={() => driveStore.setViewMode(btn.mode)}
						class="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md"
						style="
							background-color: {driveStore.viewMode === btn.mode ? 'var(--color-bg-primary)' : 'transparent'};
							color: {driveStore.viewMode === btn.mode ? 'var(--color-accent)' : 'var(--color-text-tertiary)'};
							box-shadow: {driveStore.viewMode === btn.mode ? 'var(--shadow-sm)' : 'none'};
							transition: all 80ms ease;
						"
						title={btn.title}
					>
						<svg
							class="h-3.5 w-3.5"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							viewBox="0 0 24 24"
						>
							<path stroke-linecap="round" stroke-linejoin="round" d={btn.icon} />
						</svg>
					</button>
				{/each}
			</div>
		{/snippet}
	</TopBar>

	<div
		class="flex flex-1 overflow-hidden"
		style="padding-bottom: var(--mobile-bottom-bar-height, 0px);"
	>
		<!-- App rail — hidden on mobile -->
		<div class="desktop-only">
			<AppRail activeApp="drive" />
		</div>

		<!-- Sidebar — desktop only -->
		<aside
			class="desktop-sidebar"
			style="
				width: var(--density-sidebar-width);
				border-color: var(--color-border-primary);
				background-color: var(--color-pane-sidebar);
			"
		>
			<div class="flex-1 overflow-y-auto py-2">
				<DriveSidebar />
			</div>
		</aside>

		<!-- Mobile sidebar drawer -->
		<MobileSidebar open={mobileSidebarOpen} onclose={() => (mobileSidebarOpen = false)}>
			<div class="flex-1 overflow-y-auto py-2">
				<DriveSidebar />
			</div>
		</MobileSidebar>

		<main class="flex flex-1 overflow-hidden">
			{@render children()}
		</main>
	</div>
</div>

<MobileNav activeApp="drive" />
<ShortcutsModal groups={driveShortcutGroups} />

<style>
	.desktop-only {
		display: contents;
	}

	.desktop-sidebar {
		display: flex;
		flex-direction: column;
		height: 100%;
		border-right: 1px solid var(--color-border-primary);
	}

	@media (max-width: 768px) {
		.desktop-only {
			display: none;
		}
		.desktop-sidebar {
			display: none;
		}
	}
</style>

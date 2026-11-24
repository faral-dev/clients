<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount, onDestroy } from 'svelte';
	import { auth } from '$lib/stores/auth.svelte.js';
	import { docsStore } from '$lib/stores/docs.svelte.js';
	import {
		initDocsShortcuts,
		destroyDocsShortcuts,
		docsShortcutGroups
	} from '$lib/stores/docsShortcuts.svelte.js';
	import TopBar from '../mail/TopBar.svelte';
	import AppRail from '../mail/AppRail.svelte';
	import DocsSidebar from './DocsSidebar.svelte';
	import ShortcutsModal from '$lib/components/ShortcutsModal.svelte';
	import MobileNav from '$lib/components/MobileNav.svelte';
	import MobileSidebar from '$lib/components/MobileSidebar.svelte';
	import { resetNativeMenu } from '$lib/utils/platform.js';

	let { children } = $props();
	let mobileSidebarOpen = $state(false);

	onMount(async () => {
		resetNativeMenu();
		initDocsShortcuts();
		if (!auth.isAuthenticated) {
			await auth.checkSession();
		}
		if (!auth.isAuthenticated) {
			window.location.href = '/api/auth/oidc/login';
			return;
		}
		await docsStore.loadDocuments();
		docsStore.initSearchIndex().catch((e) => console.warn('[search] docs index init failed:', e));
	});

	onDestroy(() => {
		destroyDocsShortcuts();
	});
</script>

<div
	class="flex h-screen flex-col overflow-hidden"
	style="background-color: var(--color-bg-primary);"
>
	<TopBar
		showSearch={true}
		showLayoutControls={false}
		searchPlaceholder={$i18nText('web.routes.docs.layout.svelte.2cc4690108')}
		onsearch={(q) => docsStore.search(q)}
		onclear={() => docsStore.clearSearch()}
		onMenuToggle={() => (mobileSidebarOpen = !mobileSidebarOpen)}
	/>

	<div
		class="flex flex-1 overflow-hidden"
		style="padding-bottom: var(--mobile-bottom-bar-height, 0px);"
	>
		<!-- App rail — hidden on mobile -->
		<div class="desktop-only">
			<AppRail activeApp="docs" />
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
				<DocsSidebar />
			</div>
		</aside>

		<!-- Mobile sidebar drawer -->
		<MobileSidebar open={mobileSidebarOpen} onclose={() => (mobileSidebarOpen = false)}>
			<div class="flex-1 overflow-y-auto py-2">
				<DocsSidebar />
			</div>
		</MobileSidebar>

		<main class="flex flex-1 overflow-hidden">
			{@render children()}
		</main>
	</div>
</div>

<MobileNav activeApp="docs" />
<ShortcutsModal groups={docsShortcutGroups} />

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

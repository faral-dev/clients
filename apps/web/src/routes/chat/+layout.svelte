<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount, onDestroy } from 'svelte';
	import { auth } from '$lib/stores/auth.svelte.js';
	import { chat } from '$lib/stores/chat.svelte.js';
	import { presence } from '$lib/stores/presence.svelte.js';
	import { realtime } from '$lib/stores/realtime.svelte.js';
	import TopBar from '../mail/TopBar.svelte';
	import AppRail from '../mail/AppRail.svelte';
	import Sidebar from './Sidebar.svelte';
	import MobileNav from '$lib/components/MobileNav.svelte';
	import MobileSidebar from '$lib/components/MobileSidebar.svelte';

	let { children } = $props();
	let mobileSidebarOpen = $state(false);
	let unsubscribeReconnect: (() => void) | null = null;

	onMount(async () => {
		if (!auth.isAuthenticated) {
			await auth.checkSession();
		}
		if (!auth.isAuthenticated) {
			window.location.href = '/api/auth/oidc/login';
			return;
		}

		try {
			await Promise.all([
				chat.loadChannels(),
				chat.loadDMs(),
				chat.loadInvites(),
				chat.loadUnreadCounts(),
				chat.loadUserThreads(),
				presence.loadInitial()
			]);
			await chat.restoreSelection();
		} catch (err) {
			console.error('Failed to load chat:', err);
		}

		unsubscribeReconnect = realtime.onReconnect(() => presence.loadInitial());
	});

	onDestroy(() => {
		if (unsubscribeReconnect) {
			unsubscribeReconnect();
			unsubscribeReconnect = null;
		}
		presence.reset();
	});
</script>

<div
	class="flex h-screen flex-col overflow-hidden"
	style="background-color: var(--color-bg-primary);"
>
	<TopBar
		showSearch={true}
		searchPlaceholder={$i18nText('web.routes.chat.layout.svelte.24efb76abd')}
		showLayoutControls={false}
		onsearch={(q) => chat.setSearchQuery(q)}
		onclear={() => chat.setSearchQuery('')}
		oninput={(q) => chat.setSearchQuery(q)}
		onMenuToggle={() => (mobileSidebarOpen = !mobileSidebarOpen)}
	/>

	<div
		class="flex flex-1 overflow-hidden"
		style="padding-bottom: var(--mobile-bottom-bar-height, 0px);"
	>
		<!-- App rail — hidden on mobile -->
		<div class="desktop-only">
			<AppRail activeApp="chat" />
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
				<Sidebar />
			</div>
		</aside>

		<!-- Mobile sidebar drawer -->
		<MobileSidebar open={mobileSidebarOpen} onclose={() => (mobileSidebarOpen = false)}>
			<div class="flex-1 overflow-y-auto py-2">
				<Sidebar />
			</div>
		</MobileSidebar>

		<main class="flex flex-1 overflow-hidden">
			{@render children()}
		</main>
	</div>
</div>

<MobileNav activeApp="chat" />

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

<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { auth } from '$lib/stores/auth.svelte.js';
	import { calendar } from '$lib/stores/calendar.svelte.js';
	import {
		initCalendarShortcuts,
		destroyCalendarShortcuts,
		calendarShortcutGroups
	} from '$lib/stores/calendarShortcuts.svelte.js';
	import TopBar from '../mail/TopBar.svelte';
	import AppRail from '../mail/AppRail.svelte';
	import Sidebar from './Sidebar.svelte';
	import ShortcutsModal from '$lib/components/ShortcutsModal.svelte';
	import MobileNav from '$lib/components/MobileNav.svelte';
	import MobileSidebar from '$lib/components/MobileSidebar.svelte';

	let { children } = $props();
	let mobileSidebarOpen = $state(false);

	onMount(async () => {
		initCalendarShortcuts();

		if (!auth.isAuthenticated) {
			await auth.checkSession();
		}
		if (!auth.isAuthenticated) {
			window.location.href = '/api/auth/oidc/login';
			return;
		}

		try {
			await calendar.loadCalendars();
			await calendar.loadEventsForMonth();
			await calendar.loadTodayEvents();
		} catch (err) {
			console.error('Failed to load calendar:', err);
		}
	});

	onDestroy(() => {
		destroyCalendarShortcuts();
	});
</script>

<div
	class="flex h-screen flex-col overflow-hidden"
	style="background-color: var(--color-bg-primary);"
>
	<TopBar
		showSearch={false}
		showLayoutControls={false}
		onMenuToggle={() => (mobileSidebarOpen = !mobileSidebarOpen)}
	/>

	<div
		class="flex flex-1 overflow-hidden"
		style="padding-bottom: var(--mobile-bottom-bar-height, 0px);"
	>
		<!-- App rail — hidden on mobile -->
		<div class="desktop-only">
			<AppRail activeApp="calendar" />
		</div>

		<!-- Sidebar — desktop only -->
		<aside
			class="desktop-sidebar"
			style="
				width: var(--density-calendar-sidebar-width);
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

<MobileNav activeApp="calendar" />
<ShortcutsModal groups={calendarShortcutGroups} />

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

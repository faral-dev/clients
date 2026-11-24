<script lang="ts">
	import { onMount } from 'svelte';
	import { auth } from '$lib/stores/auth.svelte.js';
	import TopBar from '../mail/TopBar.svelte';
	import AppRail from '../mail/AppRail.svelte';
	import MobileNav from '$lib/components/MobileNav.svelte';

	let { children } = $props();

	onMount(async () => {
		if (!auth.isAuthenticated) {
			await auth.checkSession();
		}
		if (!auth.isAuthenticated) {
			window.location.href = '/api/auth/oidc/login';
			return;
		}
	});
</script>

<div
	class="flex h-screen flex-col overflow-hidden"
	style="background-color: var(--color-bg-primary);"
>
	<TopBar showSearch={false} showLayoutControls={false} />

	<div
		class="flex flex-1 overflow-hidden"
		style="padding-bottom: var(--mobile-bottom-bar-height, 0px);"
	>
		<!-- App rail — hidden on mobile -->
		<div class="desktop-only">
			<AppRail activeApp="settings" />
		</div>

		<main class="flex flex-1 flex-col overflow-y-auto">
			{@render children()}
		</main>
	</div>
</div>

<MobileNav activeApp="settings" />

<style>
	.desktop-only {
		display: contents;
	}

	@media (max-width: 768px) {
		.desktop-only {
			display: none;
		}
	}
</style>

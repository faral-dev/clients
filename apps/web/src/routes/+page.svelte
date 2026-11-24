<script lang="ts">
	import { auth } from '$lib/stores/auth.svelte.js';
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';

	onMount(async () => {
		await auth.checkSession();
		if (auth.isAuthenticated) {
			await goto('/mail');
		} else {
			window.location.href = '/api/auth/oidc/login';
			return;
		}
	});
</script>

<div
	class="flex h-screen items-center justify-center"
	style="background-color: var(--color-bg-primary);"
>
	<div
		class="h-8 w-8 animate-spin rounded-full border-2 border-transparent"
		style="border-top-color: var(--color-accent);"
	></div>
</div>

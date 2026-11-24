<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount } from 'svelte';
	import { serveVaultHandoff } from '@faral/keys/handoff';
	onMount(serveVaultHandoff);
</script>

<svelte:head
	><title>{$i18nText('login.routes.vault.handoff.page.svelte.2b4b5d2317')}</title><meta
		name="robots"
		content="noindex"
	/></svelte:head
>

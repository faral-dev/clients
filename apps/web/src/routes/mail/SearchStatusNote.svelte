<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	// What the result list cannot say by itself: that search is unavailable for this mailbox,
	// that its index is still being built, or that some hits could not be loaded.
	import { onMount } from 'svelte';
	import { mail } from '$lib/stores/mail.svelte.js';
	import { searchState } from '$lib/search/orchestrator.js';

	let error = $state<string | null>(null);
	let indexing = $state(false);

	onMount(() => {
		const sync = () => {
			error = searchState.error;
			indexing = searchState.indexing;
		};
		sync();
		return searchState.onStateChange(sync);
	});
</script>

{#if error}
	<p role="status" class="search-note">{error}</p>
{:else if indexing}
	<p role="status" class="search-note">
		{$i18nText('web.routes.mail.SearchStatusNote.svelte.9cf50596d5')}
	</p>
{/if}
{#if mail.searchUnresolved > 0}
	<p role="status" class="search-note">
		{mail.searchUnresolved === 1
			? $i18nText('context.aa697ae5730733ea')
			: $i18nText('dynamic.2ae2bf8cb47531c3', { p0: String(mail.searchUnresolved) })}
	</p>
{/if}

<style>
	.search-note {
		padding: 6px 12px;
		font-size: 12px;
		color: var(--color-text-tertiary);
		border-bottom: 1px solid var(--color-border-secondary);
	}
</style>

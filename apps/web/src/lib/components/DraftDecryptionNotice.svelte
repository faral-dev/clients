<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	let {
		error = '',
		sharedMailbox = false,
		onRetry
	}: {
		error?: string;
		sharedMailbox?: boolean;
		onRetry: () => void;
	} = $props();
</script>

<div class="draft-decryption-notice" role={error ? 'alert' : 'status'}>
	{#if error}
		<strong>{$i18nText('web.lib.components.DraftDecryptionNotice.svelte.f9badc7269')}</strong>
		{#if sharedMailbox && error.includes('No decryption key packets found')}
			<p>{$i18nText('web.lib.components.DraftDecryptionNotice.svelte.f3f65f378b')}</p>
		{:else}
			<p>{$i18nText('web.lib.components.DraftDecryptionNotice.svelte.decde8d6c5')}</p>
		{/if}
		<p>{$i18nText('web.lib.components.DraftDecryptionNotice.svelte.b910cafe0c')}</p>
		<button type="button" onclick={onRetry}
			>{$i18nText('web.lib.components.DraftDecryptionNotice.svelte.91c1ffb9ab')}</button
		>
		<details>
			<summary>{$i18nText('web.lib.components.DraftDecryptionNotice.svelte.7d030c7566')}</summary>
			<p>{error}</p>
		</details>
	{:else}
		<span>{$i18nText('web.lib.components.DraftDecryptionNotice.svelte.e083e8f741')}</span>
	{/if}
</div>

<style>
	.draft-decryption-notice {
		padding: 16px;
		color: var(--color-text-primary);
		background: var(--color-bg-secondary);
		border: 1px solid var(--color-border-primary);
		border-radius: 8px;
		overflow-wrap: anywhere;
	}
	p,
	details {
		margin-top: 8px;
	}
	button {
		margin-top: 12px;
		color: var(--color-accent);
		cursor: pointer;
	}
	summary {
		cursor: pointer;
	}
</style>

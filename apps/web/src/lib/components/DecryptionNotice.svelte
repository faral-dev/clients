<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	let {
		reason,
		sharedMailbox = false,
		stage = 'body'
	}: {
		reason: string;
		sharedMailbox?: boolean;
		stage?: 'keys' | 'body';
	} = $props();
	const missingMessageKey = $derived(
		stage === 'body' && sharedMailbox && reason.includes('No decryption key packets found')
	);
</script>

<div class="decryption-notice" role="alert">
	<strong
		>{missingMessageKey
			? $i18nText('web.lib.components.DecryptionNotice.svelte.ea1ea47ed2')
			: $i18nText('web.lib.components.DecryptionNotice.svelte.8a33b8137f')}</strong
	>
	{#if missingMessageKey}
		<p>{$i18nText('web.lib.components.DecryptionNotice.svelte.c050adc78e')}</p>
	{:else if stage === 'keys'}
		<p>{$i18nText('web.lib.components.DecryptionNotice.svelte.ef576078c4')}</p>
	{:else}
		<p>{$i18nText('web.lib.components.DecryptionNotice.svelte.05db443680')}</p>
	{/if}
	<details>
		<summary>{$i18nText('web.lib.components.DecryptionNotice.svelte.09034bf32f')}</summary>
		<p>{reason}</p>
	</details>
</div>

<style>
	.decryption-notice {
		padding: 16px;
		border: 1px solid var(--color-border-primary, #64748b);
		border-radius: 8px;
		color: var(--color-text-primary, #111827);
		background: var(--color-bg-secondary, #f3f4f6);
		font-size: 14px;
		line-height: 1.5;
		overflow-wrap: anywhere;
	}
	p {
		margin: 8px 0 0;
	}
	details {
		margin-top: 12px;
	}
	summary {
		cursor: pointer;
	}
</style>

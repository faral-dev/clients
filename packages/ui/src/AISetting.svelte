<script lang="ts">
	import { onMount } from 'svelte';
	import { t } from '@faral/i18n';
	let {
		organization = false,
		load,
		save
	}: {
		organization?: boolean;
		load: () => Promise<{ enabled: boolean; locked?: boolean }>;
		save: (enabled: boolean) => Promise<{ enabled: boolean; locked?: boolean }>;
	} = $props();
	let setting = $state<{ enabled: boolean; locked?: boolean } | null>(null);
	let busy = $state(false);
	let failed = $state(false);
	async function refresh() {
		busy = true;
		failed = false;
		try {
			setting = await load();
		} catch {
			failed = true;
			setting = null;
		} finally {
			busy = false;
		}
	}
	async function change(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const enabled = input.checked;
		input.checked = !!setting?.enabled;
		busy = true;
		failed = false;
		try {
			setting = await save(enabled);
		} catch {
			failed = true;
			try {
				setting = await load();
			} catch {
				setting = null;
			}
		} finally {
			busy = false;
		}
	}
	onMount(() => {
		void refresh();
	});
</script>

<section class="ai-setting" aria-label={$t('ai.title')}>
	<h2>{$t('ai.title')}</h2>
	<p>{$t(organization ? 'ai.organizationDescription' : 'ai.personalDescription')}</p>
	<label
		><input
			type="checkbox"
			role="switch"
			checked={!!setting?.enabled && !setting?.locked}
			disabled={busy || !setting || setting.locked}
			onchange={change}
		/>
		{$t(organization ? 'ai.allowOrganization' : 'ai.enablePersonal')}
	</label>
	{#if setting?.locked}<p>{$t('ai.locked')}</p>{/if}
	{#if failed}<p role="alert">{$t('ai.error')}</p>
		<button type="button" class="btn btn--ghost" disabled={busy} onclick={refresh}
			>{$t('ai.retry')}</button
		>{/if}
</section>

<style>
	.ai-setting {
		color: var(--color-text-primary);
		padding: 1.25rem;
	}
	h2 {
		font-size: 1rem;
		font-weight: 600;
		margin: 0 0 0.5rem;
	}
	p {
		font-size: 0.875rem;
		color: var(--color-text-secondary);
		margin: 0.5rem 0 1rem;
		max-width: 65ch;
	}
	label {
		display: flex;
		align-items: center;
		gap: 0.75rem;
		cursor: pointer;
		font-size: 0.875rem;
	}
	input {
		width: 1.125rem;
		height: 1.125rem;
		accent-color: var(--color-accent);
	}
	input:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 3px;
	}
</style>

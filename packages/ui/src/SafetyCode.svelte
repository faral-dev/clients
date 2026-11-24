<!--
	The safety code for one of a person's addresses: a number two people can compare outside
	Faral to be sure they are really connected to each other.

	It is never shown unasked. There is a small "Safety code" link; the code and a short
	explanation appear below it when someone chooses to look. Nothing is looked up before that.
	After comparing, the person can say so; the app then remembers it for this person.

	Each app supplies how to look the code up and how to remember a comparison.
-->
<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import type { SafetyCodeResult } from '@faral/keys/safety-code';

	let {
		email,
		lookup,
		mark
	}: {
		email: string;
		lookup: (email: string) => Promise<SafetyCodeResult>;
		/** Remember that the code was compared and was the same. */
		mark: (email: string, fingerprint: string) => Promise<void>;
	} = $props();

	let open = $state(false);
	let loading = $state(false);
	let result = $state<SafetyCodeResult | null>(null);
	let failed = $state(false);
	let marking = $state(false);
	let markFailed = $state(false);
	const panelId = `safety-${Math.random().toString(36).slice(2, 10)}`;

	async function toggle() {
		open = !open;
		if (!open || result || loading) return;
		loading = true;
		failed = false;
		try {
			result = await lookup(email);
		} catch {
			failed = true;
		} finally {
			loading = false;
		}
	}

	async function compared() {
		if (!result || result.status === 'none' || marking) return;
		marking = true;
		markFailed = false;
		try {
			await mark(email, result.fingerprint);
			// The person is now the one this app remembers, and the comparison is on record.
			result = { ...result, status: 'known', checked: true };
		} catch {
			markFailed = true;
		} finally {
			marking = false;
		}
	}
</script>

<div class="safety">
	<button type="button" class="link" aria-expanded={open} aria-controls={panelId} onclick={toggle}>
		{$i18nText('ui.SafetyCode.svelte.0d8c976b68')}
	</button>
	{#if open}
		<div
			id={panelId}
			class="panel"
			role="region"
			aria-label={$i18nText('context.ffc5fda669a29df0', { p0: String(email) })}
		>
			{#if loading}
				<p>{$i18nText('ui.SafetyCode.svelte.6adc719dd5')}</p>
			{:else if failed}
				<p>{$i18nText('ui.SafetyCode.svelte.5a7f59e307')}</p>
			{:else if result?.status === 'none'}
				<p>
					{$i18nText('ui.SafetyCode.svelte.d7a9399dbb')}
				</p>
			{:else if result}
				{#if result.status === 'changed'}
					<p class="warn">{$i18nText('dynamic.bf25eb18cede95a8', { p0: String(email) })}</p>
				{/if}
				<p class="code" aria-label={$i18nText('ui.SafetyCode.svelte.dab62a9654')}>{result.code}</p>
				{#if result.checked}
					<p class="done" role="status">
						{$i18nText('dynamic.342ecadeb5071089', { p0: String(email) })}
					</p>
				{:else}
					<p>{$i18nText('dynamic.622493ccc91a5328', { p0: String(email) })}</p>
					<button type="button" class="confirm" disabled={marking} onclick={compared}>
						{$i18nText('ui.SafetyCode.svelte.88d766d100')}
					</button>
					{#if markFailed}
						<p role="alert">{$i18nText('ui.SafetyCode.svelte.dc9f01eedc')}</p>
					{/if}
				{/if}
			{/if}
		</div>
	{/if}
</div>

<style>
	.link {
		border: 0;
		padding: 0;
		background: none;
		color: var(--color-text-tertiary);
		font-size: 12px;
		text-decoration: underline;
		cursor: pointer;
	}
	.link:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
	.panel {
		margin-top: 6px;
		padding: 10px 12px;
		border: 1px solid var(--color-border-primary);
		border-radius: 8px;
		max-width: 28rem;
	}
	p {
		margin: 0;
		font-size: 13px;
		line-height: 1.5;
		color: var(--color-text-secondary);
	}
	p + p {
		margin-top: 8px;
	}
	.code {
		font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
		font-size: 16px;
		letter-spacing: 0.04em;
		color: var(--color-text-primary);
	}
	.done {
		color: var(--color-text-primary);
	}
	.confirm {
		margin-top: 8px;
		padding: 6px 10px;
		border: 1px solid var(--color-border-primary);
		border-radius: 6px;
		background: none;
		color: var(--color-text-primary);
		font-size: 13px;
		cursor: pointer;
	}
	.confirm:disabled {
		opacity: 0.6;
		cursor: default;
	}
	.confirm:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
	.warn {
		color: var(--color-danger, #b91c1c);
	}
</style>

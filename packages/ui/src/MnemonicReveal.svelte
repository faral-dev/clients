<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount } from 'svelte';

	type Props = {
		/** The recovery phrase to display. Passed verbatim. */
		phrase: string;
		/** Headline text. */
		title?: string;
		/** Body text above the phrase. */
		description?: string;
		/** Text of the final-action button. */
		continueLabel?: string;
		/** Called when the user confirms and clicks Continue. */
		onContinue: () => void;
	};

	let {
		phrase,
		title: titleOverride,
		description: descriptionOverride,
		continueLabel: continueLabelOverride,
		onContinue
	}: Props = $props();
	const continueLabel = $derived(
		continueLabelOverride ?? $i18nText('default.d435d790d016dbccee04.2')
	);
	const description = $derived(descriptionOverride ?? $i18nText('default.d435d790d016dbccee04.1'));
	const title = $derived(titleOverride ?? $i18nText('default.d435d790d016dbccee04.0'));

	let confirmed = $state(false);
	let copyState = $state<'idle' | 'copied' | 'error'>('idle');

	const words = $derived(phrase.trim().split(/\s+/));

	// The phrase lives in this component's memory and nowhere else. Earlier versions wrote it
	// to sessionStorage under these names and never read it back; a copy left by one is removed.
	const LEGACY_STORAGE_KEYS = [
		'faral:pending-mnemonic:invite',
		'faral:pending-mnemonic:rotate',
		'faral:pending-mnemonic:signup'
	];
	onMount(() => {
		try {
			for (const key of LEGACY_STORAGE_KEYS) sessionStorage.removeItem(key);
		} catch {
			// Storage is unavailable: nothing was ever written.
		}
	});

	async function copyToClipboard() {
		try {
			await navigator.clipboard.writeText(phrase);
			copyState = 'copied';
			setTimeout(() => (copyState = 'idle'), 2000);
		} catch {
			copyState = 'error';
			setTimeout(() => (copyState = 'idle'), 2000);
		}
	}

	function handleContinue() {
		if (!confirmed) return;
		onContinue();
	}
</script>

<div class="mr-root" role="region" aria-labelledby="mnemonic-title">
	<div>
		<h2 id="mnemonic-title" class="mr-title">{title}</h2>
		<p class="mr-desc">{description}</p>
	</div>

	<div class="mr-phrase-box" aria-live="polite">
		<ol class="mr-grid">
			{#each words as word, i}
				<li class="mr-item">
					<span class="mr-num">{i + 1}.</span>
					<span class="mr-word">{word}</span>
				</li>
			{/each}
		</ol>
	</div>

	<div class="mr-actions-row">
		<button type="button" onclick={copyToClipboard} class="mr-btn mr-btn--secondary">
			{#if copyState === 'copied'}
				{$i18nText('ui.MnemonicReveal.svelte.4c0a046e7d')}
			{:else if copyState === 'error'}
				{$i18nText('ui.MnemonicReveal.svelte.f2077f1ee3')}
			{:else}
				{$i18nText('ui.MnemonicReveal.svelte.848a2f2951')}
			{/if}
		</button>
	</div>

	<label class="mr-confirm-label">
		<input type="checkbox" bind:checked={confirmed} aria-describedby="mnemonic-confirm-help" />
		<span>
			{$i18nText('ui.MnemonicReveal.svelte.ee2a2ebdbe')}
		</span>
	</label>
	<p id="mnemonic-confirm-help" class="mr-sr-only">
		{$i18nText('ui.MnemonicReveal.svelte.477d63e347')}
	</p>

	<div>
		<button
			type="button"
			onclick={handleContinue}
			disabled={!confirmed}
			class="mr-btn mr-btn--primary"
		>
			{continueLabel}
		</button>
	</div>
</div>

<style>
	/* Both apps that mount this define the same design tokens, so the component draws from
	   them rather than carrying its own greys — that is what kept it looking like a
	   different product when it appeared inside the join flow. */
	.mr-root {
		max-width: 640px;
		display: flex;
		flex-direction: column;
		gap: 1rem;
	}
	.mr-title {
		font-size: 1.125rem;
		font-weight: 600;
		margin: 0;
		color: var(--color-text-primary);
	}
	.mr-desc {
		margin: 0.25rem 0 0;
		font-size: 0.8125rem;
		line-height: 1.5;
		color: var(--color-text-secondary);
	}

	.mr-phrase-box {
		border-radius: var(--radius-sm, 0.25rem);
		border: 1px solid var(--color-warning);
		background: var(--color-warning-subtle);
		padding: 1rem;
	}

	/* Columns follow the container, not the viewport. Fixed viewport breakpoints packed four
	   columns into a ~390px card and the last two words overlapped. */
	.mr-grid {
		list-style: none;
		padding: 0;
		margin: 0;
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(8rem, 1fr));
		row-gap: 0.5rem;
		column-gap: 0.75rem;
		font-size: 0.8125rem;
		font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace);
	}

	.mr-item {
		display: flex;
		align-items: baseline;
		gap: 0.5rem;
		min-width: 0;
	}
	.mr-num {
		flex: 0 0 1.5rem;
		text-align: right;
		font-size: 0.6875rem;
		color: var(--color-text-tertiary);
		font-variant-numeric: tabular-nums;
	}
	.mr-word {
		user-select: all;
		color: var(--color-text-primary);
		overflow-wrap: anywhere;
	}

	.mr-actions-row {
		display: flex;
		align-items: center;
		gap: 0.75rem;
	}

	.mr-btn {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		border-radius: var(--radius-sm, 0.25rem);
		padding: 0.5rem 1rem;
		font-size: 0.875rem;
		font-weight: 500;
		cursor: pointer;
		border: 1px solid transparent;
		transition:
			background-color var(--transition-fast, 0.15s),
			opacity var(--transition-fast, 0.15s);
	}
	.mr-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}
	.mr-btn:focus-visible {
		outline: 2px solid var(--color-border-focus);
		outline-offset: 2px;
	}

	.mr-btn--primary {
		width: 100%;
		background: #6366f1;
		color: #fff;
		font-weight: 600;
	}
	.mr-btn--primary:hover:not(:disabled) {
		background: #7577f5;
	}

	.mr-btn--secondary {
		background: var(--color-bg-tertiary);
		color: var(--color-text-primary);
		border-color: var(--color-border-primary);
		padding: 0.375rem 0.75rem;
		font-size: 0.8125rem;
	}
	.mr-btn--secondary:hover:not(:disabled) {
		background: var(--color-row-hover);
	}

	.mr-confirm-label {
		display: flex;
		align-items: flex-start;
		gap: 0.5rem;
		font-size: 0.8125rem;
		line-height: 1.5;
		color: var(--color-text-secondary);
		cursor: pointer;
	}
	.mr-confirm-label input[type='checkbox'] {
		margin-top: 0.2rem;
		accent-color: #6366f1;
		flex-shrink: 0;
	}

	.mr-sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border-width: 0;
	}
</style>

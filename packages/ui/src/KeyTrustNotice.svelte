<!--
	A quiet notice that something was not sent or shared because Faral could not confirm who it
	was going to, with the explanation one click away.

	Not a popup: the action that failed already said so where the user was working. This bar
	repeats the one sentence, and "What does this mean?" opens the explanation in plain words.
	For an account that looks different from last time, the explanation also offers to trust
	it again, which the user chooses only after asking the person.

	The bar is a status region and takes no focus. The explanation is a modal dialog: the page
	behind is inert, Tab stays inside, Escape closes it, and focus returns to the link.
-->
<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	let {
		summary,
		title,
		paragraphs,
		trustAgainLabel,
		openExplanation = false,
		ontrustagain,
		ondismiss
	}: {
		/** The one sentence shown in the bar. */
		summary: string;
		/** Title of the explanation. */
		title: string;
		/** The explanation, one paragraph per entry. */
		paragraphs: string[];
		/** When set, the explanation offers this choice. */
		trustAgainLabel?: string;
		/** Open the explanation at once: the user asked for it where they were working. */
		openExplanation?: boolean;
		ontrustagain?: () => void;
		ondismiss: () => void;
	} = $props();

	const id = `trust-${Math.random().toString(36).slice(2, 10)}`;
	let dialog: HTMLDialogElement | undefined = $state();
	let opener: HTMLElement | null = null;

	function explain(event: MouseEvent) {
		opener = event.currentTarget as HTMLElement;
		dialog?.showModal();
	}

	function close() {
		dialog?.close();
		if (opener?.isConnected) opener.focus();
		opener = null;
	}

	function trustAgain() {
		close();
		ontrustagain?.();
	}

	function keepTabInside(event: KeyboardEvent) {
		if (event.key !== 'Tab' || !dialog) return;
		const buttons = dialog.querySelectorAll('button');
		const first = buttons[0];
		const last = buttons[buttons.length - 1];
		if (event.shiftKey && document.activeElement === first) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && document.activeElement === last) {
			event.preventDefault();
			first.focus();
		}
	}

	$effect(() => () => {
		if (dialog?.open) dialog.close();
	});

	// Asked for from elsewhere (the compose form): no link was clicked, so focus goes back to
	// whatever had it.
	$effect(() => {
		if (openExplanation && dialog && !dialog.open) {
			opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			dialog.showModal();
		}
	});
</script>

<div class="bar" role="status" aria-live="polite">
	<span class="summary">{summary}</span>
	<button type="button" class="link" onclick={explain}
		>{$i18nText('ui.KeyTrustNotice.svelte.dcc5f873eb')}</button
	>
	<button
		type="button"
		class="dismiss"
		aria-label={$i18nText('ui.KeyTrustNotice.svelte.0f5b987110')}
		onclick={ondismiss}>×</button
	>
</div>

<dialog
	bind:this={dialog}
	aria-modal="true"
	aria-labelledby="{id}-title"
	aria-describedby="{id}-text"
	onkeydown={keepTabInside}
	oncancel={(event) => {
		event.preventDefault();
		close();
	}}
	onclick={(event) => {
		if (event.target === dialog) close();
	}}
>
	<h2 id="{id}-title">{title}</h2>
	<div id="{id}-text">
		{#each paragraphs as paragraph}
			<p>{paragraph}</p>
		{/each}
	</div>
	<div class="actions">
		<button type="button" class="close" onclick={close}
			>{$i18nText('ui.KeyTrustNotice.svelte.6fc64b5ea6')}</button
		>
		{#if trustAgainLabel}
			<button type="button" class="trust" onclick={trustAgain}>{trustAgainLabel}</button>
		{/if}
	</div>
</dialog>

<style>
	.bar {
		position: fixed;
		left: 50%;
		bottom: 20px;
		transform: translateX(-50%);
		z-index: 60;
		display: flex;
		align-items: center;
		gap: 12px;
		max-width: min(40rem, calc(100vw - 2rem));
		padding: 10px 14px;
		border: 1px solid var(--color-border-primary);
		border-radius: var(--radius-md, 12px);
		background: var(--color-bg-elevated);
		color: var(--color-text-primary);
		box-shadow: var(--shadow-lg);
		font-size: 14px;
		line-height: 1.4;
	}
	.link {
		flex-shrink: 0;
		border: 0;
		padding: 0;
		background: none;
		color: var(--color-accent, #2563eb);
		font: inherit;
		text-decoration: underline;
		cursor: pointer;
	}
	.dismiss {
		flex-shrink: 0;
		border: 0;
		background: none;
		color: var(--color-text-secondary);
		font-size: 18px;
		line-height: 1;
		cursor: pointer;
	}
	dialog {
		margin: auto;
		width: min(30rem, calc(100vw - 2rem));
		padding: 20px;
		border: 1px solid var(--color-border-primary);
		border-radius: var(--radius-md, 12px);
		background: var(--color-bg-elevated);
		color: var(--color-text-primary);
		box-shadow: var(--shadow-lg);
	}
	dialog::backdrop {
		background: var(--color-bg-overlay);
	}
	h2 {
		margin: 0;
		font-size: 16px;
		font-weight: 600;
	}
	p {
		margin: 10px 0 0;
		color: var(--color-text-secondary);
		font-size: 14px;
		line-height: 1.5;
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 20px;
	}
	.actions button {
		cursor: pointer;
		border-radius: 8px;
		padding: 6px 14px;
		font-size: 14px;
		border: 1px solid var(--color-border-primary);
		background: var(--color-bg-elevated);
		color: var(--color-text-primary);
	}
	.actions .close {
		background: var(--color-accent, #2563eb);
		border-color: transparent;
		color: #fff;
	}
	button:focus-visible {
		outline: 2px solid var(--color-accent, #2563eb);
		outline-offset: 2px;
	}
</style>

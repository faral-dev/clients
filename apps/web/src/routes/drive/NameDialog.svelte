<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { onMount, untrack } from 'svelte';

	// Asks for a name (a new folder, a rename): a themed native <dialog> that traps focus, closes
	// on Escape and gives focus back to whatever opened it.

	let {
		title,
		label: labelOverride,
		initial = '',
		confirmLabel: confirmLabelOverride,
		onsubmit,
		onclose
	}: {
		title: string;
		label?: string;
		initial?: string;
		confirmLabel?: string;
		onsubmit: (name: string) => Promise<void> | void;
		onclose: () => void;
	} = $props();
	const confirmLabel = $derived(
		confirmLabelOverride ?? $i18nText('default.b9b730fc2954d03a8b2f.1')
	);
	const label = $derived(labelOverride ?? $i18nText('default.b9b730fc2954d03a8b2f.0'));

	let dialog: HTMLDialogElement;
	let input: HTMLInputElement;
	// The name starts as the given one; later prop changes don't reset what is typed.
	let value = $state(untrack(() => initial));
	let busy = $state(false);
	let error = $state('');

	onMount(() => {
		const trigger = document.activeElement as HTMLElement | null;
		dialog.showModal();
		input.focus();
		input.select();
		return () => {
			dialog.close();
			if (trigger?.isConnected) trigger.focus();
		};
	});

	async function submit() {
		const name = value.trim();
		if (!name || busy) return;
		busy = true;
		error = '';
		try {
			await onsubmit(name);
			onclose();
		} catch (err) {
			error =
				err instanceof Error && err.message
					? err.message
					: $i18nText('web.routes.drive.NameDialog.svelte.5a357f8585');
		} finally {
			busy = false;
		}
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.key !== 'Tab') return;
		const focusable = Array.from(
			dialog.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])')
		);
		const first = focusable[0];
		const last = focusable[focusable.length - 1];
		if (event.shiftKey && document.activeElement === first) {
			event.preventDefault();
			last.focus();
		} else if (!event.shiftKey && document.activeElement === last) {
			event.preventDefault();
			first.focus();
		}
	}
</script>

<dialog
	bind:this={dialog}
	class="name-dialog"
	aria-labelledby="name-dialog-title"
	onkeydown={handleKeydown}
	oncancel={(event) => {
		event.preventDefault();
		if (!busy) onclose();
	}}
>
	<h2 id="name-dialog-title" class="mb-3 text-sm font-semibold">{title}</h2>
	<label
		for="name-dialog-input"
		class="mb-1 block text-xs"
		style="color: var(--color-text-tertiary);">{label}</label
	>
	<input
		id="name-dialog-input"
		bind:this={input}
		bind:value
		type="text"
		autocomplete="off"
		disabled={busy}
		aria-invalid={error ? 'true' : undefined}
		aria-describedby={error ? 'name-dialog-error' : undefined}
		onkeydown={(e) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				void submit();
			}
		}}
	/>
	{#if error}
		<p id="name-dialog-error" role="alert" class="mt-2 text-xs" style="color: var(--color-danger);">
			{error}
		</p>
	{/if}
	<div class="mt-4 flex justify-end gap-2">
		<button type="button" class="secondary" onclick={onclose} disabled={busy}
			>{$i18nText('web.routes.drive.NameDialog.svelte.7dc7814b3b')}</button
		>
		<button type="button" class="primary" onclick={submit} disabled={!value.trim() || busy}
			>{confirmLabel}</button
		>
	</div>
</dialog>

<style>
	.name-dialog {
		margin: auto;
		width: min(24rem, calc(100vw - 2rem));
		padding: 20px;
		border: 1px solid var(--color-border-primary);
		border-radius: 12px;
		background: var(--color-bg-elevated);
		color: var(--color-text-primary);
		box-shadow: var(--shadow-lg);
	}
	.name-dialog::backdrop {
		background: var(--color-bg-overlay);
	}
	input {
		width: 100%;
		border: 1px solid var(--color-border-primary);
		background: var(--color-bg-primary);
		color: var(--color-text-primary);
		border-radius: 6px;
		padding: 8px 12px;
		font-size: 14px;
	}
	button {
		border-radius: 6px;
		padding: 6px 14px;
		font-size: 13px;
		cursor: pointer;
	}
	button:disabled {
		opacity: 0.4;
		cursor: default;
	}
	.primary {
		background: var(--color-accent);
		color: white;
	}
	.secondary {
		border: 1px solid var(--color-border-primary);
		color: var(--color-text-secondary);
	}
	button:focus-visible,
	input:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
	@media (max-width: 768px) {
		button,
		input {
			min-height: var(--mobile-touch-target);
			font-size: 16px;
		}
	}
</style>

<!--
	Asks for one value, instead of the browser's native prompt dialog: the same modal behaviour as
	ConfirmDialog, a labelled field, and a validation message instead of silently accepting
	anything. Enter submits when the value is valid; Escape and the backdrop cancel.
-->
<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	let {
		open = $bindable(true),
		title,
		label,
		value = '',
		placeholder = '',
		type = 'text',
		confirmLabel,
		cancelLabel,
		validate,
		onconfirm,
		oncancel
	}: {
		open?: boolean;
		title: string;
		label: string;
		value?: string;
		placeholder?: string;
		type?: 'text' | 'url' | 'email';
		confirmLabel?: string;
		cancelLabel?: string;
		/** A message saying what is wrong, or null when the value is acceptable. */
		validate?: (value: string) => string | null;
		onconfirm: (value: string) => void;
		oncancel?: () => void;
	} = $props();

	const id = `input-${Math.random().toString(36).slice(2, 10)}`;
	let dialog: HTMLDialogElement | undefined = $state();
	let input: HTMLInputElement | undefined = $state();
	let current = $state('');
	let error = $state<string | null>(null);
	let trigger: HTMLElement | null = null;

	function restoreFocus() {
		if (trigger?.isConnected) trigger.focus();
		trigger = null;
	}

	$effect(() => {
		if (!dialog) return;
		if (open && !dialog.open) {
			trigger = document.activeElement as HTMLElement | null;
			current = value;
			error = null;
			dialog.showModal();
			input?.focus();
			input?.select();
		} else if (!open && dialog.open) {
			dialog.close();
			restoreFocus();
		}
	});

	$effect(() => () => {
		if (dialog?.open) dialog.close();
		restoreFocus();
	});

	function submit() {
		const trimmed = current.trim();
		error = validate
			? validate(trimmed)
			: trimmed
				? null
				: $i18nText('ui.InputDialog.svelte.94888c55d8');
		if (error) {
			input?.focus();
			return;
		}
		open = false;
		onconfirm(trimmed);
	}

	function cancel() {
		open = false;
		oncancel?.();
	}

	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter' && event.target === input) {
			event.preventDefault();
			submit();
			return;
		}
		if (event.key !== 'Tab' || !dialog) return;
		const focusable = dialog.querySelectorAll<HTMLElement>('input, button');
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
	role="dialog"
	aria-modal="true"
	aria-labelledby="{id}-title"
	onkeydown={onKeydown}
	oncancel={(event) => {
		event.preventDefault();
		cancel();
	}}
	onclick={(event) => {
		if (event.target === dialog) cancel();
	}}
>
	<h2 id="{id}-title">{title}</h2>
	<label for="{id}-field">{label}</label>
	<input
		bind:this={input}
		bind:value={current}
		id="{id}-field"
		{type}
		{placeholder}
		aria-invalid={error ? 'true' : undefined}
		aria-describedby={error ? `${id}-error` : undefined}
		autocomplete="off"
	/>
	{#if error}
		<p id="{id}-error" class="error" role="alert">{error}</p>
	{/if}
	<div class="actions">
		<button type="button" class="cancel" onclick={cancel}
			>{cancelLabel ?? $i18nText('common.cancel')}</button
		>
		<button type="button" class="confirm" onclick={submit}
			>{confirmLabel ?? $i18nText('common.ok')}</button
		>
	</div>
</dialog>

<style>
	dialog {
		margin: auto;
		width: min(26rem, calc(100vw - 2rem));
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
		margin: 0 0 12px;
		font-size: 16px;
		font-weight: 600;
	}
	label {
		display: block;
		margin-bottom: 6px;
		font-size: 13px;
		color: var(--color-text-secondary);
	}
	input {
		box-sizing: border-box;
		width: 100%;
		padding: 7px 10px;
		border: 1px solid var(--color-border-primary);
		border-radius: 8px;
		background: var(--color-bg-primary);
		color: var(--color-text-primary);
		font-size: 14px;
	}
	input:focus-visible,
	button:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
	}
	input[aria-invalid='true'] {
		border-color: var(--color-danger);
	}
	.error {
		margin: 6px 0 0;
		color: var(--color-danger);
		font-size: 13px;
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		margin-top: 20px;
	}
	button {
		cursor: pointer;
		border-radius: 8px;
		padding: 6px 14px;
		font-size: 14px;
		font-weight: 500;
		border: 1px solid transparent;
	}
	.cancel {
		border-color: var(--color-border-primary);
		background: var(--color-bg-secondary);
		color: var(--color-text-secondary);
	}
	.confirm {
		background: var(--color-accent);
		color: white;
	}
</style>

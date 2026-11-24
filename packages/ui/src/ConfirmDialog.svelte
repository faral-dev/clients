<!--
	The confirmation every app uses instead of the browser's native confirm dialog: themed, modal (the native
	<dialog> makes the rest of the page inert), Tab stays inside, Escape and the backdrop cancel,
	and focus goes back to whatever opened it.

	Two ways to use it: bind `open`, or mount it inside {#if} and leave `open` at its default.
	Focus starts on Cancel, so Enter never confirms a destructive action by accident.
-->
<script lang="ts">
	import { t as i18nText } from '@faral/i18n';
	let {
		open = $bindable(true),
		title,
		message = '',
		confirmLabel,
		cancelLabel,
		danger = true,
		onconfirm,
		oncancel
	}: {
		open?: boolean;
		title: string;
		message?: string;
		confirmLabel?: string;
		cancelLabel?: string;
		danger?: boolean;
		onconfirm: () => void;
		oncancel?: () => void;
	} = $props();

	const id = `confirm-${Math.random().toString(36).slice(2, 10)}`;
	let dialog: HTMLDialogElement | undefined = $state();
	let trigger: HTMLElement | null = null;

	function restoreFocus() {
		if (trigger?.isConnected) trigger.focus();
		trigger = null;
	}

	$effect(() => {
		if (!dialog) return;
		if (open && !dialog.open) {
			trigger = document.activeElement as HTMLElement | null;
			dialog.showModal();
		} else if (!open && dialog.open) {
			dialog.close();
			restoreFocus();
		}
	});

	$effect(() => () => {
		if (dialog?.open) dialog.close();
		restoreFocus();
	});

	function accept() {
		open = false;
		onconfirm();
	}

	function cancel() {
		open = false;
		oncancel?.();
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
</script>

<dialog
	bind:this={dialog}
	role="alertdialog"
	aria-modal="true"
	aria-labelledby="{id}-title"
	aria-describedby={message ? `${id}-message` : undefined}
	onkeydown={keepTabInside}
	oncancel={(event) => {
		event.preventDefault();
		cancel();
	}}
	onclick={(event) => {
		if (event.target === dialog) cancel();
	}}
>
	<h2 id="{id}-title">{title}</h2>
	{#if message}
		<p id="{id}-message">{message}</p>
	{/if}
	<div class="actions">
		<button type="button" class="cancel" onclick={cancel}
			>{cancelLabel ?? $i18nText('common.cancel')}</button
		>
		<button type="button" class="confirm" class:danger onclick={accept}
			>{confirmLabel ?? $i18nText('common.delete')}</button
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
		margin: 0;
		font-size: 16px;
		font-weight: 600;
	}
	p {
		margin: 6px 0 0;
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
	button {
		cursor: pointer;
		border-radius: 8px;
		padding: 6px 14px;
		font-size: 14px;
		font-weight: 500;
		border: 1px solid transparent;
	}
	button:focus-visible {
		outline: 2px solid var(--color-accent);
		outline-offset: 2px;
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
	.confirm.danger {
		background: var(--color-danger);
	}
</style>

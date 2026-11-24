<script lang="ts">
	import { untrack } from 'svelte';

	let {
		cellRef,
		value,
		onCommit,
		onCancel
	}: {
		cellRef: string;
		value: string;
		onCommit: (value: string) => void;
		onCancel: () => void;
	} = $props();

	let inputEl: HTMLInputElement | undefined = $state();
	// Seeded from the prop; the effect below keeps it in step while not editing.
	let editValue = $state(untrack(() => value));
	let editing = $state(false);

	// Sync external value changes when not editing
	$effect(() => {
		if (!editing) {
			editValue = value;
		}
	});

	function handleFocus() {
		editing = true;
		editValue = value;
	}

	function handleBlur() {
		editing = false;
		if (editValue !== value) {
			onCommit(editValue);
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			e.preventDefault();
			inputEl?.blur();
		} else if (e.key === 'Escape') {
			e.preventDefault();
			editValue = value;
			editing = false;
			onCancel();
			inputEl?.blur();
		}
	}

	export function focus() {
		inputEl?.focus();
		inputEl?.select();
	}

	export function setValue(v: string) {
		editValue = v;
		editing = true;
	}
</script>

<div class="formula-bar">
	<span class="cell-ref">{cellRef || 'A1'}</span>
	<div class="formula-sep"></div>
	<span class="fx-label">fx</span>
	<input
		bind:this={inputEl}
		bind:value={editValue}
		onfocus={handleFocus}
		onblur={handleBlur}
		onkeydown={handleKeydown}
		class="formula-input"
		spellcheck="false"
		autocomplete="off"
	/>
</div>

<style>
	.formula-bar {
		display: flex;
		align-items: center;
		height: 28px;
		border-bottom: 1px solid var(--color-border-primary);
		background-color: var(--color-bg-primary);
		font-size: 13px;
		flex-shrink: 0;
	}

	.cell-ref {
		display: flex;
		align-items: center;
		justify-content: center;
		min-width: 56px;
		padding: 0 8px;
		height: 100%;
		font-weight: 500;
		font-size: 12px;
		color: var(--color-text-secondary);
		background-color: var(--color-bg-secondary);
		border-right: 1px solid var(--color-border-primary);
		user-select: none;
		font-family: ui-monospace, monospace;
	}

	.formula-sep {
		width: 0;
	}

	.fx-label {
		padding: 0 6px;
		font-size: 12px;
		font-style: italic;
		color: var(--color-text-tertiary);
		user-select: none;
	}

	.formula-input {
		flex: 1;
		height: 100%;
		padding: 0 6px;
		border: none;
		outline: none;
		font-size: 13px;
		font-family: ui-monospace, monospace;
		color: var(--color-text-primary);
		background: transparent;
	}

	.formula-input:focus {
		background-color: var(--color-bg-primary);
	}
</style>

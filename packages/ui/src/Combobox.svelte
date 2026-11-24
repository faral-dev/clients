<script lang="ts" module>
	let count = 0;
</script>

<script lang="ts">
	// A text field with the app's own list of suggestions. It takes the place of an <input>
	// with a browser <datalist>. The user can still type a value that is not in the list.
	import { tick } from 'svelte';
	import type { HTMLInputAttributes } from 'svelte/elements';
	import { floating, keys } from './floating';

	type Suggestion = { value: string; label: string; detail?: string };

	let {
		value = $bindable(''),
		suggestions,
		onenter,
		...rest
	}: Omit<HTMLInputAttributes, 'value'> & {
		value?: string;
		suggestions: Suggestion[];
		/** Enter, when no suggestion is highlighted. */
		onenter?: () => void;
	} = $props();

	const listId = `faral-combobox-${++count}`;
	let open = $state(false);
	let active = $state(-1);
	let input = $state<HTMLInputElement>();
	let menu = $state<HTMLElement>();

	const matches = $derived.by(() => {
		const needle = value.trim().toLocaleLowerCase();
		const found = needle
			? suggestions.filter(
					(s) =>
						s.value.toLocaleLowerCase().includes(needle) ||
						s.label.toLocaleLowerCase().includes(needle)
				)
			: suggestions;
		// Nothing more to suggest when the field already holds the one match.
		if (found.length === 1 && found[0].value.toLocaleLowerCase() === needle) return [];
		return found.slice(0, 50);
	});
	const shown = $derived(open && matches.length > 0);

	function show() {
		active = -1;
		open = true;
	}

	function choose(index: number) {
		const suggestion = matches[index];
		if (!suggestion) return;
		value = suggestion.value;
		open = false;
	}

	async function move(step: 1 | -1) {
		if (!matches.length) return;
		if (!open) show();
		active =
			active < 0
				? step === 1
					? 0
					: matches.length - 1
				: (active + step + matches.length) % matches.length;
		await tick();
		menu?.querySelector<HTMLElement>('.option.active')?.scrollIntoView?.({ block: 'nearest' });
	}

	function keydown(event: KeyboardEvent) {
		const { key } = event;
		if (key === 'ArrowDown' || key === 'ArrowUp') {
			event.preventDefault();
			void move(key === 'ArrowDown' ? 1 : -1);
		} else if (key === 'Escape' && shown) {
			// Escape closes the list first, not the dialog around the field.
			event.preventDefault();
			event.stopPropagation();
			open = false;
		} else if (key === 'Enter') {
			event.preventDefault();
			if (shown && active >= 0) choose(active);
			else {
				open = false;
				onenter?.();
			}
		}
	}
</script>

<input
	{...rest}
	type="text"
	autocomplete="off"
	role="combobox"
	aria-autocomplete="list"
	aria-expanded={shown}
	aria-controls={listId}
	aria-activedescendant={shown && active >= 0 ? `${listId}-${active}` : undefined}
	bind:this={input}
	bind:value
	oninput={show}
	onclick={show}
	use:keys={keydown}
	onblur={() => (open = false)}
/>
{#if shown && input}
	<div
		class="menu"
		popover="manual"
		role="listbox"
		id={listId}
		tabindex="-1"
		bind:this={menu}
		use:floating={input}
		onmousedown={(event) => event.preventDefault()}
	>
		{#each matches as suggestion, i}
			<!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus -->
			<div
				class="option"
				class:active={i === active}
				role="option"
				id="{listId}-{i}"
				aria-selected={i === active}
				onclick={() => choose(i)}
				onpointermove={() => (active = i)}
			>
				<span class="label">{suggestion.label}</span>
				{#if suggestion.detail}<span class="detail">{suggestion.detail}</span>{/if}
			</div>
		{/each}
	</div>
{/if}

<style>
	.menu {
		position: fixed;
		inset: auto;
		z-index: 1000;
		margin: 0;
		box-sizing: border-box;
		max-width: calc(100vw - 16px);
		padding: 0.5rem;
		overflow-y: auto;
		overscroll-behavior: contain;
		border: 1px solid var(--color-border-primary, #e5e7eb);
		border-radius: 14px;
		background: var(--color-bg-elevated, var(--color-bg-primary, #fff));
		color: var(--color-text-primary, #111827);
		box-shadow: 0 12px 40px rgb(0 0 0 / 0.16);
		font-size: 0.9375rem;
	}
	.option {
		display: flex;
		flex-direction: column;
		justify-content: center;
		min-height: 44px;
		padding: 0.65rem 0.8rem;
		box-sizing: border-box;
		border-radius: 8px;
		line-height: 1.4;
		cursor: pointer;
	}
	.option.active {
		background: var(--color-bg-secondary, #f7f8fa);
		color: var(--color-accent, #6251ff);
	}
	.label,
	.detail {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.detail {
		font-size: 12px;
		color: var(--color-text-tertiary, #6b7280);
	}
	@media (max-width: 768px) {
		.option {
			font-size: 16px;
		}
	}
</style>

<script lang="ts" module>
	let count = 0;
</script>

<script lang="ts" generics="T extends string | number">
	// The app's own dropdown. It takes the place of the browser's <select>: the same menu as the
	// language setting, in every theme and on every platform.
	//
	// Focus stays on the control while the menu is open (the "select-only combobox" pattern):
	// arrow keys, Home, End and typed letters move through the options, Enter or Space chooses,
	// Escape closes.
	import { tick } from 'svelte';
	import { floating, keys } from './floating';

	type Option = { value: T; label: string; icon?: string; disabled?: boolean };

	let {
		value = $bindable(),
		options,
		onchange,
		id,
		ariaLabel,
		ariaDescribedby,
		title,
		disabled = false,
		variant = 'field',
		size = 'md',
		keepFocus = false,
		placeholder = '',
		class: className = '',
		style = ''
	}: {
		value?: T;
		options: Option[];
		onchange?: (value: T) => void;
		id?: string;
		ariaLabel?: string;
		ariaDescribedby?: string;
		title?: string;
		disabled?: boolean;
		/** 'field' has a border, like an input. 'ghost' has none, for a toolbar. */
		variant?: 'field' | 'ghost';
		size?: 'sm' | 'md';
		/** Do not take the focus on a click. A text editor keeps its selection this way. */
		keepFocus?: boolean;
		placeholder?: string;
		class?: string;
		style?: string;
	} = $props();

	const listId = `faral-select-${++count}`;
	let open = $state(false);
	let active = $state(-1);
	let root = $state<HTMLElement>();
	let trigger = $state<HTMLButtonElement>();
	let menu = $state<HTMLElement>();
	let typed = '';
	let typedAt = 0;

	const selected = $derived(options.find((option) => option.value === value));

	async function show(index?: number) {
		if (disabled || !options.length) return;
		active =
			index ??
			Math.max(
				options.findIndex((option) => option.value === value),
				firstEnabled(0, 1)
			);
		open = true;
		await reveal();
	}

	function close() {
		open = false;
		typed = '';
	}

	function choose(index: number) {
		const option = options[index];
		if (!option || option.disabled) return;
		close();
		if (option.value === value) return;
		value = option.value;
		onchange?.(option.value);
	}

	/** The first option that can be chosen, from `start` in direction `step`. -1 when none. */
	function firstEnabled(start: number, step: 1 | -1): number {
		for (let i = start; i >= 0 && i < options.length; i += step) if (!options[i].disabled) return i;
		return -1;
	}

	async function move(index: number) {
		if (index < 0) return;
		active = index;
		await reveal();
	}

	async function reveal() {
		await tick();
		menu?.querySelector<HTMLElement>('.option.active')?.scrollIntoView?.({ block: 'nearest' });
	}

	function typeahead(key: string) {
		const now = Date.now();
		typed = now - typedAt > 600 ? key : typed + key;
		typedAt = now;
		// A repeated letter steps through the options that start with it.
		const repeated = [...typed].every((letter) => letter === typed[0]);
		const needle = (repeated ? typed[0] : typed).toLocaleLowerCase();
		const from = repeated ? active + 1 : Math.max(active, 0);
		for (let n = 0; n < options.length; n++) {
			const i = (from + n) % options.length;
			if (!options[i].disabled && options[i].label.toLocaleLowerCase().startsWith(needle)) return i;
		}
		return -1;
	}

	function keydown(event: KeyboardEvent) {
		if (disabled || event.ctrlKey || event.metaKey || event.altKey) return;
		const { key } = event;
		const printable =
			key.length === 1 && (key !== ' ' || (typed !== '' && Date.now() - typedAt <= 600));
		let handled = true;
		if (printable) {
			const match = typeahead(key);
			if (!open) void show(match >= 0 ? match : undefined);
			else void move(match);
		} else if (!open) {
			if (key === 'ArrowDown' || key === 'ArrowUp' || key === 'Enter' || key === ' ') void show();
			else if (key === 'Home') void show(firstEnabled(0, 1));
			else if (key === 'End') void show(firstEnabled(options.length - 1, -1));
			else handled = false;
		} else if (key === 'ArrowDown') void move(firstEnabled(active + 1, 1));
		else if (key === 'ArrowUp') void move(firstEnabled(active - 1, -1));
		else if (key === 'Home') void move(firstEnabled(0, 1));
		else if (key === 'End') void move(firstEnabled(options.length - 1, -1));
		else if (key === 'Enter' || key === ' ') choose(active);
		else if (key === 'Escape') close();
		else if (key === 'Tab') {
			close();
			handled = false;
		} else handled = false;
		if (handled) {
			// The page's shortcuts and a dialog around the control do not see these keys.
			event.preventDefault();
			event.stopPropagation();
		}
	}

	function outside(event: Event) {
		if (open && event.target instanceof Node && !root?.contains(event.target)) close();
	}
</script>

<svelte:window onpointerdowncapture={outside} />

<span class="faral-select {variant} {size} {className}" {style} bind:this={root}>
	<button
		type="button"
		class="trigger faral-select-trigger"
		bind:this={trigger}
		{id}
		{title}
		{disabled}
		role="combobox"
		aria-haspopup="listbox"
		aria-expanded={open}
		aria-controls={listId}
		aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
		aria-label={ariaLabel}
		aria-describedby={ariaDescribedby}
		data-value={String(value ?? '')}
		onmousedown={(event) => {
			if (keepFocus) event.preventDefault();
		}}
		onclick={() => (open ? close() : void show())}
		use:keys={keydown}
		onblur={close}
	>
		{#if selected?.icon}<span class="icon" aria-hidden="true">{selected.icon}</span>{/if}
		<span class="value">{selected?.label ?? placeholder}</span>
		<svg
			class="chevron"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			stroke-width="2"
			aria-hidden="true"><path d="m7 10 5 5 5-5" /></svg
		>
	</button>
	{#if open && trigger}
		<!-- A press in the menu must not take the focus from the control. -->
		<div
			class="menu"
			popover="manual"
			role="listbox"
			id={listId}
			tabindex="-1"
			aria-label={ariaLabel}
			bind:this={menu}
			use:floating={trigger}
			onmousedown={(event) => event.preventDefault()}
		>
			{#each options as option, i}
				<!-- svelte-ignore a11y_click_events_have_key_events, a11y_interactive_supports_focus -->
				<div
					class="option"
					class:active={i === active}
					role="option"
					id="{listId}-{i}"
					data-value={String(option.value)}
					aria-selected={option.value === value}
					aria-disabled={option.disabled ? 'true' : undefined}
					onclick={() => choose(i)}
					onpointermove={() => {
						if (!option.disabled) active = i;
					}}
				>
					{#if option.icon}<span class="icon" aria-hidden="true">{option.icon}</span>{/if}
					<span class="label">{option.label}</span>
					{#if option.value === value}<svg
							class="check"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							aria-hidden="true"><path d="m5 12 4 4L19 6" /></svg
						>{/if}
				</div>
			{/each}
		</div>
	{/if}
</span>

<style>
	/* The control and its menu look like the language setting: a pill in the accent colour that
	   fills when it is open, and a menu with large rows. The text size comes from where the
	   control is used. In a row the control is as high as the field next to it: it stretches to
	   the row, and alone it is not higher than a small text field. 'ghost' is the control without
	   the pill, for a toolbar; --select-padding and --select-radius change only that one. */
	.faral-select {
		display: inline-flex;
		align-self: stretch;
		min-width: 0;
		vertical-align: middle;
		color: var(--color-text-primary, inherit);
	}
	.trigger {
		display: flex;
		align-items: center;
		gap: 0.45rem;
		width: 100%;
		min-width: 0;
		min-height: 30px;
		box-sizing: border-box;
		padding: 0.15rem 0.7rem;
		border: 1.5px solid var(--color-accent, #6251ff);
		border-radius: 999px;
		background: transparent;
		color: var(--color-accent, #6251ff);
		font: inherit;
		font-weight: 600;
		line-height: 1.3;
		text-align: left;
		cursor: pointer;
		transition:
			background-color 0.15s,
			color 0.15s;
	}
	.sm .trigger {
		min-height: 24px;
		padding: 0.1rem 0.6rem;
		gap: 0.3rem;
	}
	.field .trigger:hover:not(:disabled),
	.field .trigger[aria-expanded='true'] {
		background: var(--color-accent, #6251ff);
		color: var(--color-text-inverse, #fff);
	}
	.ghost.faral-select {
		align-self: auto;
	}
	.ghost .trigger {
		min-height: 0;
		padding: var(--select-padding, 5px 8px);
		border-width: 1px;
		border-color: transparent;
		border-radius: var(--select-radius, 6px);
		color: inherit;
		font-weight: inherit;
		line-height: 1.4;
		gap: 4px;
	}
	.ghost .trigger:hover:not(:disabled),
	.ghost .trigger[aria-expanded='true'] {
		background: var(--color-bg-hover, var(--color-bg-secondary, #f7f8fa));
	}
	.trigger:focus-visible {
		outline: 3px solid var(--color-accent, #6251ff);
		outline-offset: 3px;
	}
	.trigger:disabled {
		opacity: 0.4;
		cursor: not-allowed;
	}
	.value {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.value:empty::before {
		content: '\200b';
	}
	.chevron {
		width: 16px;
		height: 16px;
		flex-shrink: 0;
		transition: transform 0.15s;
	}
	.ghost .chevron {
		width: 14px;
		height: 14px;
		opacity: 0.7;
	}
	.trigger[aria-expanded='true'] .chevron {
		transform: rotate(180deg);
	}
	.menu {
		position: fixed;
		inset: auto;
		z-index: 1000;
		margin: 0;
		box-sizing: border-box;
		width: max-content;
		max-width: min(360px, calc(100vw - 16px));
		padding: 0.5rem;
		overflow-y: auto;
		overscroll-behavior: contain;
		border: 1px solid var(--color-border-primary, #e5e7eb);
		border-radius: 14px;
		background: var(--color-bg-elevated, var(--color-bg-primary, #fff));
		color: var(--color-text-primary, #111827);
		box-shadow: 0 12px 40px rgb(0 0 0 / 0.16);
		font-size: 0.9375rem;
		font-weight: 400;
	}
	.option {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 0.75rem;
		min-height: 44px;
		padding: 0.65rem 0.8rem;
		box-sizing: border-box;
		border-radius: 8px;
		line-height: 1.4;
		cursor: pointer;
	}
	.option .label {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.option.active {
		background: var(--color-bg-secondary, #f7f8fa);
		color: var(--color-accent, #6251ff);
	}
	.option[aria-selected='true'] {
		background: var(--color-accent-subtle, rgba(98, 81, 255, 0.08));
		color: var(--color-accent, #6251ff);
		font-weight: 600;
	}
	.option[aria-disabled='true'] {
		opacity: 0.45;
		cursor: not-allowed;
	}
	.check {
		width: 18px;
		height: 18px;
		flex-shrink: 0;
	}
	.icon {
		flex-shrink: 0;
	}
	@media (max-width: 768px) {
		.option {
			font-size: 16px;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.trigger,
		.chevron {
			transition: none;
		}
	}
</style>

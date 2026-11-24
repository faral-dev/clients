<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { ICON_CLOSE } from '$lib/icons.js';

	let {
		values = [],
		options = [],
		placeholder: placeholderOverride,
		allowCreate = true,
		onchange
	}: {
		values: string[];
		options?: string[];
		placeholder?: string;
		allowCreate?: boolean;
		onchange: (values: string[]) => void;
	} = $props();
	const placeholder = $derived(placeholderOverride ?? $i18nText('default.2e23fe55b9f318747289.0'));

	let inputValue = $state('');
	let showDropdown = $state(false);

	let filtered = $derived(
		options
			.filter((o) => !values.includes(o))
			.filter((o) => !inputValue || o.toLowerCase().includes(inputValue.toLowerCase()))
	);

	function addValue(val: string) {
		const trimmed = val.trim();
		if (!trimmed || values.includes(trimmed)) return;
		onchange([...values, trimmed]);
		inputValue = '';
		showDropdown = false;
	}

	function removeValue(val: string) {
		onchange(values.filter((v) => v !== val));
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Enter') {
			e.preventDefault();
			if (filtered.length > 0) {
				addValue(filtered[0]);
			} else if (allowCreate && inputValue.trim()) {
				addValue(inputValue);
			}
		} else if (e.key === 'Backspace' && !inputValue && values.length > 0) {
			removeValue(values[values.length - 1]);
		} else if (e.key === 'Escape') {
			showDropdown = false;
		}
	}
</script>

<div class="relative">
	<div
		class="flex flex-wrap items-center gap-1.5 rounded-md border px-2 py-1.5"
		style="border-color: var(--color-border-primary); min-height: 36px;"
	>
		{#each values as val}
			<span
				class="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium"
				style="background-color: var(--color-bg-secondary); color: var(--color-text-secondary);"
			>
				{val}
				<button
					type="button"
					onclick={() => removeValue(val)}
					aria-label={$i18nText('context.74f02aa0c7e6eb5c', { p0: String(val) })}
					class="flex h-3.5 w-3.5 cursor-pointer items-center justify-center rounded-full"
					style="color: var(--color-text-tertiary);"
				>
					<svg
						class="h-2.5 w-2.5"
						fill="none"
						stroke="currentColor"
						stroke-width="2.5"
						viewBox="0 0 24 24"
					>
						<path stroke-linecap="round" stroke-linejoin="round" d={ICON_CLOSE} />
					</svg>
				</button>
			</span>
		{/each}
		<input
			type="text"
			bind:value={inputValue}
			onfocus={() => (showDropdown = true)}
			onblur={() => setTimeout(() => (showDropdown = false), 150)}
			onkeydown={handleKeydown}
			class="min-w-[80px] flex-1 bg-transparent text-sm outline-none"
			style="color: var(--color-text-primary);"
			{placeholder}
		/>
	</div>
	{#if showDropdown && filtered.length > 0}
		<div
			class="absolute left-0 right-0 top-full z-20 mt-1 max-h-40 overflow-y-auto rounded-md border py-1"
			style="background-color: var(--color-bg-elevated); border-color: var(--color-border-primary); box-shadow: var(--shadow-dropdown);"
		>
			{#each filtered as opt}
				<button
					type="button"
					onmousedown={(e) => {
						e.preventDefault();
						addValue(opt);
					}}
					class="flex w-full cursor-pointer items-center px-3 py-1.5 text-left text-sm hover:bg-[var(--color-bg-secondary)]"
					style="color: var(--color-text-primary);">{opt}</button
				>
			{/each}
		</div>
	{/if}
</div>

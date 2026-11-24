<script lang="ts">
	import { t as i18nText } from '@faral/i18n';

	import { searchContacts, type ContactSearchResult } from '$lib/api/contacts.js';
	import Avatar from '$lib/components/Avatar.svelte';

	let {
		placeholder: placeholderOverride,
		onselect,
		disabled = false,
		mode = 'all'
	}: {
		placeholder?: string;
		onselect: (email: string) => void;
		disabled?: boolean;
		mode?: 'all' | 'members-only';
	} = $props();
	const placeholder = $derived(placeholderOverride ?? $i18nText('default.fb3f506e8651b8713ac1.0'));

	let query = $state('');
	let results = $state<ContactSearchResult[]>([]);
	let showDropdown = $state(false);
	let activeIndex = $state(-1);
	let debounceTimer: ReturnType<typeof setTimeout> | undefined;
	let inputEl: HTMLInputElement | undefined = $state();

	function handleInput() {
		const q = query.trim();
		if (q.length < 2) {
			results = [];
			showDropdown = false;
			return;
		}
		clearTimeout(debounceTimer);
		debounceTimer = setTimeout(async () => {
			try {
				let all = await searchContacts(q, 5);
				if (mode === 'members-only') {
					all = all.filter((r) => r.source === 'member');
				}
				results = all;
				showDropdown = results.length > 0;
				activeIndex = -1;
			} catch {
				results = [];
				showDropdown = false;
			}
		}, 200);
	}

	function selectResult(email: string) {
		query = '';
		results = [];
		showDropdown = false;
		activeIndex = -1;
		onselect(email);
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			if (showDropdown && results.length > 0) {
				activeIndex = (activeIndex + 1) % results.length;
			}
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			if (showDropdown && results.length > 0) {
				activeIndex = activeIndex <= 0 ? results.length - 1 : activeIndex - 1;
			}
		} else if (e.key === 'Enter') {
			e.preventDefault();
			if (activeIndex >= 0 && activeIndex < results.length) {
				selectResult(results[activeIndex].email);
			} else if (mode === 'all' && query.includes('@')) {
				selectResult(query.trim());
			}
		} else if (e.key === 'Escape') {
			showDropdown = false;
			activeIndex = -1;
		}
	}

	function handleBlur() {
		// Delay so click on dropdown item registers first.
		setTimeout(() => {
			showDropdown = false;
			activeIndex = -1;
		}, 150);
	}
</script>

<div class="relative">
	<input
		bind:this={inputEl}
		bind:value={query}
		oninput={handleInput}
		onkeydown={handleKeydown}
		onblur={handleBlur}
		onfocus={() => {
			if (results.length > 0) showDropdown = true;
		}}
		type="text"
		{placeholder}
		{disabled}
		class="w-full rounded border px-2 py-1 text-xs outline-none"
		style="border-color: var(--color-border-primary); background-color: var(--color-bg-primary); color: var(--color-text-primary);"
	/>

	{#if showDropdown}
		<div
			class="absolute left-0 right-0 top-full z-50 mt-0.5 overflow-hidden rounded border shadow-lg"
			style="border-color: var(--color-border-primary); background-color: var(--color-bg-primary);"
		>
			{#each results as result, i}
				<button
					type="button"
					class="flex w-full cursor-pointer items-center gap-2 px-2 py-1.5 text-left text-xs"
					style="
						background-color: {i === activeIndex ? 'var(--color-accent-subtle)' : 'transparent'};
						color: var(--color-text-primary);
					"
					onmousedown={(e: MouseEvent) => {
						e.preventDefault();
						selectResult(result.email);
					}}
					onmouseenter={() => {
						activeIndex = i;
					}}
				>
					<Avatar email={result.email} name={result.name} size={20} />
					<div class="min-w-0 flex-1">
						{#if result.name && result.name !== result.email}
							<span class="truncate font-medium">{result.name}</span>
							<span class="ml-1 truncate" style="color: var(--color-text-tertiary);"
								>{result.email}</span
							>
						{:else}
							<span class="truncate">{result.email}</span>
						{/if}
					</div>
					{#if result.source === 'member'}
						<span
							class="shrink-0 rounded px-1 py-0.5 text-[10px]"
							style="background-color: var(--color-accent-subtle); color: var(--color-accent);"
							>{$i18nText('web.lib.components.AutocompleteInput.svelte.b071123471')}</span
						>
					{/if}
				</button>
			{/each}
		</div>
	{/if}
</div>

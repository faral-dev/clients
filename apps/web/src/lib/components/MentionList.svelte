<script lang="ts">
	export interface MentionItem {
		id: string;
		label: string;
		name: string;
		email: string;
	}

	let {
		items = [],
		selectedIndex = 0,
		command
	}: {
		items: MentionItem[];
		selectedIndex?: number;
		command: (item: MentionItem) => void;
	} = $props();

	function selectItem(index: number) {
		const item = items[index];
		if (item) {
			command(item);
		}
	}
</script>

{#if items.length > 0}
	<div
		class="mention-dropdown overflow-hidden rounded-lg border shadow-lg"
		style="border-color: var(--color-border-primary); background-color: var(--color-bg-primary);"
	>
		{#each items as item, index (item.email)}
			<button
				type="button"
				class="flex w-full cursor-pointer items-center gap-2.5 px-3 py-2 text-left text-sm"
				style="background-color: {index === selectedIndex
					? 'var(--color-bg-hover)'
					: 'transparent'}; color: var(--color-text-primary);"
				onmouseenter={() => {
					selectedIndex = index;
				}}
				onclick={() => selectItem(index)}
			>
				<div
					class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-medium"
					style="background-color: var(--color-accent-subtle); color: var(--color-accent);"
				>
					{(item.name || item.email).charAt(0).toUpperCase()}
				</div>
				<div class="min-w-0 flex-1">
					<div class="truncate text-[13px] font-medium" style="color: var(--color-text-primary);">
						{item.name}
					</div>
					{#if item.email !== item.name}
						<div class="truncate text-[11px]" style="color: var(--color-text-tertiary);">
							{item.email}
						</div>
					{/if}
				</div>
			</button>
		{/each}
	</div>
{/if}

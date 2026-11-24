<script lang="ts">
	import { toast } from '$lib/stores/toast.svelte.js';

	const TYPE_STYLES: Record<string, { bg: string; border: string }> = {
		info: { bg: 'var(--color-bg-elevated)', border: 'var(--color-accent)' },
		success: { bg: 'var(--color-bg-elevated)', border: 'var(--color-success)' },
		warning: { bg: 'var(--color-bg-elevated)', border: 'var(--color-warning)' },
		error: { bg: 'var(--color-bg-elevated)', border: 'var(--color-danger)' }
	};
</script>

{#if toast.items.length > 0}
	<div class="fixed right-4 bottom-4 z-[55] flex flex-col gap-2" style="pointer-events: none;">
		{#each toast.items as item (item.id)}
			{@const styles = TYPE_STYLES[item.type] || TYPE_STYLES.info}
			<div
				class="flex items-center gap-3 rounded-lg border-l-[3px] px-4 py-3 text-sm shadow-md"
				style="
					background-color: {styles.bg};
					border-left-color: {styles.border};
					color: var(--color-text-primary);
					box-shadow: var(--shadow-dropdown);
					pointer-events: auto;
					animation: slideUp 150ms ease;
				"
			>
				<span class="flex-1">{item.message}</span>
				{#if item.action}
					<button
						type="button"
						class="ml-2 shrink-0 cursor-pointer rounded px-2 py-0.5 text-xs font-semibold"
						style="
							color: var(--color-accent);
							background: transparent;
							border: 1px solid var(--color-accent);
						"
						onclick={() => {
							item.action?.handler();
							toast.dismiss(item.id);
						}}
					>
						{item.action.label}
					</button>
				{/if}
			</div>
		{/each}
	</div>
{/if}

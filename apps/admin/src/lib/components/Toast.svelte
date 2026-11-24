<script lang="ts">
	import { toast } from '$lib/stores/toast.svelte.js';

	const typeStyles: Record<string, string> = {
		success: 'background-color: var(--color-success); color: white;',
		error: 'background-color: var(--color-danger); color: white;',
		warning: 'background-color: var(--color-warning); color: white;',
		info: 'background-color: var(--color-accent); color: white;'
	};
</script>

{#if toast.items.length > 0}
	<div class="fixed bottom-4 right-4 z-50 flex flex-col gap-2">
		{#each toast.items as item (item.id)}
			<div
				class="rounded-lg px-4 py-2.5 text-sm font-medium shadow-lg"
				style={typeStyles[item.type]}
			>
				{item.message}
			</div>
		{/each}
	</div>
{/if}
